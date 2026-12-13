/**
 * Jest reporter of @skuldai/test. Add it to the jest config:
 *
 *   reporters: ['default', ['@skuldai/test/jest-reporter', { root: '<rootDir>' }]]
 *
 * It writes `<root>/tests/skuld-effects/**` only when SKULD_TEST_REPORT=1. A full run (no test
 * name or path filter, not interrupted) also deletes the reports of flows that no longer exist.
 *
 * The class is the default export. In the CommonJS build it is also `module.exports` itself, so
 * `require('@skuldai/test/jest-reporter')` gives the class (with `.default` pointing at it).
 */
import * as path from 'node:path';

import { channelDir, clearChannel, drainChannel, reportEnabled } from './channel.js';
import { decideFullRunJest, pruneMessage, pruneStaleReports } from './prune.js';
import type { JestRunConfigLike, JestRunResultLike } from './prune.js';
import { buildReports, writeReports } from './report.js';
import type { CaseResult, CaseStatus, ReporterOptions } from './report.js';

interface JestGlobalConfigLike extends JestRunConfigLike {
  rootDir?: string;
}

interface JestAssertionResultLike {
  ancestorTitles?: string[];
  title: string;
  status: string;
}

interface JestAggregatedResultLike extends JestRunResultLike {
  testResults?: Array<{ testFilePath: string; testResults?: JestAssertionResultLike[] }>;
}

function statusOf(status: string): CaseStatus {
  if (status === 'passed') return 'passed';
  if (status === 'failed') return 'failed';
  return 'skipped'; // pending, skipped, todo, disabled
}

export default class SkuldJestReporter {
  private readonly root: string;
  private readonly options: ReporterOptions;
  private readonly globalConfig: JestGlobalConfigLike;

  constructor(globalConfig: JestGlobalConfigLike = {}, options: ReporterOptions = {}) {
    this.options = options ?? {};
    this.globalConfig = globalConfig ?? {};
    const rootDir = globalConfig.rootDir ?? process.cwd();
    this.root = path.resolve(rootDir, (this.options.root ?? '.').replace(/<rootDir>/g, rootDir));
  }

  onRunStart(): void {
    if (reportEnabled()) clearChannel(channelDir());
  }

  onRunComplete(_contexts: unknown, results: JestAggregatedResultLike): void {
    if (!reportEnabled()) return;

    const records = drainChannel(channelDir());
    const cases: CaseResult[] = [];
    for (const file of results?.testResults ?? []) {
      for (const result of file.testResults ?? []) {
        cases.push({ file: file.testFilePath, titles: [...(result.ancestorTitles ?? []), result.title], status: statusOf(result.status) });
      }
    }

    const reports = buildReports({ root: this.root, options: this.options, cases, records, joiner: ' ' });
    writeReports(this.root, reports);

    // only a full run may delete: a filtered or interrupted run says nothing about the other flows
    if (decideFullRunJest(this.globalConfig, results).full) {
      const deleted = pruneStaleReports({ root: this.root, options: this.options, keep: reports.keys() });
      if (deleted.length > 0) console.log(pruneMessage(deleted));
    }
  }
}
