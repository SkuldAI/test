/** Stale reports: when a run is a full run, and what a full run deletes. */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { decideFullRunJest, decideFullRunVitest, pruneMessage, pruneStaleReports } from '../src/prune';
import { buildReports, writeReports } from '../src/report';

const report = (key: 'flow' | 'action', id: string, extra: object = {}) =>
  `${JSON.stringify({ schema: 1, helper: '@skuldai/test 0.1.0', [key]: id, sources: { [key]: 'missing', tests: [] }, suites: [], ...extra }, null, 2)}\n`;

/** A flows root with one live flow, one live shared action, and reports of things that are gone. */
function project() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skuld-prune-'));
  const write = (rel: string, content: string) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), content);
  };
  write('src/flows/note/create_note.ts', 'export default [];\n');
  write('src/flows/note/archive_note.tsx', 'export default [];\n');
  write('src/actions/account/getUser.ts', 'export function getUser() {}\n');
  write('tests/flows/note/create_note.test.ts', '// flow test\n');

  const out = 'tests/skuld-effects';
  write(`${out}/note/create_note.json`, report('flow', 'note/create_note'));         // live, written by this run
  write(`${out}/note/archive_note.json`, report('flow', 'note/archive_note'));       // live, not run this time
  write(`${out}/note/old_note.json`, report('flow', 'note/old_note'));               // stale
  write(`${out}/gone/deep/flow.json`, report('flow', 'gone/deep/flow'));             // stale, its folders become empty
  write(`${out}/actions/account/getUser.json`, report('action', 'account/getUser')); // live
  write(`${out}/actions/account/oldAction.json`, report('action', 'account/oldAction')); // stale
  write(`${out}/unrelated.json`, '{"name":"something else"}\n');                     // not a report
  write(`${out}/note/broken.json`, '{ not json');                                    // not JSON
  write(`${out}/note/list.json`, '[1,2,3]\n');
  write(`${out}/note/other_helper.json`, report('flow', 'note/other_helper', { helper: 'another-tool 1.0.0' }));
  write(`${out}/note/moved.json`, report('flow', 'somewhere/else'));                 // a report, but not at the path of its id
  write(`${out}/note/both.json`, report('flow', 'note/both', { action: 'note/both' }));
  write(`${out}/note/notes.txt`, 'keep me\n');
  write(`${out}/empty-before/.gitkeep`, '');
  return root;
}

function tree(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        out.push(`${path.relative(root, full).split(path.sep).join('/')}/`);
        walk(full);
      } else out.push(path.relative(root, full).split(path.sep).join('/'));
    }
  };
  walk(root);
  return out.sort();
}

describe('decideFullRunJest', () => {
  // what jest 30 gives a reporter for a plain `jest` run
  const plain = {
    bail: 0, changedFilesWithAncestor: false, findRelatedTests: false, lastCommit: false, listTests: false, nonFlagArgs: [],
    onlyChanged: false, onlyFailures: false, runTestsByPath: false, testPathPatterns: { patterns: [] }, watch: false, watchAll: false,
  };
  const done = { wasInterrupted: false, numRuntimeErrorTestSuites: 0, numFailedTests: 0, numFailedTestSuites: 0, numTotalTestSuites: 3 };

  it('says full for a plain run that finished, also with failed tests', () => {
    expect(decideFullRunJest(plain)).toEqual({ full: true });
    expect(decideFullRunJest(plain, done)).toEqual({ full: true });
    expect(decideFullRunJest(plain, { ...done, numFailedTests: 2, numFailedTestSuites: 1 })).toEqual({ full: true });
  });

  it('says partial for every filter, with the reason', () => {
    const cases: Array<[object, string]> = [
      [{ testNamePattern: 'saves' }, 'testNamePattern'],
      [{ testPathPatterns: { patterns: ['flows/note'] } }, 'testPathPatterns'],
      [{ testPathPatterns: ['flows/note'] }, 'testPathPatterns'],
      [{ testPathPattern: 'flows/note' }, 'testPathPattern'],          // jest 29
      [{ nonFlagArgs: ['tests/flows/note'] }, 'paths on the command line'],
      [{ runTestsByPath: true }, 'runTestsByPath'],
      [{ findRelatedTests: true }, 'findRelatedTests'],
      [{ onlyChanged: true }, 'onlyChanged'],
      [{ changedSince: 'main' }, 'changedSince'],
      [{ lastCommit: true }, 'lastCommit'],
      [{ onlyFailures: true }, 'onlyFailures'],
      [{ shard: { shardIndex: 1, shardCount: 2 } }, 'shard'],
      [{ filter: './filter.js' }, 'filter'],
      [{ listTests: true }, 'listTests'],
      [{ watch: true }, 'watch'],
      [{ watchAll: true }, 'watchAll'],
    ];
    for (const [extra, reason] of cases) {
      expect(decideFullRunJest({ ...plain, ...extra }, done)).toEqual({ full: false, reason });
    }
  });

  it('says partial for a run that was interrupted, bailed, loaded no file, or could not load one', () => {
    expect(decideFullRunJest(plain, { ...done, wasInterrupted: true })).toEqual({ full: false, reason: 'interrupted' });
    expect(decideFullRunJest(plain, { ...done, runExecError: { message: 'boom' } })).toEqual({ full: false, reason: 'run error' });
    expect(decideFullRunJest(plain, { ...done, numRuntimeErrorTestSuites: 1 })).toEqual({ full: false, reason: 'a test file failed to load' });
    expect(decideFullRunJest(plain, { ...done, numTotalTestSuites: 0 })).toEqual({ full: false, reason: 'no test file ran' });
    expect(decideFullRunJest({ ...plain, bail: 1 }, { ...done, numFailedTests: 1 })).toEqual({ full: false, reason: 'bail' });
    expect(decideFullRunJest({ ...plain, bail: 1 }, done)).toEqual({ full: true });
  });

  it('says partial when it is given nothing to judge by', () => {
    expect(decideFullRunJest(undefined).full).toBe(false);
    expect(decideFullRunJest(plain, null as never).full).toBe(false);
  });
});

describe('decideFullRunVitest', () => {
  // what vitest 3 gives a reporter for a plain `vitest run`
  const plain = { config: { watch: false, changed: false, standalone: false, bail: 0 } };
  const done = { reason: 'passed', errors: 0, files: 2, failedToCollect: 0, failed: 0, rerun: false };

  it('says full for a plain run that finished, also with failed tests', () => {
    expect(decideFullRunVitest(plain)).toEqual({ full: true });
    expect(decideFullRunVitest(plain, done)).toEqual({ full: true });
    expect(decideFullRunVitest(plain, { ...done, reason: 'failed', failed: 3 })).toEqual({ full: true });
    expect(decideFullRunVitest(plain, { ...done, reason: undefined })).toEqual({ full: true }); // vitest 2 gives no reason
  });

  it('says partial for every filter, with the reason', () => {
    const cases: Array<[object, string]> = [
      [{ config: { testNamePattern: /saves/ } }, 'testNamePattern'],
      [{ config: { filters: ['note'] } }, 'file filter'],
      [{ config: {}, filenamePattern: ['note'] }, 'file filter'],
      [{ config: { related: ['src/a.ts'] } }, 'related'],
      [{ config: { changed: true } }, 'changed'],
      [{ config: { changed: 'HEAD~1' } }, 'changed'],
      [{ config: { shard: { index: 1, count: 2 } } }, 'shard'],
      [{ config: { project: ['server'] } }, 'project'],
      [{ config: { dir: 'tests/flows' } }, 'dir'],
      [{ config: { cliExclude: ['**/slow/**'] } }, 'cliExclude'],
      [{ config: { watch: true } }, 'watch'],
      [{ config: { standalone: true } }, 'standalone'],
      [{ config: { mergeReports: '.vitest-reports' } }, 'mergeReports'],
    ];
    for (const [extra, reason] of cases) {
      expect(decideFullRunVitest(extra, done)).toEqual({ full: false, reason });
    }
  });

  it('says partial for a run that was interrupted, bailed, had errors, collected no file, or could not collect one', () => {
    expect(decideFullRunVitest(plain, { ...done, reason: 'interrupted' })).toEqual({ full: false, reason: 'interrupted' });
    expect(decideFullRunVitest(plain, { ...done, errors: 1 })).toEqual({ full: false, reason: 'unhandled errors' });
    expect(decideFullRunVitest(plain, { ...done, failedToCollect: 1 })).toEqual({ full: false, reason: 'a test file failed to load' });
    expect(decideFullRunVitest(plain, { ...done, files: 0 })).toEqual({ full: false, reason: 'no test file ran' });
    expect(decideFullRunVitest(plain, { ...done, rerun: true })).toEqual({ full: false, reason: 'watch rerun' });
    expect(decideFullRunVitest({ config: { bail: 1 } }, { ...done, failed: 1 })).toEqual({ full: false, reason: 'bail' });
  });

  it('says partial when it is given nothing to judge by', () => {
    expect(decideFullRunVitest(undefined).full).toBe(false);
    expect(decideFullRunVitest({}).full).toBe(false);
  });
});

describe('pruneStaleReports', () => {
  it('deletes the reports of flows and actions that are gone, and nothing else', () => {
    const root = project();
    const before = tree(root);

    const deleted = pruneStaleReports({ root, keep: ['tests/skuld-effects/note/create_note.json'] });

    expect(deleted).toEqual([
      'tests/skuld-effects/actions/account/oldAction.json',
      'tests/skuld-effects/gone/deep/flow.json',
      'tests/skuld-effects/note/old_note.json',
    ]);
    // the stale reports and the folders they emptied are gone; everything else is as it was
    expect(tree(root)).toEqual(before.filter((p) => !deleted.includes(p) && p !== 'tests/skuld-effects/gone/' && p !== 'tests/skuld-effects/gone/deep/'));
    expect(fs.existsSync(path.join(root, 'tests/skuld-effects/empty-before/.gitkeep'))).toBe(true);

    // a second prune finds nothing
    expect(pruneStaleReports({ root })).toEqual([]);
    expect(pruneMessage(deleted)).toBe(`@skuldai/test: removed 3 stale reports: ${deleted.join(', ')}`);
    expect(pruneMessage(['a.json'])).toBe('@skuldai/test: removed 1 stale report: a.json');
  });

  it('never deletes a report of this run, even when its source file is missing', () => {
    const root = project();
    const deleted = pruneStaleReports({ root, keep: ['tests/skuld-effects/note/old_note.json', 'tests/skuld-effects/gone/deep/flow.json'] });
    expect(deleted).toEqual(['tests/skuld-effects/actions/account/oldAction.json']);
    expect(fs.existsSync(path.join(root, 'tests/skuld-effects/gone/deep/flow.json'))).toBe(true);
  });

  it('deletes nothing of a kind whose source folder is missing: that is a wrong root, not a deleted project', () => {
    const root = project();
    fs.rmSync(path.join(root, 'src/actions'), { recursive: true });
    expect(pruneStaleReports({ root })).toEqual(['tests/skuld-effects/gone/deep/flow.json', 'tests/skuld-effects/note/old_note.json']);

    const wrong = project();
    const before = tree(wrong);
    expect(pruneStaleReports({ root: path.join(wrong, 'tests') })).toEqual([]);
    expect(pruneStaleReports({ root: wrong, options: { srcDir: 'lib' } })).toEqual([]);
    expect(tree(wrong)).toEqual(before);
  });

  it('honours srcDir, testsDir and outDir, and survives a missing out dir', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skuld-prune-'));
    fs.mkdirSync(path.join(root, 'app/flows/a'), { recursive: true });
    fs.writeFileSync(path.join(root, 'app/flows/a/live.js'), '');
    expect(pruneStaleReports({ root, options: { srcDir: 'app', outDir: 'reports' } })).toEqual([]);

    fs.mkdirSync(path.join(root, 'reports/a'), { recursive: true });
    fs.writeFileSync(path.join(root, 'reports/a/live.json'), report('flow', 'a/live'));
    fs.writeFileSync(path.join(root, 'reports/a/gone.json'), report('flow', 'a/gone'));
    expect(pruneStaleReports({ root, options: { srcDir: 'app', outDir: 'reports' } })).toEqual(['reports/a/gone.json']);
    expect(fs.readdirSync(path.join(root, 'reports/a'))).toEqual(['live.json']);
  });

  it('keeps the reports buildReports gives for this run (the same relative paths)', () => {
    const root = project();
    const file = path.join(root, 'tests/flows/note/create_note.test.ts');
    const reports = buildReports({ root, cases: [{ file, titles: ['note/create_note', 'works'], status: 'passed' }], records: [], joiner: ' ' });
    writeReports(root, reports);
    fs.rmSync(path.join(root, 'src/flows/note/create_note.ts')); // its source is gone, but it ran

    const deleted = pruneStaleReports({ root, keep: reports.keys() });
    expect(deleted).not.toContain('tests/skuld-effects/note/create_note.json');
    expect(fs.existsSync(path.join(root, 'tests/skuld-effects/note/create_note.json'))).toBe(true);
  });
});
