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
const cjsDir = path.join(repo, 'fixtures/cjs');

interface RunOutput {
  out: string;
  channel: string;
  status: number | null;
  log: string;
}

/** `jest-cjs` is jest without the ESM flag: the CommonJS fixture. `out` is given to run on a folder that already has files. */
function run(kind: 'jest' | 'jest-cjs' | 'vitest', cwd: string, args: string[], report: boolean, out: string = fs.mkdtempSync(path.join(os.tmpdir(), 'skuld-e2e-out-'))): RunOutput {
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

  const command = kind !== 'vitest' ? [jestBin, '--config', 'jest.config.cjs', ...args] : [vitestBin, 'run', '--config', 'vitest.config.ts', ...args];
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
  for (const file of ['dist/cjs/jest-reporter.js', 'dist/esm/vitest-reporter.js']) {
    if (!fs.existsSync(path.join(repo, file))) throw new Error(`${file} is missing: run "npm run build" before the tests.`);
  }
});

const staleReport = (key: 'flow' | 'action', id: string) =>
  `${JSON.stringify({ schema: 1, helper: '@skuldai/test 0.1.0', [key]: id, sources: { [key]: 'missing', tests: [] }, suites: [] }, null, 2)}\n`;

/** An out dir as an earlier run left it: reports of a flow and an action that are gone, and files that are not ours. */
function seededOut(): { out: string; seeded: Record<string, string> } {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'skuld-e2e-out-'));
  const seeded: Record<string, string> = {
    'gone/removed_flow.json': staleReport('flow', 'gone/removed_flow'),
    'actions/gone/removedAction.json': staleReport('action', 'gone/removedAction'),
    'unrelated.json': '{"name":"not a report"}\n',
    'gone/notes.json': '[1, 2, 3]\n',
  };
  for (const [rel, content] of Object.entries(seeded)) {
    fs.mkdirSync(path.dirname(path.join(out, rel)), { recursive: true });
    fs.writeFileSync(path.join(out, rel), content);
  }
  return { out, seeded };
}

const STALE = ['actions/gone/removedAction.json', 'gone/removed_flow.json'];
const PRUNE_LINE = /@skuldai\/test: removed 2 stale reports: .*removedAction\.json, .*removed_flow\.json/;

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
    expect(Object.keys(reports)).toHaveLength(4); // the CommonJS fixture's report is checked in its own suite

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
          for (const effect of testCase.effects) {
            // `wrapper` is the last key, and only there when a wrapper made the call
            expect(Object.keys(effect)).toEqual('wrapper' in effect ? ['action', 'kind', 'target', 'access', 'outcome', 'count', 'wrapper'] : ['action', 'kind', 'target', 'access', 'outcome', 'count']);
            if ('wrapper' in effect) expect(effect.wrapper).toMatch(/^[A-Za-z_$][\w$]*$/);
          }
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
    // the wrapper's own calls name it; the action's own calls have no `wrapper` key
    const claims = saveCases.find((c: { name: string }) => c.name === 'claims the Idempotency-Key through its wrapper').effects;
    expect(claims).toContainEqual({ action: 'saveAccount', kind: 'port', target: 'idempotency.claim', access: 'write', outcome: 'ok', count: 1, wrapper: 'withIdempotency' });
    expect(claims).toContainEqual({ action: 'saveAccount', kind: 'port', target: 'idempotency.set', access: 'write', outcome: 'ok', count: 1, wrapper: 'withIdempotency' });
    expect(claims).toContainEqual({ action: 'saveAccount', kind: 'port', target: 'models.Account.create', access: 'write', outcome: 'ok', count: 1 });
    expect(claims).toContainEqual({ action: 'saveAccount', kind: 'state', target: 'state.account', access: 'write', outcome: 'ok', count: 1 });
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

describe('the CommonJS fixture (jest 30 + ts-jest, no ESM flag)', () => {
  it('requires the package by name, uses the reporter by name, and gives the committed report twice', () => {
    if (!fs.existsSync(path.join(cjsDir, 'node_modules/@skuldai/test/package.json'))) throw new Error('fixtures/cjs is not linked to the package: run "npm run build".');
    const first = run('jest-cjs', cjsDir, [], true);
    const second = run('jest-cjs', cjsDir, ['--runInBand'], true);
    expectPassed(first);
    expectPassed(second);

    const a = tree(first.out);
    expect(Object.keys(a)).toEqual(['ping/ping.json']);
    expect(tree(second.out)).toEqual(a);
    expect(a).toEqual(tree(path.join(cjsDir, 'tests/skuld-effects')));

    // the retry wrapper's own clock reads name it; the action's write does not
    const effects = JSON.parse(a['ping/ping.json'] as string).suites[1].cases[0].effects;
    expect(effects).toEqual([
      { action: 'storePing', kind: 'port', target: 'clock.now', access: 'read', outcome: 'ok', count: 2, wrapper: 'withRetry' },
      { action: 'storePing', kind: 'port', target: 'pings.save', access: 'write', outcome: 'ok', count: 1 },
    ]);
  });

  it('writes nothing without SKULD_TEST_REPORT=1', () => {
    const result = run('jest-cjs', cjsDir, [], false);
    expectPassed(result);
    expect(tree(result.out)).toEqual({});
  });
});

describe('stale reports', () => {
  it('jest: a full run deletes the reports of a flow and an action that are gone, and nothing else', () => {
    const { out, seeded } = seededOut();
    const result = run('jest', serverDir, [], true, out);
    expectPassed(result);

    const after = tree(out);
    expect(Object.keys(after).sort()).toEqual(['account/create.json', 'actions/account/ensureEmailIsFree.json', 'gone/notes.json', 'unrelated.json']);
    expect(after['unrelated.json']).toBe(seeded['unrelated.json']);
    expect(after['gone/notes.json']).toBe(seeded['gone/notes.json']);
    expect(fs.existsSync(path.join(out, 'actions/gone'))).toBe(false); // the folder it emptied is removed
    expect(result.log).toMatch(PRUNE_LINE);
  });

  it('jest: a run with a test name filter, a path filter, or without SKULD_TEST_REPORT=1 deletes nothing', () => {
    const runs: Array<[string[], boolean]> = [
      [['-t', 'saveAccount'], true],
      [['tests/flows/account'], true],
      [['--testPathPatterns', 'ensureEmailIsFree'], true],
      [['--shard=1/1'], true],
      [[], false],
    ];
    for (const [args, report] of runs) {
      const { out, seeded } = seededOut();
      const result = run('jest', serverDir, args, report, out);
      expectPassed(result);
      const after = tree(out);
      for (const [rel, content] of Object.entries(seeded)) expect(after[rel]).toBe(content);
      for (const rel of STALE) expect(Object.keys(after)).toContain(rel);
      expect(result.log).not.toMatch(/removed \d+ stale/);
    }
  });

  it('vitest: a full run deletes the reports of a flow and an action that are gone, and nothing else', () => {
    const { out, seeded } = seededOut();
    const result = run('vitest', clientDir, [], true, out);
    expectPassed(result);

    const after = tree(out);
    expect(Object.keys(after).sort()).toEqual(['actions/note/showSaved.json', 'gone/notes.json', 'note/submit_note.json', 'unrelated.json']);
    expect(after['unrelated.json']).toBe(seeded['unrelated.json']);
    expect(after['gone/notes.json']).toBe(seeded['gone/notes.json']);
    expect(fs.existsSync(path.join(out, 'actions/gone'))).toBe(false);
    expect(result.log).toMatch(PRUNE_LINE);
  });

  it('vitest: a run with a test name filter, a file filter, or without SKULD_TEST_REPORT=1 deletes nothing', () => {
    const runs: Array<[string[], boolean]> = [
      [['-t', 'showSaved'], true],
      [['tests/flows/note'], true],
      [['--shard=1/1'], true],
      [['--exclude', '**/actions/**'], true],
      [[], false],
    ];
    for (const [args, report] of runs) {
      const { out, seeded } = seededOut();
      const result = run('vitest', clientDir, args, report, out);
      expectPassed(result);
      const after = tree(out);
      for (const [rel, content] of Object.entries(seeded)) expect(after[rel]).toBe(content);
      for (const rel of STALE) expect(Object.keys(after)).toContain(rel);
      expect(result.log).not.toMatch(/removed \d+ stale/);
    }
  });
});
