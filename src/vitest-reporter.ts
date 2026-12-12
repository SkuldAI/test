/**
 * Vitest reporter of @skuldai/test. Add it to the vitest config:
 *
 *   import SkuldReporter from '@skuldai/test/vitest-reporter';
 *   test: { reporters: ['default', new SkuldReporter()] }
 *
 * or by path: reporters: ['default', ['@skuldai/test/vitest-reporter', { root: '.' }]].
 * It writes `<root>/tests/skuld-effects/**` only when SKULD_TEST_REPORT=1.
 */
import * as path from 'node:path';

import { channelDir, clearChannel, drainChannel, reportEnabled } from './channel.js';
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

  constructor(options: ReporterOptions = {}) {
    this.options = options ?? {};
  }

  onInit(vitest: { config?: { root?: string } }): void {
    const base = vitest?.config?.root ?? process.cwd();
    this.root = path.resolve(base, this.options.root ?? '.');
    this.written = false;
    if (reportEnabled()) clearChannel(channelDir());
  }

  /** vitest 3 and later: also called for every rerun in watch mode */
  onTestRunStart(): void {
    this.written = false;
    if (reportEnabled()) clearChannel(channelDir());
  }

  /** vitest 2 watch mode */
  onWatcherRerun(): void {
    this.onTestRunStart();
  }

  /** vitest 3 and later */
  onTestRunEnd(modules: ReadonlyArray<{ task?: TaskLike; moduleId?: string }>): void {
    this.write((modules ?? []).map((m) => m.task).filter((t): t is TaskLike => Boolean(t)));
  }

  /** vitest 2 (and 3, where it is called after onTestRunEnd and does nothing more) */
  onFinished(files?: TaskLike[]): void {
    this.write(files ?? []);
  }

  private write(files: TaskLike[]): void {
    if (!reportEnabled() || this.written) return;
    this.written = true;

    const root = this.root ?? path.resolve(process.cwd(), this.options.root ?? '.');
    const records = drainChannel(channelDir());
    const cases: CaseResult[] = [];
    for (const file of files) {
      if (typeof file.filepath === 'string') collect(file.filepath, file, [], cases);
    }

    writeReports(root, buildReports({ root, options: this.options, cases, records, joiner: ' > ' }));
  }
}
