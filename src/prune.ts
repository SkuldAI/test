/**
 * Stale reports: a full run deletes the reports of flows and shared actions that no longer exist.
 *
 * Two pure decisions (is this a full run?) and one careful delete. A partial run never deletes:
 * whenever the runner's configuration or result leaves a doubt, the run counts as partial.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { SOURCE_EXTENSIONS, resolveLayout } from './report.js';
import type { ReporterOptions } from './report.js';

export interface FullRunDecision {
  full: boolean;
  /** why the run is partial, e.g. 'testNamePattern'. Absent for a full run */
  reason?: string;
}

const FULL: FullRunDecision = Object.freeze({ full: true });
const partial = (reason: string): FullRunDecision => ({ full: false, reason });

const isSet = (value: unknown): boolean =>
  value !== undefined && value !== null && value !== false && value !== '' && !(Array.isArray(value) && value.length === 0);

/** What the jest reporter reads from jest's global config (jest 29 and 30). */
export interface JestRunConfigLike {
  testNamePattern?: unknown;
  /** jest 30: `{ patterns: string[] }` */
  testPathPatterns?: unknown;
  /** jest 29: a string */
  testPathPattern?: unknown;
  nonFlagArgs?: unknown;
  runTestsByPath?: unknown;
  findRelatedTests?: unknown;
  onlyChanged?: unknown;
  changedSince?: unknown;
  lastCommit?: unknown;
  changedFilesWithAncestor?: unknown;
  onlyFailures?: unknown;
  shard?: unknown;
  filter?: unknown;
  listTests?: unknown;
  watch?: unknown;
  watchAll?: unknown;
  bail?: unknown;
}

/** What the jest reporter reads from the aggregated result. */
export interface JestRunResultLike {
  wasInterrupted?: unknown;
  runExecError?: unknown;
  numRuntimeErrorTestSuites?: unknown;
  numFailedTests?: unknown;
  numFailedTestSuites?: unknown;
  numTotalTestSuites?: unknown;
}

/**
 * Jest: full when no test-name filter, no path filter, no "changed" or "related" selection,
 * no shard, no watch mode, and the run was not interrupted, did not bail and every test file
 * could be loaded. `result` is omitted to ask about the configuration alone.
 */
export function decideFullRunJest(config: JestRunConfigLike | undefined, result?: JestRunResultLike): FullRunDecision {
  if (!config || typeof config !== 'object') return partial('no config');

  if (isSet(config.testNamePattern)) return partial('testNamePattern');
  const patterns = config.testPathPatterns as { patterns?: unknown } | unknown[] | string | undefined;
  if (Array.isArray(patterns) ? patterns.length > 0 : typeof patterns === 'string' ? patterns !== '' : isSet(patterns && (patterns as { patterns?: unknown }).patterns)) {
    return partial('testPathPatterns');
  }
  if (isSet(config.testPathPattern)) return partial('testPathPattern');
  if (isSet(config.nonFlagArgs)) return partial('paths on the command line');
  for (const key of ['runTestsByPath', 'findRelatedTests', 'onlyChanged', 'changedSince', 'lastCommit', 'changedFilesWithAncestor', 'onlyFailures', 'shard', 'filter', 'listTests', 'watch', 'watchAll'] as const) {
    if (isSet(config[key])) return partial(key);
  }

  if (result !== undefined) {
    if (!result || typeof result !== 'object') return partial('no result');
    if (isSet(result.wasInterrupted)) return partial('interrupted');
    if (isSet(result.runExecError)) return partial('run error');
    if (Number(result.numRuntimeErrorTestSuites ?? 0) > 0) return partial('a test file failed to load');
    if (Number(result.numTotalTestSuites ?? 0) === 0) return partial('no test file ran');
    const failed = Number(result.numFailedTests ?? 0) + Number(result.numFailedTestSuites ?? 0);
    if (Number(config.bail ?? 0) > 0 && failed > 0) return partial('bail');
  }
  return FULL;
}

/** What the vitest reporter reads from the `Vitest` instance it gets in `onInit` (vitest 2 and 3). */
export interface VitestRunLike {
  config?: {
    testNamePattern?: unknown;
    /** the file filters of the command line */
    filters?: unknown;
    related?: unknown;
    changed?: unknown;
    shard?: unknown;
    project?: unknown;
    dir?: unknown;
    cliExclude?: unknown;
    watch?: unknown;
    standalone?: unknown;
    mergeReports?: unknown;
    bail?: unknown;
  };
  /** the file filters as the instance keeps them (internal, read when present) */
  filenamePattern?: unknown;
}

export interface VitestRunResultLike {
  /** vitest 3: the `reason` argument of onTestRunEnd */
  reason?: unknown;
  /** number of unhandled errors of the run */
  errors?: number;
  /** number of test files that ran */
  files?: number;
  /** number of test files that failed without a single case (a file that could not be collected) */
  failedToCollect?: number;
  /** number of failed cases and files */
  failed?: number;
  /** true for a rerun in watch mode */
  rerun?: boolean;
}

/**
 * Vitest: full when no `-t`, no file filter, no `--changed`, `--related`, `--shard`, `--project`,
 * `--dir` or `--exclude`, not in watch mode, and the run was not interrupted, did not bail and
 * every test file could be collected.
 */
export function decideFullRunVitest(vitest: VitestRunLike | undefined, result?: VitestRunResultLike): FullRunDecision {
  const config = vitest && typeof vitest === 'object' ? vitest.config : undefined;
  if (!config || typeof config !== 'object') return partial('no config');

  if (isSet(config.testNamePattern)) return partial('testNamePattern');
  if (isSet(config.filters) || isSet(vitest?.filenamePattern)) return partial('file filter');
  for (const key of ['related', 'changed', 'shard', 'project', 'dir', 'cliExclude', 'watch', 'standalone', 'mergeReports'] as const) {
    if (isSet(config[key])) return partial(key);
  }

  if (result !== undefined) {
    if (result.rerun) return partial('watch rerun');
    if (result.reason === 'interrupted') return partial('interrupted');
    if ((result.errors ?? 0) > 0) return partial('unhandled errors');
    if ((result.failedToCollect ?? 0) > 0) return partial('a test file failed to load');
    if ((result.files ?? 0) === 0) return partial('no test file ran');
    if (Number(config.bail ?? 0) > 0 && (result.failed ?? 0) > 0) return partial('bail');
  }
  return FULL;
}

/** True for the text of a report this helper wrote, sitting at the path its own id gives. */
function reportIdentity(text: string, relPath: string): { kind: 'flows' | 'actions'; id: string } | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
  const report = parsed as Record<string, unknown>;

  if (typeof report.schema !== 'number') return undefined;
  if (typeof report.helper !== 'string' || !report.helper.startsWith('@skuldai/test ')) return undefined;
  if (!Array.isArray(report.suites) || !report.sources || typeof report.sources !== 'object') return undefined;

  const isFlow = typeof report.flow === 'string' && report.flow !== '';
  const isAction = typeof report.action === 'string' && report.action !== '';
  if (isFlow === isAction) return undefined;

  const id = (isFlow ? report.flow : report.action) as string;
  // the file must be where the reporter writes this id: nothing else is ever touched
  if (relPath !== (isFlow ? `${id}.json` : `actions/${id}.json`)) return undefined;
  if (id.split('/').some((part) => part === '' || part === '.' || part === '..')) return undefined;
  return { kind: isFlow ? 'flows' : 'actions', id };
}

function sourceExists(dir: string, id: string): boolean {
  return SOURCE_EXTENSIONS.some((ext) => fs.existsSync(path.join(dir, ...id.split('/')) + ext));
}

export interface PruneInput {
  /** absolute path of the flows root */
  root: string;
  options?: ReporterOptions;
  /** the reports of this run (paths relative to the root, as `buildReports` gives them): never deleted */
  keep?: Iterable<string>;
}

/**
 * Deletes the reports under the out dir whose flow (or shared action) has no source file any
 * more and that this run did not write. Only `.json` files that are reports of this helper, at
 * the path their own id gives, are deleted; folders left empty are removed. Returns the deleted
 * paths, relative to the root, sorted.
 *
 * Call it only for a full run (see `decideFullRunJest`, `decideFullRunVitest`).
 */
export function pruneStaleReports(input: PruneInput): string[] {
  const { root, srcDir, outDir } = resolveLayout(input.root, input.options);
  const toRel = (file: string): string => path.relative(root, file).split(path.sep).join('/');
  const keep = new Set<string>(input.keep ?? []);
  const deleted: string[] = [];

  // a missing source folder says the root is wrong, not that every flow is gone
  const kindDirExists = { flows: fs.existsSync(path.join(srcDir, 'flows')), actions: fs.existsSync(path.join(srcDir, 'actions')) };

  const walk = (dir: string): boolean => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return false;
    }

    let left = entries.length;
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        // a folder is removed only when this prune emptied it
        if (walk(full)) {
          try {
            fs.rmdirSync(full);
            left -= 1;
          } catch {
            // not empty after all, or not ours to remove
          }
        }
        continue;
      }
      if (!entry.isFile() || !entry.name.endsWith('.json') || keep.has(toRel(full))) continue;

      let text: string;
      try {
        text = fs.readFileSync(full, 'utf8');
      } catch {
        continue;
      }
      const identity = reportIdentity(text, path.relative(outDir, full).split(path.sep).join('/'));
      if (!identity || !kindDirExists[identity.kind]) continue;
      if (sourceExists(path.join(srcDir, identity.kind), identity.id)) continue;

      try {
        fs.unlinkSync(full);
        deleted.push(toRel(full));
        left -= 1;
      } catch {
        // a file that cannot be deleted stays
      }
    }
    // emptied by this prune: there was something, and all of it was deleted here
    return entries.length > 0 && left === 0;
  };
  walk(outDir); // the out dir itself stays, also when it is empty now

  return deleted.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** The line the reporters print after a prune. */
export function pruneMessage(deleted: readonly string[]): string {
  return `@skuldai/test: removed ${deleted.length} stale report${deleted.length === 1 ? '' : 's'}: ${deleted.join(', ')}`;
}
