/** covers(), the report channel between the test process and the reporter, and the package exports. */
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { Flows } from '@codeinkit/flows';

import { covers, skuldTest } from '../src/index';
import { channelDir, currentTest, drainChannel } from '../src/channel';

const flow = { default: [async function save(data: object, unsafe: any) { await unsafe.db.save(data); unsafe.state.saved = true; return data; }] };
const make = () => skuldTest({ Flows, ports: { db: { save: async () => undefined, fail: async () => { throw new Error('no'); } } }, flow: { id: 'x/save', module: flow } });

/** Runs `fn` with the report switched on and a private channel folder; returns what was sent. */
async function withChannel(fn: () => unknown | Promise<unknown>) {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'skuld-channel-')), 'channel');
  const before = { report: process.env.SKULD_TEST_REPORT, dir: process.env.SKULD_TEST_CHANNEL_DIR };
  process.env.SKULD_TEST_REPORT = '1';
  process.env.SKULD_TEST_CHANNEL_DIR = dir;
  try {
    await fn();
    return drainChannel(dir);
  } finally {
    if (before.report === undefined) delete process.env.SKULD_TEST_REPORT; else process.env.SKULD_TEST_REPORT = before.report;
    if (before.dir === undefined) delete process.env.SKULD_TEST_CHANNEL_DIR; else process.env.SKULD_TEST_CHANNEL_DIR = before.dir;
  }
}

describe('report channel', () => {
  it('knows the running test from the runner, without importing it', () => {
    const { file, name } = currentTest();
    expect(file).toMatch(/tests[\\/]channel\.test\.ts$/);
    expect(name).toMatch(/^report channel( >)? knows the running test from the runner, without importing it$/);
  });

  it('sends nothing when SKULD_TEST_REPORT is not 1', async () => {
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'skuld-channel-')), 'channel');
    const before = process.env.SKULD_TEST_CHANNEL_DIR;
    process.env.SKULD_TEST_CHANNEL_DIR = dir;
    try {
      expect(process.env.SKULD_TEST_REPORT).not.toBe('1');
      const t = make();
      await t.runFlow({});
      t.reset();
      await covers('@effect db.save', async () => undefined)();
      expect(fs.existsSync(dir)).toBe(false);
    } finally {
      if (before === undefined) delete process.env.SKULD_TEST_CHANNEL_DIR; else process.env.SKULD_TEST_CHANNEL_DIR = before;
    }
  });

  it('sends the flow steps, every effect with its case, late outcomes, resets and covers', async () => {
    const records = await withChannel(async () => {
      const t = make();
      await t.runFlow({ a: 'secret value' });
      t.reset();
      await t.unsafe.db.fail().catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 0));
      await covers(['@effect db.save', '@writes state.saved'], async () => undefined)();
    });

    const here = currentTest();
    expect(records.map((r) => r.t)).toEqual(['f', 'e', 'e', 'r', 'e', 'o', 'c', 'c']);
    expect(records[0]).toEqual({ t: 'f', file: here.file, flow: 'x/save', steps: ['save'] });
    expect(records[1]).toMatchObject({ t: 'e', file: here.file, name: here.name, action: 'save', kind: 'port', target: 'db.save', access: 'write', outcome: 'ok' });
    expect(records[2]).toMatchObject({ action: 'save', kind: 'state', target: 'state.saved' });
    expect(records[4]).toMatchObject({ action: 'unknown', target: 'db.fail' });
    expect(records[5]).toEqual({ t: 'o', id: (records[4] as { id: string }).id, outcome: 'threw' });
    expect(records.slice(6)).toEqual([
      { t: 'c', file: here.file, name: here.name, tag: '@effect db.save' },
      { t: 'c', file: here.file, name: here.name, tag: '@writes state.saved' },
    ]);
    // argument values never leave the test process
    expect(JSON.stringify(records)).not.toContain('secret value');
  });

  it('uses SKULD_TEST_CHANNEL_DIR, or a folder of the temp dir named after the working directory', () => {
    const before = process.env.SKULD_TEST_CHANNEL_DIR;
    delete process.env.SKULD_TEST_CHANNEL_DIR;
    try {
      expect(channelDir('/a/project')).toBe(channelDir('/a/project'));
      expect(channelDir('/a/project')).not.toBe(channelDir('/another/project'));
      expect(path.dirname(channelDir('/a/project'))).toBe(os.tmpdir());
      process.env.SKULD_TEST_CHANNEL_DIR = '/tmp/skuld-custom';
      expect(channelDir('/a/project')).toBe(path.resolve('/tmp/skuld-custom'));
    } finally {
      if (before === undefined) delete process.env.SKULD_TEST_CHANNEL_DIR; else process.env.SKULD_TEST_CHANNEL_DIR = before;
    }
  });
});

describe('covers', () => {
  it('returns the test function wrapped: same arguments, same result, same length', async () => {
    const fn = covers('@effect db.save', async (a: number, b: number) => a + b);
    expect(fn.length).toBe(2);
    expect(await fn(1, 2)).toBe(3);
    expect(covers('@x y', () => 'sync')()).toBe('sync');
    expect(covers('@x y', () => undefined).length).toBe(0);
  });

  it('refuses an empty tag line or a missing function', () => {
    expect(() => covers('  ', () => undefined)).toThrow('a tag line is required');
    expect(() => covers('@effect x', undefined as unknown as () => void)).toThrow('the second argument is the test function');
  });
});

describe('package exports', () => {
  it('the built package loads in plain Node through ".", "./jest-reporter" and "./vitest-reporter"', () => {
    const script = `
      const main = await import('@skuldai/test');
      const jest = await import('@skuldai/test/jest-reporter');
      const vitest = await import('@skuldai/test/vitest-reporter');
      console.log(JSON.stringify({
        main: Object.keys(main).sort(),
        jest: typeof jest.default, vitest: typeof vitest.default,
        jestHooks: ['onRunStart', 'onRunComplete'].every((h) => typeof jest.default.prototype[h] === 'function'),
        vitestHooks: ['onInit', 'onTestRunEnd', 'onFinished'].every((h) => typeof vitest.default.prototype[h] === 'function'),
      }));
    `;
    const env: Record<string, string | undefined> = { ...process.env };
    delete env.NODE_OPTIONS;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: process.cwd(), env, encoding: 'utf8' });
    expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout)).toEqual({
      main: ['DEFAULT_ARG_CAP', 'HELPER', 'REDACTED', 'SkuldTestError', 'UNKNOWN_ACTION', 'VERSION', 'WRITE_VERBS', 'covers', 'isWriteMethod', 'localHoaApi', 'resolveHoaApi', 'skuldTest'],
      jest: 'function',
      vitest: 'function',
      jestHooks: true,
      vitestHooks: true,
    });
    for (const file of ['index.d.ts', 'jest-reporter.d.ts', 'vitest-reporter.d.ts']) {
      expect(fs.existsSync(path.join(process.cwd(), 'dist', file))).toBe(true);
    }
  });
});
