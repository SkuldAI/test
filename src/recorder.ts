/**
 * The recorder: effects, attribution to the running step, and the recording proxies.
 *
 * Proxies never use the real object as their target. A deep-frozen port has non-configurable,
 * non-writable properties, and a Proxy must return exactly those values from `get`, which
 * would make wrapping nested ports impossible. Each proxy therefore sits on an empty shadow
 * object and forwards every operation to the real one. Nothing is ever written to a port by
 * the helper.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

import { createAccessClassifier, responseAccess } from './access.js';
import type { Access, MutatingOverride } from './access.js';
import { emit, currentTest, nextId, reportEnabled } from './channel.js';
import type { ChannelRecord } from './channel.js';
import { snapshotArgs } from './snapshot.js';

export type EffectKind = 'port' | 'state' | 'response';

export interface Effect {
  /** attributed step name, or 'unknown' */
  action: string;
  kind: EffectKind;
  /** 'models.Note.save', 'models.Note.new', 'state.account', 'res.status' */
  target: string;
  access: Access;
  /** capped and redacted */
  args: unknown[];
  outcome: 'ok' | 'threw';
  /** wrappers around the step, outermost first, e.g. ['withIdempotency'] */
  hoa?: string[];
  /** the wrapper that made the call itself, e.g. 'withIdempotency'. Absent when the action made it */
  wrapper?: string;
}

export interface StepContext {
  action: string;
  hoa: readonly string[];
  /** stack frame names of the wrapped step (see `wrapperFrames`), when it has wrappers */
  frames?: ReadonlyMap<string, string | null>;
  /** index of the step in its flow, when known */
  index?: number;
  /** id of the flow the step belongs to */
  flow?: string;
}

export const UNKNOWN_ACTION = 'unknown';

/** One store for every instance: the running step follows the async call chain. */
const running = new AsyncLocalStorage<StepContext>();

/** Method names that are plumbing, not port calls: they pass through unrecorded. */
const PASS_THROUGH = new Set([
  'constructor', 'toString', 'toLocaleString', 'valueOf', 'toJSON', 'inspect',
  'hasOwnProperty', 'isPrototypeOf', 'propertyIsEnumerable', 'then', 'catch', 'finally',
]);

/**
 * The wrapper that is making the current call, read from the call stack. The nearest frame that
 * is a wrapper function or a wrapped action decides:
 *
 * - an action frame: the action made the call (also after an `await`, also through its helpers);
 * - a wrapper frame that is running right now: the wrapper made the call;
 * - a wrapper frame that is only waiting (an async frame): unknown. A `.then` callback of the
 *   action looks exactly like that, so no wrapper is named.
 *
 * `boundary` is the proxy trap; it and the frames above it are left out. Undefined when the
 * action made the call and whenever the stack does not say: in doubt, no wrapper is named.
 */
function callingWrapper(frames: ReadonlyMap<string, string | null>, boundary: Function): string | undefined {
  const ErrorCtor = Error as ErrorConstructor & { prepareStackTrace?: unknown; stackTraceLimit?: number };
  if (typeof ErrorCtor.captureStackTrace !== 'function') return undefined;

  interface Site { getFunctionName(): string | null; isAsync?: () => boolean }
  const previousPrepare = ErrorCtor.prepareStackTrace;
  const previousLimit = ErrorCtor.stackTraceLimit;
  let sites: unknown;
  try {
    ErrorCtor.stackTraceLimit = Infinity;
    ErrorCtor.prepareStackTrace = (_error: unknown, list: Site[]) =>
      list.map((site) => ({ name: site.getFunctionName(), waiting: typeof site.isAsync === 'function' ? site.isAsync() : true }));
    const holder: { stack?: unknown } = {};
    ErrorCtor.captureStackTrace(holder, boundary);
    sites = holder.stack; // read here: the stack is formatted on first access
  } catch {
    sites = undefined;
  } finally {
    ErrorCtor.prepareStackTrace = previousPrepare;
    ErrorCtor.stackTraceLimit = previousLimit;
  }
  if (!Array.isArray(sites)) return undefined;

  for (const site of sites as Array<{ name: unknown; waiting: boolean }>) {
    if (typeof site.name !== 'string') continue;
    const found = frames.get(site.name);
    if (found === undefined) continue;
    return found !== null && !site.waiting ? found : undefined;
  }
  return undefined;
}

function isObjectLike(v: unknown): v is object {
  return v !== null && (typeof v === 'object' || typeof v === 'function');
}

/** The same test the engine's deepFreeze uses: plain objects and arrays only. */
function isPlain(v: object): boolean {
  if (Array.isArray(v)) return true;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/** Values that are data, not ports: returned as they are. */
function isOpaque(v: object): boolean {
  return v instanceof Date || v instanceof RegExp || v instanceof Error || v instanceof Promise
    || v instanceof ArrayBuffer || ArrayBuffer.isView(v);
}

function isThenable(v: unknown): v is PromiseLike<unknown> {
  return isObjectLike(v) && typeof (v as { then?: unknown }).then === 'function';
}

interface WrapInfo {
  path: readonly string[];
  kind: 'port' | 'response';
  /** true for a plain object or array reached only through plain ones, when ports are frozen */
  frozen: boolean;
}

export interface RecorderOptions {
  mutating?: MutatingOverride;
  argCap?: number;
  /** emulate the engine's deep freeze of plain port objects (default true) */
  freezePorts?: boolean;
}

export class Recorder {
  private list: Effect[] = [];
  private readonly stepIndex = new WeakMap<Effect, { index?: number; flow?: string }>();
  private readonly cache = new WeakMap<object, Map<string, object>>();
  private readonly rawOf = new WeakMap<object, object>();
  private readonly classify: (path: readonly string[]) => Access;
  private readonly argCap: number | undefined;
  private readonly freezePorts: boolean;
  /** id of this recorder in the report channel */
  readonly inst = nextId();

  constructor(options: RecorderOptions = {}) {
    this.classify = createAccessClassifier(options.mutating);
    this.argCap = options.argCap;
    this.freezePorts = options.freezePorts !== false;
  }

  // ------------------------------------------------------------------ effects

  effects(): Effect[] {
    return [...this.list];
  }

  /** Effects of one step: by label, and by index when the label alone is ambiguous. */
  effectsOfStep(action: string, index?: number, flow?: string): Effect[] {
    return this.list.filter((e) => {
      if (e.action !== action) return false;
      if (index === undefined) return true;
      const at = this.stepIndex.get(e);
      return at !== undefined && at.index === index && (flow === undefined || at.flow === flow);
    });
  }

  reset(): void {
    this.list = [];
    if (reportEnabled()) {
      const { file, name } = currentTest();
      if (file && name) emit({ t: 'r', file, name, inst: this.inst });
    }
  }

  /** Runs `fn` as the given step: every effect made inside, also after an await, is attributed to it. */
  runAs<T>(ctx: StepContext, fn: () => T): T {
    return running.run(ctx, fn);
  }

  /** `boundary` is the proxy trap that saw the call: the stack is read from its caller down. */
  private record(kind: EffectKind, target: string, access: Access, args: readonly unknown[], boundary: Function): (outcome: 'threw') => void {
    const ctx = running.getStore();
    const effect: Effect = {
      action: ctx ? ctx.action : UNKNOWN_ACTION,
      kind,
      target,
      access,
      args: this.argCap === undefined ? snapshotArgs(args) : snapshotArgs(args, this.argCap),
      outcome: 'ok',
    };
    if (ctx && ctx.hoa.length > 0) effect.hoa = [...ctx.hoa];
    const wrapper = ctx && ctx.frames ? callingWrapper(ctx.frames, boundary) : undefined;
    if (wrapper !== undefined) effect.wrapper = wrapper;
    if (ctx) this.stepIndex.set(effect, { index: ctx.index, flow: ctx.flow });
    this.list.push(effect);

    let id: string | undefined;
    if (reportEnabled()) {
      const { file, name } = currentTest();
      if (file && name) {
        id = nextId();
        const record: Extract<ChannelRecord, { t: 'e' }> = { t: 'e', id, file, name, inst: this.inst, action: effect.action, kind, target, access, outcome: 'ok' };
        if (wrapper !== undefined) record.wrapper = wrapper;
        emit(record);
      }
    }

    return (outcome) => {
      effect.outcome = outcome;
      if (id !== undefined) emit({ t: 'o', id, outcome });
    };
  }

  // ------------------------------------------------------------------ state

  /** `state`: every assignment or delete of `state.<key>` is a write effect. The object itself is used as is. */
  wrapState<S extends object>(state: S): S {
    const recorder = this;
    const handler: ProxyHandler<S> = {
      set(target, key, value) {
        recorder.record('state', `state.${String(key)}`, 'write', [value], handler.set as Function);
        return Reflect.set(target, key, value);
      },
      defineProperty(target, key, descriptor) {
        recorder.record('state', `state.${String(key)}`, 'write', 'value' in descriptor ? [descriptor.value] : [], handler.defineProperty as Function);
        return Reflect.defineProperty(target, key, descriptor);
      },
      deleteProperty(target, key) {
        recorder.record('state', `state.${String(key)}`, 'write', [], handler.deleteProperty as Function);
        return Reflect.deleteProperty(target, key);
      },
    };
    return new Proxy(state, handler);
  }

  // ------------------------------------------------------------------ ports and res

  /** A new plain object with every port wrapped. The given ports object is only read. */
  wrapPorts(ports: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(ports)) {
      out[key] = this.wrap(ports[key], { path: [key], kind: 'port', frozen: this.freezePorts });
    }
    return Object.freeze(out);
  }

  /** `res`: method calls and property assignments are response effects. */
  wrapResponse<R>(res: R, name = 'res'): R {
    return this.wrap(res, { path: [name], kind: 'response', frozen: false }) as R;
  }

  /** The real object behind a recording proxy (or the value itself). */
  unwrap<T>(value: T): T {
    return isObjectLike(value) && this.rawOf.has(value) ? (this.rawOf.get(value) as T) : value;
  }

  private wrap(raw: unknown, info: WrapInfo): unknown {
    if (!isObjectLike(raw)) return raw;
    if (this.rawOf.has(raw)) return raw;
    if (typeof raw !== 'function' && isOpaque(raw)) return raw;

    const key = `${info.kind}:${info.frozen ? 'f' : 'o'}:${info.path.join('.')}`;
    let byPath = this.cache.get(raw);
    if (!byPath) {
      byPath = new Map();
      this.cache.set(raw, byPath);
    }
    const existing = byPath.get(key);
    if (existing) return existing;

    const frozen = info.frozen && typeof raw !== 'function' && isPlain(raw);
    const proxy = this.createProxy(raw, { ...info, frozen });
    byPath.set(key, proxy);
    this.rawOf.set(proxy, raw);
    return proxy;
  }

  private accessOf(info: WrapInfo, path: readonly string[]): Access {
    return info.kind === 'response' ? responseAccess(path[path.length - 1] ?? '') : this.classify(path);
  }

  private createProxy(raw: object, info: WrapInfo): object {
    const recorder = this;
    const isFn = typeof raw === 'function';
    const isArray = Array.isArray(raw);
    const constructible = isFn && Object.prototype.hasOwnProperty.call(raw, 'prototype');
    // The shadow carries no data. It only gives the proxy the right nature (callable, constructible, array).
    const shadow: object = isFn
      ? (constructible ? function shadow() { /* never called */ } : () => undefined)
      : (isArray ? [] : {});
    // children of a frozen plain object are frozen when plain; anything below a class instance or a function is not
    const childInfo = (key: string): WrapInfo => ({ path: [...info.path, key], kind: info.kind, frozen: info.frozen });

    const handler: ProxyHandler<object> = {
      get(_shadow, key) {
        if (typeof key === 'symbol') {
          const value = Reflect.get(raw, key, raw);
          return typeof value === 'function' ? value.bind(raw) : value;
        }
        if (isFn && key === 'prototype') return (raw as { prototype?: unknown }).prototype;
        if (isFn && (key === 'call' || key === 'apply' || key === 'bind')) {
          // fn.call(..) and friends go through the recording proxy too
          if (key === 'call') return (thisArg: unknown, ...args: unknown[]) => Reflect.apply(proxy as Function, thisArg, args);
          if (key === 'apply') return (thisArg: unknown, args: unknown[] = []) => Reflect.apply(proxy as Function, thisArg, args);
          return (thisArg: unknown, ...bound: unknown[]) => (...args: unknown[]) => Reflect.apply(proxy as Function, thisArg, [...bound, ...args]);
        }

        const value = Reflect.get(raw, key, raw);
        if (typeof value === 'function') {
          // An array is data, not a port: its methods are not recorded and run on the proxy,
          // so push() on a frozen port array fails as it does on the real frozen array.
          if (isArray) return value;
          if (PASS_THROUGH.has(key)) return key === 'constructor' ? value : value.bind(raw);
        }
        return recorder.wrap(value, childInfo(key));
      },

      set(_shadow, key, value) {
        if (info.frozen) return false; // like a frozen object: a TypeError in strict mode
        if (info.kind === 'response' && typeof key === 'string') {
          recorder.record('response', [...info.path, key].join('.'), 'write', [value], handler.set as Function);
        }
        return Reflect.set(raw, key, value, raw);
      },

      defineProperty(_shadow, key, descriptor) {
        if (info.frozen) return false;
        return Reflect.defineProperty(raw, key, descriptor);
      },

      deleteProperty(_shadow, key) {
        if (info.frozen) return false;
        return Reflect.deleteProperty(raw, key);
      },

      has(_shadow, key) {
        return Reflect.has(raw, key);
      },

      ownKeys(target) {
        const keys = Reflect.ownKeys(raw);
        // a Proxy must list the non-configurable keys of its target ('prototype' of a function, 'length' of an array)
        for (const k of Reflect.ownKeys(target)) {
          const d = Reflect.getOwnPropertyDescriptor(target, k);
          if (d && !d.configurable && !keys.includes(k)) keys.push(k);
        }
        return keys;
      },

      getOwnPropertyDescriptor(target, key) {
        const real = Reflect.getOwnPropertyDescriptor(raw, key);
        const own = Reflect.getOwnPropertyDescriptor(target, key);

        if (own && !own.configurable) {
          // must stay compatible with the shadow's own non-configurable property
          return { value: real && 'value' in real ? real.value : own.value, writable: true, enumerable: own.enumerable, configurable: false };
        }
        if (!real) return undefined;
        // reported as configurable: the shadow does not have the property
        return { ...real, configurable: true };
      },

      getPrototypeOf() {
        return Reflect.getPrototypeOf(raw);
      },

      apply(_shadow, thisArg, args) {
        const rawThis = recorder.unwrap(thisArg);
        const mark = recorder.record(info.kind, info.path.join('.'), recorder.accessOf(info, info.path), args, handler.apply as Function);
        let result: unknown;
        try {
          result = Reflect.apply(raw as Function, rawThis, args);
        } catch (error) {
          mark('threw');
          throw error;
        }
        if (isThenable(result)) {
          // observe a rejection without changing the promise the action gets
          Promise.resolve(result).then(undefined, () => mark('threw'));
          return result;
        }
        // a method that returns its own object (res.status(201).json(..), builders) keeps the chain recorded
        if (result === rawThis && rawThis !== thisArg && isObjectLike(thisArg)) return thisArg;
        return result;
      },

      construct(_shadow, args, newTarget) {
        const path = [...info.path, 'new'];
        const mark = recorder.record(info.kind, path.join('.'), recorder.accessOf(info, path), args, handler.construct as Function);
        let instance: object;
        try {
          instance = Reflect.construct(raw as Function, args, newTarget === proxy ? (raw as Function) : newTarget);
        } catch (error) {
          mark('threw');
          throw error;
        }
        // the instance's methods are recorded under the class: models.Note.save
        return recorder.wrap(instance, { path: info.path, kind: info.kind, frozen: false }) as object;
      },
    };

    const proxy: object = new Proxy(shadow, handler);
    return proxy;
  }
}
