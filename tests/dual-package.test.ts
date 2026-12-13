/**
 * The published shape: one package, an ES module build and a CommonJS build.
 * Needs `npm run build` first (it loads dist/).
 */
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const repo = process.cwd();
const pkg = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8'));
const requireBuilt = createRequire(path.join(repo, 'package.json'));

const VALUE_EXPORTS = ['DEFAULT_ARG_CAP', 'HELPER', 'REDACTED', 'SkuldTestError', 'UNKNOWN_ACTION', 'VERSION', 'WRITE_VERBS', 'covers', 'isWriteMethod', 'localHoaApi', 'resolveHoaApi', 'skuldTest'];

/** A fresh Node process, without what the runner this test runs in put in the environment. */
function node(args: string[], cwd: string = repo) {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(JEST_|VITEST|NODE_OPTIONS$|SKULD_TEST_|TEST$|NODE_ENV$)/.test(key)) delete env[key];
  }
  const result = spawnSync(process.execPath, args, { cwd, env, encoding: 'utf8', timeout: 100000 });
  if (result.status !== 0) throw new Error(`node ${args.join(' ').slice(0, 200)} failed:\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
}

function expectMain(main: any) {
  expect(Object.keys(main).filter((k) => k !== 'default' && k !== 'module.exports').sort()).toEqual(VALUE_EXPORTS);
  expect(typeof main.skuldTest).toBe('function');
  expect(typeof main.covers).toBe('function');
  expect(main.VERSION).toBe(pkg.version);
  expect(main.HELPER).toBe(`@skuldai/test ${pkg.version}`);
}

function expectReporters(jestReporter: any, vitestReporter: any) {
  expect(typeof jestReporter).toBe('function');
  expect(typeof vitestReporter).toBe('function');
  // constructible, the way each runner constructs them
  const forJest = new jestReporter({ rootDir: repo }, { root: '<rootDir>' });
  const forVitest = new vitestReporter({ root: '.' });
  for (const hook of ['onRunStart', 'onRunComplete']) expect(typeof forJest[hook]).toBe('function');
  for (const hook of ['onInit', 'onTestRunStart', 'onTestRunEnd', 'onFinished']) expect(typeof forVitest[hook]).toBe('function');
}

beforeAll(() => {
  for (const file of ['dist/cjs/index.js', 'dist/esm/index.js']) {
    if (!fs.existsSync(path.join(repo, file))) throw new Error(`${file} is missing: run "npm run build" before the tests.`);
  }
});

describe('the CommonJS build', () => {
  it('is loaded with require(): skuldTest, covers, VERSION and both reporters', () => {
    expectMain(requireBuilt('./dist/cjs/index.js'));

    const jestReporter = requireBuilt('./dist/cjs/jest-reporter.js');
    const vitestReporter = requireBuilt('./dist/cjs/vitest-reporter.js');
    // the class is the module itself, and also its `default`: both ways of reading a reporter work
    expectReporters(jestReporter, vitestReporter);
    expectReporters(jestReporter.default, vitestReporter.default);
    expect(jestReporter.default).toBe(jestReporter);
    expect(vitestReporter.default).toBe(vitestReporter);
    expect(jestReporter.__esModule).toBe(true);
    expect(jestReporter.name).toBe('SkuldJestReporter');
  });

  it('works in a plain Node CommonJS script, by package name: exports, a real run on the engine, the wrapper field', () => {
    const script = `
      const assert = require('node:assert');
      const main = require('@skuldai/test');
      const JestReporter = require('@skuldai/test/jest-reporter');
      const VitestReporter = require('@skuldai/test/vitest-reporter');
      const { Flows } = require('@codeinkit/flows');
      const { withRetry } = require('@codeinkit/flows-hoa');

      async function storePing(data, unsafe) { await unsafe.pings.save(data); unsafe.state.stored = true; return data; }
      const flow = { default: [withRetry(storePing, { maxAttempts: 1, idempotent: true })] };

      (async () => {
        const t = main.skuldTest({ Flows, ports: { clock: { now: () => 1 }, pings: { save: async () => undefined } }, flow: { id: 'ping/ping', module: flow } });
        await t.runFlow({ at: 1 });
        t.expectEffects([{ target: 'pings.save', access: 'write', wrapper: null }, { target: 'state.stored', wrapper: null }]);
        assert.strictEqual(typeof main.covers('@effect pings.save', () => 1), 'function');
        new JestReporter({ rootDir: process.cwd() }, {});
        new VitestReporter({});
        console.log(JSON.stringify({
          keys: Object.keys(main).sort(),
          version: main.VERSION,
          resolved: ['@skuldai/test', '@skuldai/test/jest-reporter', '@skuldai/test/vitest-reporter', '@skuldai/test/package.json'].map((id) => require.resolve(id)),
          reporters: [typeof JestReporter, JestReporter.default === JestReporter, typeof VitestReporter, VitestReporter.default === VitestReporter],
          effects: t.effects().map((e) => e.target + (e.wrapper ? ' <' + e.wrapper + '>' : '')).sort(),
        }));
      })().catch((error) => { console.error(error); process.exit(1); });
    `;
    const out = JSON.parse(node(['-e', script]));

    expect(out.keys).toEqual(VALUE_EXPORTS);
    expect(out.version).toBe(pkg.version);
    expect(out.resolved.map((file: string) => path.relative(repo, file).split(path.sep).join('/'))).toEqual([
      'dist/cjs/index.js', 'dist/cjs/jest-reporter.js', 'dist/cjs/vitest-reporter.js', 'package.json',
    ]);
    expect(out.reporters).toEqual(['function', true, 'function', true]);
    expect(out.effects).toEqual(['clock.now <withRetry>', 'clock.now <withRetry>', 'pings.save', 'state.stored']);
  });

  it('works in a .cjs file too', () => {
    const dir = fs.mkdtempSync(path.join(repo, '.skuld-test-tmp-'));
    try {
      fs.writeFileSync(path.join(dir, 'check.cjs'), 'const { skuldTest, VERSION } = require("@skuldai/test");\nconsole.log(typeof skuldTest, VERSION, typeof require("@skuldai/test/jest-reporter"));\n');
      expect(node([path.join(dir, 'check.cjs')]).trim()).toBe(`function ${pkg.version} function`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the ES module build', () => {
  it('is loaded with import(): skuldTest, covers, VERSION and both reporters as default exports', async () => {
    const load = (file: string) => import(pathToFileURL(path.join(repo, file)).href);

    expectMain(await load('dist/esm/index.js'));
    const jestReporter = await load('dist/esm/jest-reporter.js');
    const vitestReporter = await load('dist/esm/vitest-reporter.js');
    expectReporters(jestReporter.default, vitestReporter.default);
    expect(Object.keys(jestReporter)).toEqual(['default']);
    expect(Object.keys(vitestReporter)).toEqual(['default']);
  });

  it('works in a plain Node ES module, by package name', () => {
    const script = `
      import * as main from '@skuldai/test';
      import JestReporter from '@skuldai/test/jest-reporter';
      import VitestReporter from '@skuldai/test/vitest-reporter';
      new JestReporter({ rootDir: process.cwd() }, {});
      new VitestReporter({});
      console.log(JSON.stringify({
        keys: Object.keys(main).sort(),
        version: main.VERSION,
        resolved: ['@skuldai/test', '@skuldai/test/jest-reporter', '@skuldai/test/vitest-reporter'].map((id) => import.meta.resolve(id)),
      }));
    `;
    const out = JSON.parse(node(['--input-type=module', '-e', script]));

    expect(out.keys).toEqual(VALUE_EXPORTS);
    expect(out.version).toBe(pkg.version);
    expect(out.resolved.map((url: string) => url.slice(pathToFileURL(repo).href.length + 1))).toEqual([
      'dist/esm/index.js', 'dist/esm/jest-reporter.js', 'dist/esm/vitest-reporter.js',
    ]);
  });

  it('the two builds have the same exports', () => {
    const script = `
      import { createRequire } from 'node:module';
      const require = createRequire(import.meta.url);
      const out = {};
      for (const name of ['index', 'jest-reporter', 'vitest-reporter']) {
        const esm = await import('./dist/esm/' + name + '.js');
        const cjs = require('./dist/cjs/' + name + '.js');
        out[name] = [Object.keys(esm).sort(), Object.keys(cjs).sort()];
      }
      console.log(JSON.stringify(out));
    `;
    const file = path.join(repo, `.skuld-test-tmp-${process.pid}.mjs`);
    fs.writeFileSync(file, script);
    try {
      const out = JSON.parse(node([file]));
      for (const name of Object.keys(out)) expect(out[name][0]).toEqual(out[name][1]);
      expect(out.index[0]).toEqual(VALUE_EXPORTS);
    } finally {
      fs.rmSync(file, { force: true });
    }
  });
});

describe('package.json', () => {
  it('is publishable: public, not private, with the repository, and the version of the VERSION file', () => {
    expect(pkg.name).toBe('@skuldai/test');
    expect(pkg.private).toBeUndefined();
    expect(pkg.license).toBe('UNLICENSED');
    expect(pkg.publishConfig).toEqual({ access: 'public' });
    expect(pkg.repository).toEqual({ type: 'git', url: 'git+https://github.com/SkuldAI/test.git' });
    expect(pkg.version).toBe(fs.readFileSync(path.join(repo, 'VERSION'), 'utf8').trim());
    expect(pkg.scripts.prepublishOnly).toMatch(/^npm run build && /);
    expect(pkg.dependencies).toBeUndefined();
  });

  it('has an exports map with "types" first under "import" and "require", and every file exists after the build', () => {
    expect(Object.keys(pkg.exports)).toEqual(['.', './jest-reporter', './vitest-reporter', './package.json']);

    for (const entry of ['.', './jest-reporter', './vitest-reporter']) {
      const conditions = pkg.exports[entry];
      expect(Object.keys(conditions)).toEqual(['import', 'require']);
      for (const [condition, folder] of [['import', 'esm'], ['require', 'cjs']] as const) {
        expect(Object.keys(conditions[condition])).toEqual(['types', 'default']);
        const name = entry === '.' ? 'index' : entry.slice(2);
        expect(conditions[condition]).toEqual({ types: `./dist/${folder}/${name}.d.ts`, default: `./dist/${folder}/${name}.js` });
        for (const file of Object.values(conditions[condition]) as string[]) expect(fs.existsSync(path.join(repo, file))).toBe(true);
      }
    }
    expect(pkg.exports['./package.json']).toBe('./package.json');

    expect(pkg.main).toBe('./dist/cjs/index.js');
    expect(pkg.module).toBe('./dist/esm/index.js');
    expect(pkg.types).toBe('./dist/cjs/index.d.ts');
    for (const file of [pkg.main, pkg.module, pkg.types, ...Object.values(pkg.typesVersions['*']).flat() as string[]]) {
      expect(fs.existsSync(path.join(repo, file))).toBe(true);
    }

    // the markers that make Node (and TypeScript) read each build in its own module format
    expect(JSON.parse(fs.readFileSync(path.join(repo, 'dist/esm/package.json'), 'utf8'))).toEqual({ type: 'module' });
    expect(JSON.parse(fs.readFileSync(path.join(repo, 'dist/cjs/package.json'), 'utf8'))).toEqual({ type: 'commonjs' });
  });

  it('packs only dist, README.md, LICENSE, VERSION and package.json: no sources, tests or fixtures', () => {
    expect(pkg.files).toEqual(['dist', 'README.md', 'LICENSE', 'VERSION']);

    const npmCli = process.env.npm_execpath && /npm-cli\.js$/.test(process.env.npm_execpath)
      ? process.env.npm_execpath
      : path.join(path.dirname(process.execPath), '../lib/node_modules/npm/bin/npm-cli.js');
    if (!fs.existsSync(npmCli)) return; // no npm next to this Node: the whitelist above is the check

    const cache = fs.mkdtempSync(path.join(repo, '.skuld-test-tmp-'));
    let files: string[];
    try {
      const out = node([npmCli, 'pack', '--dry-run', '--json', '--ignore-scripts', '--cache', cache]);
      files = (JSON.parse(out)[0].files as Array<{ path: string }>).map((f) => f.path).sort();
    } finally {
      fs.rmSync(cache, { recursive: true, force: true });
    }

    expect(files.filter((f) => !f.startsWith('dist/'))).toEqual(['LICENSE', 'README.md', 'VERSION', 'package.json']);
    expect(files.filter((f) => /^(src|tests|fixtures|scripts|node_modules)\//.test(f) || /\.test\.|tsconfig|\.map$/.test(f))).toEqual([]);
    for (const folder of ['cjs', 'esm']) {
      for (const name of ['index', 'jest-reporter', 'vitest-reporter', 'prune', 'report', 'recorder']) {
        expect(files).toContain(`dist/${folder}/${name}.js`);
        expect(files).toContain(`dist/${folder}/${name}.d.ts`);
      }
      expect(files).toContain(`dist/${folder}/package.json`);
    }
  });
});
