/**
 * Vitest reporter of @skuldai/test. Add it to the vitest config:
 *
 *   import SkuldReporter from '@skuldai/test/vitest-reporter';
 *   test: { reporters: ['default', new SkuldReporter()] }
 *
 * or by path: reporters: ['default', ['@skuldai/test/vitest-reporter', { root: '.' }]].
 * It writes `<root>/tests/skuld-effects/**` only when SKULD_TEST_REPORT=1. A full run (no test
 * name or file filter, not interrupted) also deletes the reports of flows that no longer exist.
 */
import * as path from 'node:path';

import { channelDir, clearChannel, drainChannel, reportEnabled } from './channel.js';
import { decideFullRunVitest, pruneMessage, pruneStaleReports } from './prune.js';
import type { VitestRunLike } from './prune.js';
import { buildReports, writeReports } from './report.js';
import type { CaseResult, CaseStatus, ReporterOptions } from './report.js';

/** The task tree vitest gives `onFinished` (vitest 2 and 3) and keeps on `TestModule.task`. */
interface TaskLike {
  type?: string;
  name: string;
  mode?: string;
  filepath?: string;
  tasks?: TaskLike[];
  result?: { state?: string };
}

function statusOf(task: TaskLike): CaseStatus {
  const state = task.result?.state;
  if (state === 'pass') return 'passed';
  if (state === 'fail') return 'failed';
  return 'skipped'; // skip, todo, or never run
}

function collect(file: string, task: TaskLike, ancestors: string[], out: CaseResult[]): void {
  for (const child of task.tasks ?? []) {
    if (child.type === 'suite') collect(file, child, [...ancestors, child.name], out);
    else out.push({ file, titles: [...ancestors, child.name], status: statusOf(child) });
  }
}

export default class SkuldVitestReporter {
  private root: string | undefined;
  private readonly options: ReporterOptions;
  private written = false;
  private vitest: VitestRunLike | undefined;
  /** runs started since onInit: the second one is a rerun of watch mode */
  private runs = 0;

  constructor(options: ReporterOptions = {}) {
    this.options = options ?? {};
  }

  onInit(vitest: VitestRunLike & { config?: { root?: string } }): void {
    const base = vitest?.config?.root ?? process.cwd();
    this.root = path.resolve(base, this.options.root ?? '.');
    this.vitest = vitest;
    this.runs = 0;
    this.written = false;
    if (reportEnabled()) clearChannel(channelDir());
  }

  /** vitest 3 and later: also called for every rerun in watch mode */
  onTestRunStart(): void {
    this.runs += 1;
    this.written = false;
    if (reportEnabled()) clearChannel(channelDir());
  }

  /** vitest 2 watch mode */
  onWatcherRerun(): void {
    this.onTestRunStart();
  }

  /** vitest 3 and later */
  onTestRunEnd(modules: ReadonlyArray<{ task?: TaskLike; moduleId?: string }>, unhandledErrors?: ReadonlyArray<unknown>, reason?: string): void {
    this.write((modules ?? []).map((m) => m.task).filter((t): t is TaskLike => Boolean(t)), unhandledErrors?.length ?? 0, reason);
  }

  /** vitest 2 (and 3, where it is called after onTestRunEnd and does nothing more) */
  onFinished(files?: TaskLike[], errors?: unknown[]): void {
    this.write(files ?? [], errors?.length ?? 0, undefined);
  }

  private write(files: TaskLike[], errors: number, reason: string | undefined): void {
    if (!reportEnabled() || this.written) return;
    this.written = true;

    const root = this.root ?? path.resolve(process.cwd(), this.options.root ?? '.');
    const records = drainChannel(channelDir());
    const cases: CaseResult[] = [];
    for (const file of files) {
      if (typeof file.filepath === 'string') collect(file.filepath, file, [], cases);
    }

    const reports = buildReports({ root, options: this.options, cases, records, joiner: ' > ' });
    writeReports(root, reports);

    // only a full run may delete: a filtered or interrupted run says nothing about the other flows
    const ran = files.filter((file) => typeof file.filepath === 'string');
    const decision = decideFullRunVitest(this.vitest, {
      reason,
      errors,
      files: ran.length,
      failedToCollect: ran.filter((file) => file.result?.state === 'fail' && (file.tasks ?? []).length === 0).length,
      failed: cases.filter((c) => c.status === 'failed').length + ran.filter((file) => file.result?.state === 'fail').length,
      rerun: this.runs > 1,
    });
    if (decision.full) {
      const deleted = pruneStaleReports({ root, options: this.options, keep: reports.keys() });
      if (deleted.length > 0) console.log(pruneMessage(deleted));
    }
  }
}
