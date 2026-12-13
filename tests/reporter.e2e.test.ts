/**
 * The reporters, end to end: the real runners run the fixtures as child processes.
 * Needs `npm run build` first (the runners load the reporters from dist/).
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const repo = process.cwd();
const jestBin = path.join(repo, 'node_modules/jest/bin/jest.js');
const vitestBin = path.join(repo, 'node_modules/vitest/vitest.mjs');
const serverDir = path.join(repo, 'fixtures/server');
const clientDir = path.join(repo, 'fixtures/client');

interface RunOutput {
  out: string;
  channel: string;
  status: number | null;
  log: string;
}

function run(kind: 'jest' | 'vitest', cwd: string, args: string[], report: boolean): RunOutput {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'skuld-e2e-out-'));
  const channel = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'skuld-e2e-channel-')), 'channel');

  // the child is a fresh run: nothing of the runner this test runs in may leak into it
  const env: Record<string, string | undefined> = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(JEST_|VITEST|NODE_OPTIONS$|SKULD_TEST_|TEST$|NODE_ENV$)/.test(key)) delete env[key];
  }
  env.SKULD_FIXTURE_OUT = out;
  env.SKULD_TEST_CHANNEL_DIR = channel;
  env.CI = '1';
  if (report) env.SKULD_TEST_REPORT = '1';
  if (kind === 'jest') env.NODE_OPTIONS = '--experimental-vm-modules --no-warnings';

  const command = kind === 'jest' ? [jestBin, '--config', 'jest.config.cjs', ...args] : [vitestBin, 'run', '--config', 'vitest.config.ts', ...args];
  const result = spawnSync(process.execPath, command, { cwd, env, encoding: 'utf8', timeout: 100000 });
  return { out, channel, status: result.status, log: `${result.stdout}\n${result.stderr}` };
}

/** Every file under a folder, as { relative path: content }. */
function tree(dir: string): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (current: string) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else files[path.relative(dir, full).split(path.sep).join('/')] = fs.readFileSync(full, 'utf8');
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return files;
}

function expectPassed(result: RunOutput) {
  if (result.status !== 0) throw new Error(`the fixture run failed:\n${result.log}`);
}

beforeAll(() => {
  for (const file of ['dist/jest-reporter.js', 'dist/vitest-reporter.js']) {
    if (!fs.existsSync(path.join(repo, file))) throw new Error(`${file} is missing: run "npm run build" before the tests.`);
  }
});

describe('reporter determinism', () => {
  it('jest: writes nothing without SKULD_TEST_REPORT=1', () => {
    const result = run('jest', serverDir, [], false);
    expectPassed(result);
    expect(tree(result.out)).toEqual({});
    expect(fs.existsSync(result.channel)).toBe(false);
  });

  it('jest: two runs give byte-identical reports, with workers and in band, equal to the committed ones', () => {
    // a fresh cache has no timings, so jest really starts worker processes (with timings it runs fast files in band)
    const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'skuld-e2e-cache-'));
    const first = run('jest', serverDir, ['--maxWorkers=2', `--cacheDirectory=${cache}`], true);
    const second = run('jest', serverDir, ['--runInBand'], true);
    expectPassed(first);
    expectPassed(second);

    const a = tree(first.out);
    expect(Object.keys(a).sort()).toEqual(['account/create.json', 'actions/account/ensureEmailIsFree.json']);
    expect(tree(second.out)).toEqual(a);
    expect(a).toEqual(tree(path.join(serverDir, 'tests/skuld-effects')));
    // the channel is read and deleted by the reporter
    expect(fs.existsSync(first.channel)).toBe(false);
  });

  it('vitest: writes nothing without SKULD_TEST_REPORT=1', () => {
    const result = run('vitest', clientDir, [], false);
    expectPassed(result);
    expect(tree(result.out)).toEqual({});
    expect(fs.existsSync(result.channel)).toBe(false);
  });

  it('vitest: two runs give byte-identical reports, with forks and with threads, equal to the committed ones', () => {
    const first = run('vitest', clientDir, ['--pool=forks'], true);
    const second = run('vitest', clientDir, ['--pool=threads'], true);
    expectPassed(first);
    expectPassed(second);

    const a = tree(first.out);
    expect(Object.keys(a).sort()).toEqual(['actions/note/showSaved.json', 'note/submit_note.json']);
    expect(tree(second.out)).toEqual(a);
    expect(a).toEqual(tree(path.join(clientDir, 'tests/skuld-effects')));
    expect(fs.existsSync(first.channel)).toBe(false);
  });

  it('the same test files give the same report on jest and on vitest', () => {
    const result = run('vitest', serverDir, [], true);
    expectPassed(result);
    expect(tree(result.out)).toEqual(tree(path.join(serverDir, 'tests/skuld-effects')));
  });

  it('the reports hold the format of the spec and nothing that changes between runs', () => {
    const reports = { ...tree(path.join(serverDir, 'tests/skuld-effects')), ...tree(path.join(clientDir, 'tests/skuld-effects')) };
    expect(Object.keys(reports)).toHaveLength(4);

    for (const [name, text] of Object.entries(reports)) {
      const report = JSON.parse(text);
      expect(text).toBe(`${JSON.stringify(report, null, 2)}\n`);
      expect(Object.keys(report)).toEqual(['schema', 'helper', name.startsWith('actions/') ? 'action' : 'flow', 'sources', 'suites']);
      expect(report.schema).toBe(1);
      expect(report.helper).toBe('@skuldai/test 0.1.0');
      expect(text).not.toContain(repo);
      expect(text).not.toContain('"args"');
      for (const suite of report.suites) {
        expect(Object.keys(suite)).toEqual(['name', 'kind', 'cases']);
        for (const testCase of suite.cases) {
          expect(Object.keys(testCase)).toEqual(['name', 'covers', 'status', 'effects']);
          for (const effect of testCase.effects) expect(Object.keys(effect)).toEqual(['action', 'kind', 'target', 'access', 'outcome', 'count']);
        }
      }
    }

    const create = JSON.parse(reports['account/create.json'] as string);
    // action suites in the order of the flow's steps, then the whole-flow suites
    expect(create.suites.map((s: { name: string; kind: string }) => `${s.kind} ${s.name}`)).toEqual([
      'action readBody', 'action validateAccountInput', 'action ensureEmailIsFree', 'action saveAccount',
      'action recordSignup', 'action sendWelcomeEmail', 'action formatAccount',
      'flow account/create', 'flow account/create: errors',
    ]);
    const saveCases = create.suites[3].cases;
    expect(saveCases.map((c: { name: string }) => c.name)).toEqual([...saveCases.map((c: { name: string }) => c.name)].sort());
    // covers: from the case name and from covers()
    expect(saveCases.find((c: { name: string }) => c.name === 'keeps the account on unsafe.state').covers).toEqual(['@writes state.account']);
    expect(saveCases[0].covers).toEqual(['@effect models.Account.create']);
    // reset() in the case dropped the effects of the steps before saveAccount
    expect(saveCases[0].effects.map((e: { action: string }) => e.action)).toEqual(['saveAccount', 'saveAccount', 'saveAccount', 'saveAccount']);
    // a rejected port call is kept with its outcome
    const errors = create.suites[8].cases.find((c: { name: string }) => c.name === 'keeps the account when the welcome mail fails');
    expect(errors.effects).toContainEqual({ action: 'sendWelcomeEmail', kind: 'port', target: 'mailer.send', access: 'write', outcome: 'threw', count: 1 });

    // source hashes are of the files, with \n line endings
    const sha = (file: string) => `sha256:${createHash('sha256').update(fs.readFileSync(file, 'utf8').replace(/\r\n?/g, '\n')).digest('hex')}`;
    expect(create.sources).toEqual({
      flow: sha(path.join(serverDir, 'src/flows/account/create.ts')),
      tests: [sha(path.join(serverDir, 'tests/flows/account/create.test.ts'))],
    });
  });
});
