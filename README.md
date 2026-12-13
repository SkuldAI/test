# @skuldai/test

The test helper of the Skuld tests convention for [@codeinkit/flows](https://github.com/CodeInKit/flows) projects.

- A **recording `unsafe`** built from your fake ports: every port call, every `unsafe.state` write and every `res` write is recorded and attributed to the step that made it.
- **Flow-local steps without exports**: a step is reached by its name through the flow's default-exported array, run alone or with the flow run up to it on your real engine.
- A **deterministic side-effects report** (`tests/skuld-effects/**`), written by a jest or vitest reporter, that Skuld reads and compares with the `@effect` and `@writes` tags.

No runtime dependency and no runner import: it uses `Proxy`, never `jest.fn` or `vi.fn`, and works the same on jest and vitest, server and client.

Status: 0.1.0, private (see `LICENSE`). Node 22 or later. ESM only.

## Install

```sh
npm i -D @skuldai/test
```

Optional peers: `@codeinkit/flows` 4.0.0-alpha.1 (you pass your own `Flows` class in, so no second copy of the engine is loaded), `@codeinkit/flows-hoa` 0.2.0-alpha.1 (used to read wrapper metadata when installed; a local reader of the same metadata is the fallback), `jest` or `vitest` (only for the reporters).

The package is ESM. On jest that means an ESM setup (`NODE_OPTIONS=--experimental-vm-modules`, ts-jest with `useESM`); see `fixtures/server/jest.config.cjs`. On vitest nothing special is needed.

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
  engineOptions: { clone: 'structured' },  // optional: extra options for new Flows(...)
  freezePorts: true,     // optional: treat plain port objects as frozen, like the engine (default true)
  argCap: 2048,          // optional: cap of one argument snapshot in bytes
});
```

| Member | What it does |
|---|---|
| `t.steps()` | `[{ index, name, wrappers, anonymous?, duplicate? }]`, read from `module.default`. `name` is `null` for an unnamed function; `wrappers` lists the HOAs, outermost first. |
| `t.unsafe` | The recording unsafe, `{ ...scope, ...ports, state }`, the shape the engine builds. Read it again after a run: a run on the engine starts a fresh `state`. |
| `t.runStep(step, data, { inner?, state? })` | Calls the step with `data` and `t.unsafe` and returns its result. With wrappers the whole wrapped step runs; `inner: true` calls the innermost action. `state` replaces `unsafe.state` first. |
| `t.runUntil(step, input, { state? })` | Runs the steps before `step` on your engine. Returns `{ data, state, ended?, jumpedTo? }`: `data` is what the step would receive. |
| `t.runThrough(step, input, { state? })` | The same, including the step. `data` is the data after it. |
| `t.runFlow(input, { state? })` | Runs the whole array on your engine and returns the flow's output. Rejects with the step's error. |
| `t.effects()` | The `Effect[]` recorded since the last reset. |
| `t.effectsOf(step)` | Only the effects attributed to that step (a name, or `{ index }`). |
| `t.stateWrites()` | `[{ key: 'state.account', action }]`. |
| `t.reset()` | Drops the recorded effects (also from the report of the running case). Keeps the state. |
| `t.expectEffects(list, { reads? })` | Throws when the recorded effects differ from `list`. See below. |
| `covers(tagLine, fn)` | Returns `fn` wrapped; the case that runs it is marked as proving `tagLine` (a string or a list). `it('name', covers('@writes state.account', async () => { ... }))`. |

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
}
```

### What is recorded

- **Ports**, deep: every method call below a port, with the dotted path as the target. The fake's result is returned as it is.
- **Model classes**: `new unsafe.models.Note(fields)` is recorded as `models.Note.new` (a read) and the instance's methods under the class, `models.Note.save`. Static methods too. `instanceof` keeps working.
- **State**: assigning or deleting `unsafe.state.<key>` is a `state` write on `state.<key>`.
- **Response**: calls on `scope.res` (`status`, `json`, `send`, `setHeader`, ...) and assignments (`res.statusCode = 201`) are `response` effects. Methods starting with `get`, `has` or `is` are reads, the rest writes.
- **Attribution**: the running step, also after an `await` (it follows the async call chain). Calls a wrapper makes itself (`idempotency.claim`, the retry's `clock.sleep`, the attempt reports' `clock.now`) are attributed to the wrapped action, and every effect of a wrapped step carries `hoa`. An effect made outside any step is `unknown`.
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

Each entry stands for one recorded effect (`count: n` for n) and may also give `action`, `kind` and `outcome`. Order does not matter. It throws when an entry has no recorded effect (missing) or a recorded **write** is not in the list (extra). Reads are not side effects: an unlisted read is ignored, a listed read must exist. Pass `{ reads: true }` to compare reads too. `t.expectEffects([])` means "this wrote nothing".

### Runs on the engine

`runUntil`, `runThrough` and `runFlow` create a fresh instance of your `Flows` class for every run, the v4 way: the recording ports go to the constructor (`new Flows({ ports, freezePorts: false, ...engineOptions })`, the proxies keep plain ports read-only themselves) and the scope and state go to `execute(flowId, input, { ...scope, state })`. The flow is registered under its own id with a copy of the array whose steps are wrapped for attribution; the copies keep the function names and the HOA metadata. Data is cloned between steps by the engine, and every run starts with a fresh state (the `state` option), which is `t.unsafe.state` afterwards, so `runStep` after `runUntil` sees the state the earlier steps built.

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
- **Deterministic**: no timestamps, durations, run ids, paths or argument values. Fixed key order. Action suites in the order of the flow's steps, then the flow suites; cases by name; effects by action, target, access. Source hashes are sha256 of the file contents with line endings normalised to `\n`; a source file that cannot be found is `"missing"`. The same code and tests give byte-identical files, on jest and on vitest. A file whose content did not change is not rewritten.
- Only the test files that ran are written. A report of a deleted flow is not removed.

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
8. **Wrapper or action.** The helper cannot tell a call the wrapper made from a call the wrapped action made; both are attributed to the action and carry `hoa`. With `withFallback(primary, fallback)` the step is named after `primary` and the fallback's effects are attributed to it.
9. **Fakes with their own state in a plain object** (`{ n: 0, inc() { this.n += 1; } }`) keep working, although the engine's deep freeze would stop them in production: methods run on the real object.
10. **Engine versions.** Runs on the engine use the v4 constructor ports. Step lookup and `runStep` only need the default-exported array.
11. **Concurrent cases** (`test.concurrent`) share the runner's "current test" state, so their effects can land on the wrong case in the report. Two cases with the same full name in one file share their reported effects.
12. **covers()** marks the one case that runs the wrapped function. It cannot mark a group of cases declared inside a callback, because that needs the runner's own API.

## Development

```sh
npm run build        # tsc to dist/
npm run typecheck    # src, tests and fixtures
npm run test:jest    # unit tests + the server fixture, on jest (ESM)
npm run test:vitest  # the same unit tests + both fixtures, on vitest
npm run test:determinism   # the reporter end to end, on both runners
npm run report:fixtures    # refresh the committed fixture reports
```

Layout: `src/` (the helper and the two reporters), `tests/` (unit tests, run on both runners), `fixtures/server` (an `account/create` flow in the convention, jest and vitest), `fixtures/client` (a UI flow, vitest).

The sources avoid `import.meta` and top-level `await`, so a project can keep a vendored copy under `tests/support/skuldai-test/` (with the `VERSION` file) and compile it with its own setup until the package is published.
