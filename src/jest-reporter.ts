/**
 * Jest reporter of @skuldai/test. Add it to the jest config:
 *
 *   reporters: ['default', ['@skuldai/test/jest-reporter', { root: '<rootDir>' }]]
 *
 * It writes `<root>/tests/skuld-effects/**` only when SKULD_TEST_REPORT=1.
 */
import * as path from 'node:path';

import { channelDir, clearChannel, drainChannel, reportEnabled } from './channel.js';
import { buildReports, writeReports } from './report.js';
import type { CaseResult, CaseStatus, ReporterOptions } from './report.js';

interface JestGlobalConfigLike {
  rootDir?: string;
}

interface JestAssertionResultLike {
  ancestorTitles?: string[];
  title: string;
  status: string;
}

interface JestAggregatedResultLike {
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

  constructor(globalConfig: JestGlobalConfigLike = {}, options: ReporterOptions = {}) {
    this.options = options ?? {};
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

    writeReports(this.root, buildReports({ root: this.root, options: this.options, cases, records, joiner: ' ' }));
  }
}
