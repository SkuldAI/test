/**
 * Builds the package twice with plain tsc: ES modules to dist/esm, CommonJS to dist/cjs.
 *
 *   dist/esm/package.json  {"type":"module"}     the .js and .d.ts files there are ESM
 *   dist/cjs/package.json  {"type":"commonjs"}   the .js and .d.ts files there are CommonJS
 *
 * In the CommonJS build the two reporters are also `module.exports` itself (the class, with
 * `.default` and `__esModule`), so `require('@skuldai/test/jest-reporter')` gives the class.
 */
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const tsc = path.join(root, 'node_modules/typescript/bin/tsc');

fs.rmSync(dist, { recursive: true, force: true });

for (const project of ['tsconfig.build.json', 'tsconfig.cjs.json']) {
  const result = spawnSync(process.execPath, [tsc, '-p', project], { cwd: root, stdio: 'inherit' });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

fs.writeFileSync(path.join(dist, 'esm/package.json'), '{"type":"module"}\n');
fs.writeFileSync(path.join(dist, 'cjs/package.json'), '{"type":"commonjs"}\n');

const REPORTER_FOOTER = `
// Added by scripts/build.mjs: the class is the module, for require() and for jest's "reporters".
module.exports = Object.assign(exports.default, exports);
Object.defineProperty(module.exports, '__esModule', { value: true });
`;
for (const name of ['jest-reporter.js', 'vitest-reporter.js']) {
  const file = path.join(dist, 'cjs', name);
  const code = fs.readFileSync(file, 'utf8');
  if (!/exports\.default = /.test(code)) throw new Error(`${name}: no default export in the CommonJS build`);
  fs.writeFileSync(file, code.replace(/\n*$/, '\n') + REPORTER_FOOTER);
}

// the version is written in three places; a build with different values must not be published
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const versionFile = fs.readFileSync(path.join(root, 'VERSION'), 'utf8').trim();
const versionSource = /VERSION = '([^']+)'/.exec(fs.readFileSync(path.join(root, 'src/version.ts'), 'utf8'))?.[1];
if (version !== versionFile || version !== versionSource) {
  throw new Error(`version mismatch: package.json ${version}, VERSION ${versionFile}, src/version.ts ${versionSource}`);
}

// The CommonJS fixture resolves the package by name, as an installed project does (jest does not
// resolve a package's own name from inside it). node_modules is not committed, so the link is made here.
const fixture = path.join(root, 'fixtures/cjs');
if (fs.existsSync(fixture)) {
  const link = path.join(fixture, 'node_modules/@skuldai/test');
  fs.rmSync(link, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(root, link, 'junction');
}
