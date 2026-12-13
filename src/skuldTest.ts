/**
 * skuldTest: a recording `unsafe` for one flow, step lookup through the flow's default-exported
 * array, and runs on the project's own engine.
 */
import { emit, currentTest, reportEnabled } from './channel.js';
import type { MutatingOverride } from './access.js';
import { resolveHoaApi, wrapperFrames, wrappersOf } from './hoa.js';
import type { AnyAction, HoaApi } from './hoa.js';
import { Recorder } from './recorder.js';
import type { Effect, StepContext } from './recorder.js';

/** What the helper needs from the project's engine instance (`@codeinkit/flows` v4). */
export interface FlowsLike {
  register(name: string, flow: ReadonlyArray<AnyAction>): void;
  execute(name: string, input: any, scope?: any, options?: any): Promise<any>;
}

/** The project's `Flows` class: `new Flows({ ports, freezePorts, clone })`. */
export type FlowsClass = new (options?: any) => FlowsLike;

/** A flow module: its default export is the array of steps. `import * as m from '.../flow'`. */
export interface FlowModuleLike {
  default?: unknown;
  [key: string]: unknown;
}

export interface SkuldTestOptions {
  /** the project's engine class, so the helper never loads a second copy of it */
  Flows: FlowsClass;
  /** the project's fake ports. Only read, never written, so deep-frozen ports work */
  ports: Record<string, unknown>;
  /** the flow under test: its id (path under src/flows, no extension) and its imported module */
  flow: { id: string; module: FlowModuleLike };
  /** the caller's scope, as the trigger adds it: `{ req, res }`. `res` writes are recorded */
  scope?: Record<string, unknown>;
  /** the starting `unsafe.state` (a copy is used). Default: empty */
  state?: Record<string, unknown>;
  /** other flows a step may jump to with `$$.jump`: `{ 'account/welcome': welcomeModule }` */
  flows?: Record<string, FlowModuleLike>;
  /** override of the write-verb list per port path: `{ 'models.*': ['save', 'create'] }` */
  mutating?: MutatingOverride;
  /** extra options for `new Flows(...)`, e.g. `{ clone: 'structured' }`. `ports` and `freezePorts` are set by the helper */
  engineOptions?: Record<string, unknown>;
  /** treat plain port objects as frozen, as the engine does unless `freezePorts: false` (default true) */
  freezePorts?: boolean;
  /** cap of one argument snapshot in bytes (default 2048) */
  argCap?: number;
  /** `getHoaMeta` and `innermostAction` to use instead of the installed `@codeinkit/flows-hoa` */
  hoa?: Partial<HoaApi>;
}

export interface StepInfo {
  index: number;
  /** the innermost action's function name, or null for an unnamed function */
  name: string | null;
  /** HOA wrappers around the step, outermost first */
  wrappers: string[];
  /** true when the step has no name: reach it with `{ index }` */
  anonymous?: true;
  /** true when another step of the flow has the same name: reach it with `{ index }` */
  duplicate?: true;
}

export type StepRef = string | { index: number };

export interface RunStepOptions {
  /** call the innermost action, without its HOA wrappers */
  inner?: boolean;
  /** replace `unsafe.state` before the call (a copy is used) */
  state?: Record<string, unknown>;
}

export interface RunOptions {
  /** the starting `unsafe.state` of this execution (a copy is used). Default: the `state` option of skuldTest */
  state?: Record<string, unknown>;
}

export interface RunResult<D = any> {
  /** runUntil: the data the step would receive. runThrough: the data after the step */
  data: D;
  /** `unsafe.state` after the run (the plain object, not the recording proxy) */
  state: Record<string, unknown>;
  /** true when the flow ended before the step was reached (`$$.done`, or a jump to another flow) */
  ended?: true;
  /** the flow a step jumped to, when it was given in `flows` */
  jumpedTo?: string;
}

export interface ExpectedEffect {
  target: string;
  access?: 'read' | 'write';
  action?: string;
  kind?: 'port' | 'state' | 'response';
  outcome?: 'ok' | 'threw';
  /** the wrapper that made the call, e.g. 'withIdempotency'; `null` for "the action itself" */
  wrapper?: string | null;
  /** how many recorded effects this entry stands for (default 1) */
  count?: number;
}

export interface ExpectEffectsOptions {
  /** also compare reads. Default false: reads are not side effects, only listed reads are checked */
  reads?: boolean;
}

export interface StateWrite {
  /** 'state.account' */
  key: string;
  action: string;
}

export interface SkuldTest {
  steps(): StepInfo[];
  /** the recording unsafe: `{ ...scope, ...ports, state }`. Read it again after a run: a run replaces `state` */
  readonly unsafe: Record<string, any>;
  runStep<R = any>(step: StepRef, data?: unknown, options?: RunStepOptions): Promise<R>;
  runUntil<D = any>(step: StepRef, input?: unknown, options?: RunOptions): Promise<RunResult<D>>;
  runThrough<D = any>(step: StepRef, input?: unknown, options?: RunOptions): Promise<RunResult<D>>;
  runFlow<D = any>(input?: unknown, options?: RunOptions): Promise<D>;
  effects(): Effect[];
  effectsOf(step: StepRef): Effect[];
  stateWrites(): StateWrite[];
  reset(): void;
  expectEffects(list: ReadonlyArray<ExpectedEffect>, options?: ExpectEffectsOptions): void;
}

export class SkuldTestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SkuldTestError';
  }
}

interface ResolvedStep extends StepInfo {
  fn: AnyAction;
  /** the name effects are attributed to: the step name, or '#<index>' for an unnamed step */
  label: string;
  /** stack frame names of the wrapped step, used to tell the wrapper's own calls from the action's */
  frames?: ReadonlyMap<string, string | null>;
}

const jsonClone = (v: unknown): unknown => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

function readSteps(flowId: string, mod: FlowModuleLike, api: HoaApi): ResolvedStep[] {
  const list = mod && (mod as FlowModuleLike).default;
  if (!Array.isArray(list)) {
    throw new SkuldTestError(`flow "${flowId}": the module has no default-exported array of steps. Pass the imported module (import * as flow from '<flow file>').`);
  }

  const counts = new Map<string, number>();
  const steps = list.map((fn, index): ResolvedStep => {
    if (typeof fn !== 'function') {
      throw new SkuldTestError(`flow "${flowId}": step ${index} is not a function.`);
    }
    const inner = api.innermostAction(fn as AnyAction);
    const name = typeof inner === 'function' && inner.name ? inner.name : null;
    if (name !== null) counts.set(name, (counts.get(name) ?? 0) + 1);
    return { index, name, wrappers: wrappersOf(fn as AnyAction, api), fn: fn as AnyAction, label: name ?? `#${index}`, frames: wrapperFrames(fn as AnyAction, api) };
  });

  for (const step of steps) {
    if (step.name === null) step.anonymous = true;
    else if ((counts.get(step.name) ?? 0) > 1) step.duplicate = true;
  }
  return steps;
}

/** A copy of `source`'s name, HOA metadata and other own properties on `target`, so wrappers and name lookups keep working. */
function copyFunctionIdentity(target: Function, source: Function): void {
  Object.defineProperty(target, 'name', { value: source.name, configurable: true });
  for (const key of Reflect.ownKeys(source)) {
    if (key === 'name' || key === 'length' || key === 'prototype' || key === 'arguments' || key === 'caller') continue;
    const descriptor = Reflect.getOwnPropertyDescriptor(source, key);
    if (descriptor) {
      try {
        Object.defineProperty(target, key, descriptor);
      } catch {
        // a property that cannot be copied is not needed to run the step
      }
    }
  }
}

export function skuldTest(options: SkuldTestOptions): SkuldTest {
  if (!options || typeof options !== 'object') throw new SkuldTestError('skuldTest: options are required.');
  const { Flows, flow } = options;
  if (typeof Flows !== 'function') throw new SkuldTestError('skuldTest: pass the project\'s engine class as `Flows` (import { Flows } from \'@codeinkit/flows\').');
  if (!flow || typeof flow.id !== 'string' || flow.id === '') throw new SkuldTestError('skuldTest: `flow: { id, module }` is required.');
  if (!options.ports || typeof options.ports !== 'object') throw new SkuldTestError('skuldTest: `ports` is required (the project\'s fake ports).');

  const { api } = resolveHoaApi(options.hoa);
  const steps = readSteps(flow.id, flow.module, api);
  const otherFlows = new Map<string, ResolvedStep[]>();
  for (const [id, mod] of Object.entries(options.flows ?? {})) {
    if (id !== flow.id) otherFlows.set(id, readSteps(id, mod, api));
  }

  const recorder = new Recorder({ mutating: options.mutating, argCap: options.argCap, freezePorts: options.freezePorts });
  const ports = recorder.wrapPorts(options.ports);

  // the caller's scope, as the trigger adds it; only `res` is recorded
  const scope: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(options.scope ?? {})) {
    if (key === 'state') continue;
    if (Object.prototype.hasOwnProperty.call(ports, key)) {
      // the same error the engine gives from execute()
      throw new SkuldTestError(`unsafe key "${key}" collides with a port`);
    }
    scope[key] = key === 'res' ? recorder.wrapResponse(value) : value;
  }

  const initialState = (): Record<string, unknown> => ({ ...(options.state ?? (options.scope?.state as Record<string, unknown> | undefined) ?? {}) });

  let rawState: Record<string, unknown> = initialState();
  let unsafe: Record<string, any> = {};

  const setState = (next: Record<string, unknown>): void => {
    rawState = next;
    // the same shape the engine builds in execute(): { ...scope, ...ports, state }
    unsafe = { ...scope, ...ports, state: recorder.wrapState(rawState) };
  };
  setState(rawState);

  if (reportEnabled()) {
    const { file } = currentTest();
    if (file) emit({ t: 'f', file, flow: flow.id, steps: steps.map((s) => s.name) });
  }

  const describeSteps = (): string => steps.map((s) => `${s.index}: ${s.name ?? '(unnamed)'}`).join(', ');

  const resolve = (ref: StepRef): ResolvedStep => {
    if (typeof ref === 'string') {
      const matches = steps.filter((s) => s.name === ref);
      if (matches.length === 1) return matches[0] as ResolvedStep;
      if (matches.length > 1) {
        throw new SkuldTestError(`flow "${flow.id}": the step name "${ref}" is listed ${matches.length} times (indexes ${matches.map((s) => s.index).join(', ')}). Reach it with { index } instead.`);
      }
      const unnamed = steps.filter((s) => s.anonymous).map((s) => s.index);
      throw new SkuldTestError(
        `flow "${flow.id}": no step named "${ref}". Steps: ${describeSteps()}.`
        + (unnamed.length > 0 ? ` Unnamed steps (indexes ${unnamed.join(', ')}) can only be reached with { index }.` : ''),
      );
    }
    if (ref && typeof ref === 'object' && Number.isInteger(ref.index)) {
      const step = steps[ref.index];
      if (step) return step;
      throw new SkuldTestError(`flow "${flow.id}": no step at index ${ref.index}. The flow has ${steps.length} steps.`);
    }
    throw new SkuldTestError('a step is given by its name or by { index }.');
  };

  interface RunTrack {
    /** index of the step of the flow under test that set `$$.done` */
    doneAt?: number;
    /** index of the step of the flow under test that jumped away, and where to */
    jumpAt?: number;
    jumpedTo?: string;
  }

  /** The step, wrapped so the recorder knows it is running and the run sees `$$.done` and `$$.jump`. */
  const instrument = (step: ResolvedStep, flowId: string, known: ReadonlySet<string>, track: RunTrack): AnyAction => {
    const ctx: StepContext = { action: step.label, hoa: step.wrappers, frames: step.frames, index: step.index, flow: flowId };

    const inspect = (result: any): any => {
      const control = result && typeof result === 'object' ? result.$$ : undefined;
      if (control && typeof control === 'object') {
        const own = flowId === flow.id && track.jumpAt === undefined;
        if (control.done && own && track.doneAt === undefined) track.doneAt = step.index;
        if (typeof control.jump === 'string' && control.jump !== '') {
          if (!known.has(control.jump)) {
            throw new SkuldTestError(
              `flow "${flowId}": step "${step.label}" jumps to the flow "${control.jump}", which was not given to skuldTest. `
              + `The run stops here. Pass flows: { '${control.jump}': <its module> } to follow the jump.`,
            );
          }
          if (own) {
            track.jumpAt = step.index;
            track.jumpedTo = control.jump;
          }
        }
      }
      return result;
    };

    const wrapped: AnyAction = function skuldRecordedStep(data: any, stepUnsafe: any, engineCtx?: any) {
      const out = recorder.runAs(ctx, () => step.fn(data, stepUnsafe, engineCtx));
      if (out && typeof out === 'object' && typeof out.then === 'function') {
        return Promise.resolve(out).then(inspect);
      }
      return inspect(out);
    };
    copyFunctionIdentity(wrapped, step.fn);
    return wrapped;
  };

  /** One execution on the project's engine: a fresh instance, the recording ports, a fresh state. */
  const runOnEngine = async (count: number, input: unknown, runOptions?: RunOptions): Promise<{ data: any; track: RunTrack }> => {
    const track: RunTrack = {};
    const known = new Set<string>([flow.id, ...otherFlows.keys()]);

    setState({ ...(runOptions?.state ?? initialState()) });

    // v4: ports go to the constructor, the caller's scope and state to execute(). The ports are
    // already recording proxies, so the engine must not freeze them (the proxies refuse writes
    // to plain port objects themselves).
    const engine = new Flows({ ...(options.engineOptions ?? {}), ports, freezePorts: false });
    engine.register(flow.id, steps.slice(0, count).map((s) => instrument(s, flow.id, known, track)));
    for (const [id, list] of otherFlows) {
      engine.register(id, list.map((s) => instrument(s, id, known, track)));
    }

    const data = await engine.execute(flow.id, input === undefined ? {} : input, { ...scope, state: unsafe.state });
    return { data, track };
  };

  /** `before`: the index the run had to reach. Ended = `$$.done` or a jump by a step before it. */
  const prefixResult = (data: any, track: RunTrack, before: number): RunResult => {
    const result: RunResult = { data, state: rawState };
    const endedEarly = (track.doneAt !== undefined && track.doneAt < before) || (track.jumpAt !== undefined && track.jumpAt < before);
    if (endedEarly) result.ended = true;
    if (track.jumpedTo !== undefined) result.jumpedTo = track.jumpedTo;
    return result;
  };

  const matches = (effect: Effect, expected: ExpectedEffect): boolean =>
    effect.target === expected.target
    && (expected.access === undefined || effect.access === expected.access)
    && (expected.action === undefined || effect.action === expected.action)
    && (expected.kind === undefined || effect.kind === expected.kind)
    && (expected.outcome === undefined || effect.outcome === expected.outcome)
    && (expected.wrapper === undefined || (effect.wrapper ?? null) === expected.wrapper);

  const show = (e: { target: string; access?: string; action?: string; wrapper?: string | null }): string =>
    `${e.access ?? 'any'} ${e.target}${e.action ? ` (by ${e.action})` : ''}${e.wrapper ? ` (through ${e.wrapper})` : ''}`;

  return {
    steps() {
      return steps.map((s) => {
        const info: StepInfo = { index: s.index, name: s.name, wrappers: [...s.wrappers] };
        if (s.anonymous) info.anonymous = true;
        if (s.duplicate) info.duplicate = true;
        return info;
      });
    },

    get unsafe() {
      return unsafe;
    },

    async runStep(ref, data, runOptions = {}) {
      const step = resolve(ref);
      const fn = runOptions.inner ? api.innermostAction(step.fn) : step.fn;
      if (runOptions.state) setState({ ...runOptions.state });

      // the context the engine gives a step, as far as a single call can have one
      const ctx = {
        flowName: flow.id,
        i: step.index,
        actionFn: step.fn,
        clone: jsonClone,
        signal: undefined,
        runId: 'skuld-test',
        reportAttempt: () => undefined,
      };
      const stepCtx: StepContext = { action: step.label, hoa: runOptions.inner ? [] : step.wrappers, frames: runOptions.inner ? undefined : step.frames, index: step.index, flow: flow.id };
      const current = unsafe;
      return await recorder.runAs(stepCtx, () => fn(data === undefined ? {} : data, current, ctx));
    },

    async runUntil(ref, input, runOptions) {
      const step = resolve(ref);
      const { data, track } = await runOnEngine(step.index, input, runOptions);
      return prefixResult(data, track, step.index);
    },

    async runThrough(ref, input, runOptions) {
      const step = resolve(ref);
      const { data, track } = await runOnEngine(step.index + 1, input, runOptions);
      // `$$.done` or a jump by the step itself is its result, not an early end
      return prefixResult(data, track, step.index);
    },

    async runFlow(input, runOptions) {
      const { data } = await runOnEngine(steps.length, input, runOptions);
      return data;
    },

    effects() {
      return recorder.effects();
    },

    effectsOf(ref) {
      if (typeof ref === 'string') {
        // a name that is not a step of this flow (a step of a jumped-to flow, 'unknown') is matched as a label
        return recorder.effectsOfStep(ref);
      }
      const step = resolve(ref);
      return recorder.effectsOfStep(step.label, step.index, flow.id);
    },

    stateWrites() {
      return recorder.effects()
        .filter((e) => e.kind === 'state')
        .map((e) => ({ key: e.target, action: e.action }));
    },

    reset() {
      recorder.reset();
    },

    expectEffects(list, expectOptions = {}) {
      const expectedAll = list.flatMap((e) => Array.from({ length: e.count ?? 1 }, () => e));
      const pool = recorder.effects();
      const used = new Set<Effect>();
      const missing: ExpectedEffect[] = [];

      for (const expected of expectedAll) {
        const found = pool.find((e) => !used.has(e) && matches(e, expected));
        if (found) used.add(found);
        else missing.push(expected);
      }

      // reads are not side effects: an unlisted read is only "extra" when reads are compared
      const extra = pool.filter((e) => !used.has(e) && (expectOptions.reads === true || e.access === 'write'));

      if (missing.length === 0 && extra.length === 0) return;

      const lines = ['expectEffects: the recorded effects differ from the expected list.'];
      if (missing.length > 0) lines.push(`Missing (expected, not recorded): ${missing.map(show).join('; ')}`);
      if (extra.length > 0) lines.push(`Extra (recorded, not expected): ${extra.map(show).join('; ')}`);
      const recorded = pool.filter((e) => expectOptions.reads === true || e.access === 'write');
      lines.push(`Recorded ${expectOptions.reads === true ? 'effects' : 'writes'}: ${recorded.length > 0 ? recorded.map(show).join('; ') : 'none'}`);
      throw new SkuldTestError(lines.join('\n'));
    },
  };
}
