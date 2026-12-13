# @skuldai/test

The test helper of the Skuld tests convention for [@codeinkit/flows](https://github.com/CodeInKit/flows) projects.

- A **recording `unsafe`** built from your fake ports: every port call, every `unsafe.state` write and every `res` write is recorded and attributed to the step that made it.
- **Flow-local steps without exports**: a step is reached by its name through the flow's default-exported array, run alone or with the flow run up to it on your real engine.
- A **deterministic side-effects report** (`tests/skuld-effects/**`), written by a jest or vitest reporter, that Skuld reads and compares with the `@effect` and `@writes` tags.

No runtime dependency and no runner import: it uses `Proxy`, never `jest.fn` or `vi.fn`, and works the same on jest and vitest, server and client.

Status: 0.1.0, published on npm as a public package. No license has been chosen yet, so all rights are reserved (see `LICENSE`). Node 22 or later. One package with two builds: ES modules and CommonJS.

## Install

```sh
npm i -D @skuldai/test
```

Optional peers: `@codeinkit/flows` 4.0.0-alpha.1 (you pass your own `Flows` class in, so no second copy of the engine is loaded), `@codeinkit/flows-hoa` 0.2.0-alpha.1 (used to read wrapper metadata when installed; a local reader of the same metadata is the fallback), `jest` or `vitest` (only for the reporters).

### ES modules or CommonJS

The package ships both builds and Node picks the right one: `import` gets `dist/esm`, `require()` gets `dist/cjs`. Types come with each build. Nothing has to be configured for that.

| You write | You get |
|---|---|
| `import { skuldTest, covers } from '@skuldai/test'` | the ES module build |
| `const { skuldTest, covers } = require('@skuldai/test')` | the CommonJS build |
| `'@skuldai/test/jest-reporter'` in jest's `reporters` | the reporter class, in the build that matches how jest loads it |
| `'@skuldai/test/vitest-reporter'` in vitest's `reporters` | the reporter class (ES module build) |

**Jest 30 with ts-jest in CommonJS mode** (the default of ts-jest, no ESM flags). Test files keep their `import` lines; ts-jest compiles them to `require()` calls:

```js
// jest.config.js
module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/tests'],
  testMatch: ['**/*.test.ts'],
  transform: {
    '^.+\\.ts$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.json' }],
  },
  reporters: ['default', ['@skuldai/test/jest-reporter', { root: '<rootDir>' }]],
};
```

```json
// tsconfig.json (the part that matters)
{ "compilerOptions": { "module": "CommonJS", "moduleResolution": "Node10", "esModuleInterop": true, "types": ["node", "jest"] } }
```

`fixtures/cjs` is such a project, and the package's tests run it.

**Jest in ESM mode** (`NODE_OPTIONS=--experimental-vm-modules`, ts-jest with `useESM`) works too; see `fixtures/server/jest.config.cjs`. **Vitest** needs nothing special.

In the CommonJS build each reporter module is the class itself: `require('@skuldai/test/jest-reporter')` returns the class, and `.default` on it is the same class. So jest's `reporters` entry, `const Reporter = require(path)` and `import Reporter from` (with `esModuleInterop`) all get it.

Use one build per process. If the same process loads both (one file with `import`, another with `require`), each copy has its own recorder, and an effect recorded through one copy is not seen by a `skuldTest` of the other. The reporter is not affected: it runs in the runner's main process and reads the effects from files.

## The convention in short

| Source | Test file |
|---|---|
| `<root>/src/flows/<domain>/<flow>.ts` | `<root>/tests/flows/<domain>/<flow>.test.ts` (required) |
| `<root>/src/actions/<domain>/<action>.ts` used by more than one flow | `<root>/tests/actions/<domain>/<action>.test.ts` (required) |

Inside a flow's test file:

- one suite per step, named exactly after the step: `describe('saveAccount')`. The step name is the function name, or the innermost action's name when HOAs wrap it;
- one whole-flow suite named after the flow id: `describe('account/create')`;
- optional topic suites: `describe('account/create: errors')`.

Every step of a flow should be a uniquely named function. A case that proves one tag line of the action's doc comment starts with that line: `it('@effect models.Account.create - stores the account once')`, or uses `covers()`.

A complete example lives in `fixtures/server` (jest) and `fixtures/client` (vitest).

```ts
import { Flows } from '@codeinkit/flows';
import { covers, skuldTest } from '@skuldai/test';
import * as createAccount from '../../../src/flows/account/create';
import { fakePorts, fakeReq } from '../../support/fakes';

const setup = () => skuldTest({
  Flows,
  ports: fakePorts(),
  flow: { id: 'account/create', module: createAccount },
  scope: { req: fakeReq({ email: 'ada@example.com', name: 'Ada' }) },
});

describe('saveAccount', () => {
  it('@effect models.Account.create - stores the account once', async () => {
    const t = setup();
    const before = await t.runUntil('saveAccount', { params: {}, query: {}, headers: {} });
    t.reset();
    await t.runStep('saveAccount', before.data);
    t.expectEffects([
      { target: 'models.Account.create', access: 'write' },
      { target: 'state.account', access: 'write' },
    ]);
  });
});

describe('account/create', () => {
  it('creates the account and answers 201', async () => {
    const t = setup();
    const out = await t.runFlow({ params: {}, query: {}, headers: {} });
    expect(out.status).toBe(201);
  });
});
```

## API

```ts
const t = skuldTest({
  Flows,                 // your engine class
  ports,                 // your fake ports. Only read, never written: deep-frozen ports work
  flow: { id, module },  // the flow id and the imported module (import * as m from '<flow file>')
  scope: { req, res },   // optional: what the trigger adds. `res` writes are recorded
  state: {},             // optional: the starting unsafe.state (a copy is used)
  flows: { 'other/flow': otherModule },  // optional: flows a step may jump to with $$.jump
  mutating: { 'models.*': ['save', 'create', 'updateOne'] },  // optional: write methods per port path
  engineOptions: { clone: 'structured' },  // optional: extra options for the Flows constructor
  freezePorts: true,     // optional: treat plain port objects as frozen, like the engine (default true)
  argCap: 2048,          // optional: cap of one argument snapshot in bytes
});
```

| Member | What it does |
|---|---|
| `t.steps()` | `[{ index, name, wrappers, anonymous?, duplicate? }]`, read from `module.default`. `name` is `null` for an unnamed function; `wrappers` lists the HOAs, outermost first. |
| `t.unsafe` | The recording unsafe: one object with the scope, the ports and `state`, the shape the engine builds. Read it again after a run: a run on the engine starts a fresh `state`. |
| `t.runStep(step, data, { inner?, state? })` | Calls the step with `data` and `t.unsafe` and returns its result. With wrappers the whole wrapped step runs; `inner: true` calls the innermost action. `state` replaces `unsafe.state` first. |
| `t.runUntil(step, input, { state? })` | Runs the steps before `step` on your engine. Returns `{ data, state, ended?, jumpedTo? }`: `data` is what the step would receive. |
| `t.runThrough(step, input, { state? })` | The same, including the step. `data` is the data after it. |
| `t.runFlow(input, { state? })` | Runs the whole array on your engine and returns the flow's output. Rejects with the step's error. |
| `t.effects()` | The `Effect[]` recorded since the last reset. |
| `t.effectsOf(step)` | Only the effects attributed to that step (a name, or `{ index }`). |
| `t.stateWrites()` | `[{ key: 'state.account', action }]`. |
| `t.reset()` | Drops the recorded effects (also from the report of the running case). Keeps the state. |
| `t.expectEffects(list, { reads? })` | Throws when the recorded effects differ from `list`. See below. |
| `covers(tagLine, fn)` | Returns `fn` wrapped; the case that runs it is marked as proving `tagLine` (a string or a list). `it('name', covers('@writes state.account', async () => { await t.runFlow({}); }))`. |

A `step` is a name (`'saveAccount'`) or `{ index: 3 }`. A name that is listed twice, or that no step has, throws a clear error that asks for `{ index }`; `{ index }` always works.

```ts
interface Effect {
  action: string;                        // the step name, '#<index>' for an unnamed step, or 'unknown'
  kind: 'port' | 'state' | 'response';
  target: string;                        // 'models.Note.save', 'models.Note.new', 'state.account', 'res.status'
  access: 'read' | 'write';
  args: unknown[];                       // capped and redacted
  outcome: 'ok' | 'threw';               // 'threw' also when the returned promise rejects
  hoa?: string[];                        // wrappers around the step, e.g. ['withIdempotency']
  wrapper?: string;                      // the wrapper that made this call itself, e.g. 'withIdempotency'
}
```

### What is recorded

- **Ports**, deep: every method call below a port, with the dotted path as the target. The fake's result is returned as it is.
- **Model classes**: `new unsafe.models.Note(fields)` is recorded as `models.Note.new` (a read) and the instance's methods under the class, `models.Note.save`. Static methods too. `instanceof` keeps working.
- **State**: assigning or deleting `unsafe.state.<key>` is a `state` write on `state.<key>`.
- **Response**: calls on `scope.res` (`status`, `json`, `send`, `setHeader` and the like) and assignments (`res.statusCode = 201`) are `response` effects. Methods starting with `get`, `has` or `is` are reads, the rest writes.
- **Attribution**: the running step, also after an `await` (it follows the async call chain). Calls a wrapper makes itself (`idempotency.claim`, the retry's `clock.sleep`, the attempt reports' `clock.now`) are attributed to the wrapped action too, and they carry `wrapper`, the name of the wrapper that made them. Every effect of a wrapped step carries `hoa`, the list of the wrappers around the step. An effect made outside any step is `unknown`.
- **`wrapper` or not**: `hoa` says "this step is wrapped"; `wrapper` says "the wrapper made this call, not the action". The name is the one in the flows-hoa metadata (`withRetry`, `withTimeout`, `withFallback`, `withGuard`, `withIdempotency`, or the `wrapper` a custom `defineHoa` gives). The key is absent when the action made the call, and when the helper cannot know (see Limits, 8).
- **Frozen ports**: proxies never sit on the real object and nothing is written to your ports. Plain port objects and arrays are read-only for the code under test, as after the engine's deep freeze; class instances are not, as in the engine.
- **Arguments**: a JSON-safe copy taken at call time, each argument capped at 2 KB, values of keys matching `authorization|token|password|secret|cookie` replaced by `[redacted]`. Arguments never go to the report.

Not recorded: `toString`, `valueOf`, `toJSON`, `then` and the like; array methods; symbol-keyed members; reads of plain properties; documents a port call returns (see Limits).

### read or write

A method is a write when one of the words of its name is a write verb, the rule of Skuld's FLOW-016 with a longer list:

`save create insert update upsert delete remove destroy drop clear set put patch post send publish emit dispatch push write add append replace enqueue charge claim commit increment decrement`

So `save`, `insertOne`, `findOneAndUpdate`, `deleteMany`, `sendMail` are writes; `find`, `getSettings`, `info`, `now` are reads. The list is exported as `WRITE_VERBS`.

`mutating` overrides it per port path. The key is matched against the path of the object that owns the method (`models.Note` for `models.Note.save`), `*` matches any run of characters, the first matching key wins, and for a matching path a method is a write exactly when it is in the list. UI ports usually need it: `{ toast: ['show'], nav: ['back', 'go'], store: ['dispatch'] }`.

### expectEffects

```ts
t.expectEffects([
  { target: 'models.Account.create', access: 'write' },
  { target: 'state.account' },
]);
```

Each entry stands for one recorded effect (`count: n` for n) and may also give `action`, `kind`, `outcome` and `wrapper` (`wrapper: 'withIdempotency'` for a call that wrapper made, `wrapper: null` for a call the action made itself). Order does not matter. It throws when an entry has no recorded effect (missing) or a recorded **write** is not in the list (extra). Reads are not side effects: an unlisted read is ignored, a listed read must exist. Pass `{ reads: true }` to compare reads too. `t.expectEffects([])` means "this wrote nothing".

### Runs on the engine

`runUntil`, `runThrough` and `runFlow` create a fresh instance of your `Flows` class for every run, the v4 way: the recording ports go to the constructor (`new Flows(options)` with your `engineOptions`, the recording `ports` and `freezePorts: false`; the proxies keep plain ports read-only themselves) and the scope and state go to the third argument of `execute(flowId, input, scope)`. The flow is registered under its own id with a copy of the array whose steps are wrapped for attribution; the copies keep the function names and the HOA metadata. Data is cloned between steps by the engine, and every run starts with a fresh state (the `state` option), which is `t.unsafe.state` afterwards, so `runStep` after `runUntil` sees the state the earlier steps built.

## The effects report

Add the reporter to the runner config. It writes **only when `SKULD_TEST_REPORT=1`**, so a normal `npm test` never changes files:

```sh
SKULD_TEST_REPORT=1 npm test   # then commit tests/skuld-effects with the code
```

jest:

```js
// jest.config.js
reporters: ['default', ['@skuldai/test/jest-reporter', { root: '<rootDir>' }]],
```

vitest:

```ts
// vitest.config.ts
test: { reporters: ['default', ['@skuldai/test/vitest-reporter', { root: '.' }]] }
// or: import SkuldReporter from '@skuldai/test/vitest-reporter'; reporters: ['default', new SkuldReporter()]
```

Options (all optional): `root` (the folder that holds `src/` and `tests/`; default: jest's `rootDir`, vitest's `root`), `srcDir` (`src`), `testsDir` (`tests`), `outDir` (`<testsDir>/skuld-effects`, relative to the root).

Output, one file per test file's flow or action:

- `tests/flows/<domain>/<flow>.test.ts` gives `tests/skuld-effects/<domain>/<flow>.json`
- `tests/actions/<domain>/<action>.test.ts` gives `tests/skuld-effects/actions/<domain>/<action>.json`

```json
{
  "schema": 1,
  "helper": "@skuldai/test 0.1.0",
  "flow": "account/create",
  "sources": {
    "flow": "sha256:<hash of src/flows/account/create.ts>",
    "tests": ["sha256:<hash of tests/flows/account/create.test.ts>"]
  },
  "suites": [
    {
      "name": "saveAccount",
      "kind": "action",
      "cases": [
        {
          "name": "@effect models.Account.create - stores the account once",
          "covers": ["@effect models.Account.create"],
          "status": "passed",
          "effects": [
            { "action": "saveAccount", "kind": "port", "target": "idempotency.claim", "access": "write", "outcome": "ok", "count": 1, "wrapper": "withIdempotency" },
            { "action": "saveAccount", "kind": "port", "target": "models.Account.create", "access": "write", "outcome": "ok", "count": 1 }
          ]
        }
      ]
    },
    { "name": "account/create", "kind": "flow", "cases": [] }
  ]
}
```

- An action file's report has `"action": "<domain>/<action>"` in place of `"flow"`, and `sources.action` in place of `sources.flow`.
- **Suites**: a top-level `describe` equal to the flow id, or `'<flow id>: <topic>'`, is a `flow` suite; one equal to a step name is an `action` suite. Any other top-level suite, and a case outside every `describe`, is left out. Nested `describe` names become part of the case name (`'when saving > fails loudly'`).
- **covers**: the tag line at the start of the case name (the text before `' - '`, when the name starts with `@`), plus the `covers()` calls, sorted.
- **status**: `passed`, `failed` or `skipped` (todo and pending count as skipped). Effects of failed cases are kept.
- **effects**: one entry per different call, with `count`. The keys, in this order: `action`, `kind`, `target`, `access`, `outcome`, `count`, and `wrapper` when a wrapper made the call.
- **wrapper** (string, optional): the name of the wrapper (higher-order action) that made the call itself, for example `"withIdempotency"` on `idempotency.claim` and `idempotency.set`, or `"withRetry"` on `clock.sleep`. The key is left out when the wrapped action made the call, and on every effect of a step that has no wrapper; it is never `null` or empty. The same target called by the action and by a wrapper gives two entries. Skuld reads it to keep the wrapper's effects apart from the ones the action must declare with `@effect`. The field was added without a new `schema` number: a reader of schema 1 that does not know it can ignore it.
- **Deterministic**: no timestamps, durations, run ids, paths or argument values. Fixed key order. Action suites in the order of the flow's steps, then the flow suites; cases by name; effects by action, target, access, and for the same call the action's own entry before the wrappers' entries by name. Source hashes are sha256 of the file contents with line endings normalised to `\n`; a source file that cannot be found is `"missing"`. The same code and tests give byte-identical files, on jest and on vitest. A file whose content did not change is not rewritten.
- Only the test files that ran are written.

### Stale reports

When a flow or a shared action is deleted, its report is deleted by the next **full run** with `SKULD_TEST_REPORT=1`. The reporter prints one line when it deletes something (`@skuldai/test: removed 1 stale report: tests/skuld-effects/note/old_note.json`) and nothing otherwise.

A report is deleted only when all of this is true:

1. the run is a full run (see below);
2. the file is under the out dir, ends in `.json`, is valid JSON, has the shape of a report of this helper (`schema`, a `helper` that starts with `@skuldai/test`, `sources`, `suites`, and `flow` or `action`), and sits at the path its own id gives (`<flow id>.json`, or `actions/<action id>.json`);
3. no source file exists for it: `<srcDir>/flows/<flow id>` or `<srcDir>/actions/<action id>` with one of the extensions `.ts .tsx .mts .cts .js .jsx .mjs .cjs`, the same lookup the reporter uses for the source hash;
4. this run did not write it;
5. the folder `<srcDir>/flows` (for a flow report) or `<srcDir>/actions` (for an action report) exists. A missing folder is taken as a wrong `root` or `srcDir`, not as "everything was deleted".

Any other file is left alone. A folder that the deletion emptied is removed; the out dir itself stays.

A **full run** on jest: no `-t` / `--testNamePattern`, no path pattern or path on the command line, no `--runTestsByPath`, `--findRelatedTests`, `--onlyChanged`, `--changedSince`, `--lastCommit`, `--onlyFailures`, `--shard`, `--filter`, `--listTests`, no watch mode; and the run was not interrupted, had no run error, loaded every test file, ran at least one, and did not stop on `--bail`. The reporter reads this from jest's global config and the aggregated result.

A **full run** on vitest: no `-t` / `--testNamePattern`, no file filter on the command line, no `--changed`, `--related`, `--shard`, `--project`, `--dir`, `--exclude`, `--standalone`, `--merge-reports`, no watch mode (and not a rerun); and the run was not interrupted, had no unhandled error, collected every test file, ran at least one, and did not stop on `--bail`. The reporter reads this from the resolved config it gets in `onInit` and from the arguments of `onTestRunEnd`.

Failed tests alone do not make a run partial. Whenever the reporter is not sure, the run counts as partial and nothing is deleted.

Limits of the rule:

- A filter written into the config file cannot be told from the project's normal setup. A narrower `testMatch`, `roots`, `testPathIgnorePatterns` or `projects` (jest), or `include`, `exclude` or a workspace (vitest), still counts as a full run. That is safe, because a report is only deleted when its source file is gone, whatever ran. The other way round, `dir` set in a vitest config file always counts as partial, so such a project never prunes.
- `.only`, `.skip` and `.todo` inside test files do not make a run partial.
- A report whose test file was deleted while the flow still exists is kept (Skuld reports the missing test instead).
- When the last flow, or the last shared action, is deleted together with its folder, its reports stay (rule 5). Delete them by hand.
- A report that was moved or edited by hand so that it no longer sits at the path of its id is never deleted.
- Only vitest 3.2 and jest 30 were run. The jest 29 option name (`testPathPattern`) and the vitest 2 hook (`onFinished`, which gives no "interrupted" reason) are handled but not tested against those versions.

### How effects reach the reporter

Tests run in workers, the reporter in the runner's main process. When `SKULD_TEST_REPORT=1`, the helper appends one JSON line per event (the flow's step names, each effect with its test file and case name, late outcomes, resets, covers) to a file of its own worker, `<channel dir>/<pid>-<threadId>.jsonl`. The reporter empties the directory when the run starts, and reads and deletes it when the run ends. This works with jest worker processes and with vitest forks and threads.

- The channel directory is `SKULD_TEST_CHANNEL_DIR` when set, else a folder of the OS temp dir named after a hash of the working directory. Two report runs in the same working directory at the same time need different `SKULD_TEST_CHANNEL_DIR` values.
- The running case is read from the runner's own `expect.getState()` (`testPath`, `currentTestName`); no runner module is imported. Effects made outside a case (in `beforeAll`) are not reported.

## Limits

1. **Unnamed steps** can only be reached by `{ index }`, their effects are attributed to `#<index>`, and no suite can be named after them.
2. **A step listed twice** is ambiguous by name: the helper throws and asks for `{ index }`.
3. **Jumps.** A `$$.jump` to a flow given in `flows` is followed; the result has `jumpedTo` and, when a step before the target jumped, `ended: true`. A jump to a flow that was not given throws an error that names the flow. The engine never comes back into a flow it left.
4. **Early end.** When a step before the target returns `$$.done`, the result has `ended: true` and `data` is that result.
5. **State.** `runStep` uses the state `t` has at that moment (empty at first, or the `state` option, or what the last engine run left). Only top-level writes (`state.key = value`) are recorded; a mutation inside a stored object (`state.list.push(x)`) is not.
6. **Private registry.** Steps cannot be read from a `Flows` instance, so the flow module is passed in.
7. **Returned documents.** A value a port call returns is not wrapped, so `const doc = await Account.findOne(); await doc.save()` records the `findOne` and not the `save`. Instances made with `new` on a port class are recorded.
8. **Wrapper or action.** Both kinds of calls are attributed to the action; a call the wrapper made itself also carries `wrapper`. The helper reads this from the call stack at the moment of the call: the nearest frame that is a wrapper function or a wrapped action decides. `wrapper` is set only when that frame is a wrapper that is running right then. It is absent, although a wrapper made the call, when: a wrapped action has no name (the whole step is then left without `wrapper`); the wrapper makes the call after an `await` inside a helper of its own, or from a timer or event callback (the built-in flows-hoa wrappers do not); a wrapper function has no name (`defineHoa` always gives one); the runtime has no `Error.captureStackTrace` (V8 has it). It is never set on a call the action made, also when the action calls a port from a `.then` callback or after an `await`. With `withFallback(primary, fallback)` the step is named after `primary`, the fallback's effects are attributed to it, and both count as the action.
9. **Fakes with their own state in a plain object** (`{ n: 0, inc() { this.n += 1; } }`) keep working, although the engine's deep freeze would stop them in production: methods run on the real object.
10. **Engine versions.** Runs on the engine use the v4 constructor ports. Step lookup and `runStep` only need the default-exported array.
11. **Concurrent cases** (`test.concurrent`) share the runner's "current test" state, so their effects can land on the wrong case in the report. Two cases with the same full name in one file share their reported effects.
12. **covers()** marks the one case that runs the wrapped function. It cannot mark a group of cases declared inside a callback, because that needs the runner's own API.

## Development

```sh
npm run build        # clean dist/, then tsc twice: dist/esm and dist/cjs
npm run typecheck    # src, tests and fixtures
npm run test:jest    # unit tests + the server fixture, on jest (ESM)
npm run test:vitest  # the same unit tests + the server and client fixtures, on vitest
npm run test:determinism   # the reporters end to end, on both runners, with the CommonJS fixture
npm run report:fixtures    # refresh the committed fixture reports
```

Layout: `src/` (the helper, the two reporters, the prune rule), `tests/` (unit tests, run on both runners), `scripts/build.mjs` (the build), `fixtures/server` (an `account/create` flow in the convention, jest in ESM mode and vitest), `fixtures/client` (a UI flow, vitest), `fixtures/cjs` (a CommonJS project: jest 30 with ts-jest, the package required by name).

### The two builds

`npm run build` runs `scripts/build.mjs`: it deletes `dist/`, compiles `src/` with plain `tsc` to `dist/esm` (`tsconfig.build.json`) and to `dist/cjs` (`tsconfig.cjs.json`), and writes `dist/esm/package.json` (`{"type":"module"}`) and `dist/cjs/package.json` (`{"type":"commonjs"}`), so Node and TypeScript read each folder in its own module format. Each folder has its own `.d.ts` files. In `dist/cjs` it makes each reporter module the class itself. It also checks that `package.json`, `VERSION` and `src/version.ts` hold the same version, and links `fixtures/cjs/node_modules/@skuldai/test` to the repository so that fixture resolves the package by name.

`package.json` points at them: `exports` has `import` and `require` for `.`, `./jest-reporter` and `./vitest-reporter`, each with `types` first, plus `./package.json`; `main` and `types` are the CommonJS build, `module` the ES module build. The sources use no `import.meta`, no top-level `await` and no file read at load time, so the same code compiles to both.

### Publishing

```sh
npm version <patch|minor|major> --no-git-tag-version   # then set the same version in VERSION and src/version.ts
npm pack --dry-run                                      # look at the file list
npm publish                                             # runs prepublishOnly: npm run build && npm test
```

The package is public (`publishConfig.access`), and only `dist`, `README.md`, `LICENSE`, `VERSION` and `package.json` are packed. `"license": "UNLICENSED"` stays until a license is chosen. The fixture reports hold the version in their `helper` field: run `npm run report:fixtures` after a version change.
