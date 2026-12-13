/**
 * The committed effects report (spec 4.2): built from the runner's case results and the
 * records the helper sent through the channel. Pure and deterministic: no timestamps,
 * durations, run ids, paths or argument values; fixed key order; fixed sort order.
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

import type { ChannelRecord } from './channel.js';
import { HELPER } from './version.js';

export type CaseStatus = 'passed' | 'failed' | 'skipped';

/** One test case as a runner reports it. */
export interface CaseResult {
  /** absolute path of the test file */
  file: string;
  /** names of the describe blocks around the case, outermost first, then the case name */
  titles: string[];
  status: CaseStatus;
}

export interface ReporterOptions {
  /** the flows root: the folder that holds `src/` and `tests/`. Default: the runner's root dir */
  root?: string;
  /** source folder under the root. Default 'src' (flows in `<srcDir>/flows`, actions in `<srcDir>/actions`) */
  srcDir?: string;
  /** tests folder under the root. Default 'tests' */
  testsDir?: string;
  /** where the reports go, relative to the root. Default '<testsDir>/skuld-effects' */
  outDir?: string;
}

export interface ReportEffect {
  action: string;
  kind: string;
  target: string;
  access: string;
  outcome: string;
  count: number;
  /** the wrapper (HOA) that made the call itself. The key is left out when the action made it */
  wrapper?: string;
}

export interface ReportCase {
  name: string;
  covers: string[];
  status: CaseStatus;
  effects: ReportEffect[];
}

export interface ReportSuite {
  name: string;
  kind: 'action' | 'flow';
  cases: ReportCase[];
}

export const SOURCE_EXTENSIONS: readonly string[] = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];
const TEST_FILE = /^(flows|actions)\/(.+)\.(?:test|spec)\.[cm]?[jt]sx?$/;

/** Code point order: the same on every machine, unlike localeCompare. */
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** sha256 of a file's contents with line endings normalised to \n. */
export function hashContent(content: string): string {
  return `sha256:${createHash('sha256').update(content.replace(/\r\n?/g, '\n'), 'utf8').digest('hex')}`;
}

function hashFile(file: string): string | undefined {
  try {
    return hashContent(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

function findSource(dir: string, id: string): string | undefined {
  for (const ext of SOURCE_EXTENSIONS) {
    const candidate = path.join(dir, ...id.split('/')) + ext;
    if (fs.existsSync(candidate)) return candidate;
  }
  return undefined;
}

/** The folders of a flows root, absolute: where the sources are, the tests, and the reports. */
export function resolveLayout(rootDir: string, options?: ReporterOptions): { root: string; srcDir: string; testsDir: string; outDir: string } {
  const root = path.resolve(rootDir);
  return {
    root,
    srcDir: path.resolve(root, options?.srcDir ?? 'src'),
    testsDir: path.resolve(root, options?.testsDir ?? 'tests'),
    outDir: path.resolve(root, options?.outDir ?? path.join(options?.testsDir ?? 'tests', 'skuld-effects')),
  };
}

/** `@effect models.Note.save - writes the note once` => `@effect models.Note.save` */
export function tagOfCaseName(name: string): string | undefined {
  const text = name.trim();
  if (!/^@[A-Za-z]/.test(text)) return undefined;
  const cut = text.indexOf(' - ');
  const tag = (cut === -1 ? text : text.slice(0, cut)).trim();
  return tag === '' ? undefined : tag;
}

interface CaseData {
  effects: Map<string, { record: Extract<ChannelRecord, { t: 'e' }>; outcome: string }>;
  covers: Set<string>;
}

/** Replays the channel: effects per (file, case), honouring reset() and late outcomes. */
function replay(records: readonly ChannelRecord[]): { cases: Map<string, CaseData>; steps: Map<string, Array<string | null>> } {
  const cases = new Map<string, CaseData>();
  const steps = new Map<string, Array<string | null>>();
  const byId = new Map<string, { record: Extract<ChannelRecord, { t: 'e' }>; outcome: string }>();
  const caseOf = (file: string, name: string): CaseData => {
    const key = `${file}\u0000${name}`;
    let data = cases.get(key);
    if (!data) {
      data = { effects: new Map(), covers: new Set() };
      cases.set(key, data);
    }
    return data;
  };

  for (const record of records) {
    if (record.t === 'f') {
      const key = `${record.file}\u0000${record.flow}`;
      if (!steps.has(key) && Array.isArray(record.steps)) steps.set(key, record.steps);
    } else if (record.t === 'e') {
      const entry = { record, outcome: record.outcome };
      byId.set(record.id, entry);
      caseOf(record.file, record.name).effects.set(record.id, entry);
    } else if (record.t === 'o') {
      const entry = byId.get(record.id);
      if (entry) entry.outcome = record.outcome;
    } else if (record.t === 'r') {
      const data = caseOf(record.file, record.name);
      for (const [id, entry] of data.effects) {
        if (entry.record.inst === record.inst) data.effects.delete(id);
      }
    } else if (record.t === 'c') {
      caseOf(record.file, record.name).covers.add(record.tag);
    }
  }
  return { cases, steps };
}

function aggregate(data: CaseData | undefined): ReportEffect[] {
  const counted = new Map<string, ReportEffect>();
  for (const { record, outcome } of data?.effects.values() ?? []) {
    const wrapper = typeof record.wrapper === 'string' && record.wrapper !== '' ? record.wrapper : undefined;
    const key = [record.action, record.kind, record.target, record.access, outcome, wrapper ?? ''].join('\u0000');
    const existing = counted.get(key);
    if (existing) {
      existing.count += 1;
      continue;
    }
    // key order is the format: action, kind, target, access, outcome, count, then wrapper when there is one
    const effect: ReportEffect = { action: record.action, kind: record.kind, target: record.target, access: record.access, outcome, count: 1 };
    if (wrapper !== undefined) effect.wrapper = wrapper;
    counted.set(key, effect);
  }
  return [...counted.values()].sort((a, b) =>
    byText(a.action, b.action) || byText(a.target, b.target) || byText(a.access, b.access) || byText(a.kind, b.kind) || byText(a.outcome, b.outcome)
    || byText(a.wrapper ?? '', b.wrapper ?? '')); // the action's own calls before a wrapper's
}

export interface BuildInput {
  /** absolute path of the flows root */
  root: string;
  options?: ReporterOptions;
  cases: readonly CaseResult[];
  records: readonly ChannelRecord[];
  /** how the runner joins titles into the full case name: ' ' for jest, ' > ' for vitest */
  joiner: string;
}

/**
 * Builds every report of a run. Keys of the result are paths relative to the root,
 * with forward slashes; values are the file contents.
 */
export function buildReports(input: BuildInput): Map<string, string> {
  const { root, srcDir, testsDir, outDir } = resolveLayout(input.root, input.options);
  const { cases: recorded, steps: declaredSteps } = replay(input.records);

  // group the test files by the flow or action they mirror
  const groups = new Map<string, { kind: 'flows' | 'actions'; id: string; files: Set<string> }>();
  for (const result of input.cases) {
    const rel = path.relative(testsDir, result.file).split(path.sep).join('/');
    const match = TEST_FILE.exec(rel);
    if (!match) continue;
    const kind = match[1] as 'flows' | 'actions';
    const id = match[2] as string;
    const key = `${kind}:${id}`;
    const group = groups.get(key) ?? { kind, id, files: new Set<string>() };
    group.files.add(result.file);
    groups.set(key, group);
  }

  const reports = new Map<string, string>();

  for (const group of groups.values()) {
    const files = [...group.files].sort(byText);
    const isFlow = group.kind === 'flows';
    const actionName = group.id.split('/').pop() as string;

    // step names in flow order, as skuldTest read them from the flow's array
    let stepNames: string[] = isFlow ? [] : [actionName];
    if (isFlow) {
      for (const file of files) {
        const declared = declaredSteps.get(`${file}\u0000${group.id}`);
        if (declared) {
          stepNames = declared.filter((s): s is string => typeof s === 'string');
          break;
        }
      }
    }
    const stepOrder = new Map<string, number>();
    stepNames.forEach((name, index) => { if (!stepOrder.has(name)) stepOrder.set(name, index); });

    const suites = new Map<string, ReportSuite>();
    for (const result of input.cases) {
      if (!group.files.has(result.file) || result.titles.length < 2) continue; // a case outside any describe has no suite
      const suiteName = result.titles[0] as string;
      const isFlowSuite = isFlow && (suiteName === group.id || suiteName.startsWith(`${group.id}: `));
      const isActionSuite = !isFlowSuite && stepOrder.has(suiteName);
      if (!isFlowSuite && !isActionSuite) continue; // named after no action and not after the flow: TEST-008, not reported

      const suite = suites.get(suiteName) ?? { name: suiteName, kind: isFlowSuite ? 'flow' : 'action', cases: [] };
      suites.set(suiteName, suite);

      const name = result.titles.slice(1).join(' > ');
      const data = recorded.get(`${result.file}\u0000${result.titles.join(input.joiner)}`);
      const covers = new Set<string>(data?.covers ?? []);
      const fromName = tagOfCaseName(result.titles[result.titles.length - 1] as string);
      if (fromName) covers.add(fromName);

      suite.cases.push({ name, covers: [...covers].sort(byText), status: result.status, effects: aggregate(data) });
    }

    const ordered = [...suites.values()].sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'action' ? -1 : 1;
      if (a.kind === 'action') return (stepOrder.get(a.name) ?? 0) - (stepOrder.get(b.name) ?? 0) || byText(a.name, b.name);
      return byText(a.name, b.name); // the flow id sorts before '<flow id>: <topic>'
    });
    for (const suite of ordered) {
      suite.cases.sort((a, b) => byText(a.name, b.name) || byText(a.status, b.status) || byText(JSON.stringify(a), JSON.stringify(b)));
    }

    const source = findSource(path.join(srcDir, group.kind), group.id);
    const sourceHash = (source && hashFile(source)) ?? 'missing';
    const testHashes = files.map((f) => hashFile(f) ?? 'missing').sort(byText);

    // key order is the format: schema, helper, flow | action, sources, suites
    const report = isFlow
      ? { schema: 1, helper: HELPER, flow: group.id, sources: { flow: sourceHash, tests: testHashes }, suites: ordered }
      : { schema: 1, helper: HELPER, action: group.id, sources: { action: sourceHash, tests: testHashes }, suites: ordered };

    const outFile = isFlow
      ? path.join(outDir, ...group.id.split('/')) + '.json'
      : path.join(outDir, 'actions', ...group.id.split('/')) + '.json';
    reports.set(path.relative(root, outFile).split(path.sep).join('/'), `${JSON.stringify(report, null, 2)}\n`);
  }

  return new Map([...reports.entries()].sort(([a], [b]) => byText(a, b)));
}

/** Writes the reports under the root. A file whose content did not change is left alone. Returns the written paths. */
export function writeReports(root: string, reports: ReadonlyMap<string, string>): string[] {
  const written: string[] = [];
  for (const [rel, content] of reports) {
    const file = path.resolve(root, rel);
    let current: string | undefined;
    try {
      current = fs.readFileSync(file, 'utf8');
    } catch {
      current = undefined;
    }
    if (current === content) continue;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    written.push(rel);
  }
  return written;
}
