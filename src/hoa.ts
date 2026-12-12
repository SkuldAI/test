/**
 * Higher-order action metadata (`@codeinkit/flows-hoa`).
 *
 * The real package is preferred: it is loaded from the project (the current working directory)
 * when it is installed. When it is absent, a local reader of the same metadata is used. Both
 * read the property `Symbol.for('codeinkit.flows.hoa')` that `defineHoa` puts on a wrapper, so
 * they give the same answers.
 */
export type AnyAction = (data: any, unsafe: any, ctx?: any) => any;

export interface HoaMetaLike {
  wrapper: string;
  inner: AnyAction[];
  roles?: string[];
  options?: unknown;
}

export interface HoaApi {
  getHoaMeta(fn: unknown): HoaMetaLike | undefined;
  innermostAction(fn: AnyAction): AnyAction;
}

export const HOA_SYMBOL: symbol = Symbol.for('codeinkit.flows.hoa');

function localGetHoaMeta(fn: unknown): HoaMetaLike | undefined {
  if (typeof fn !== 'function') return undefined;
  const meta = (fn as unknown as Record<symbol, unknown>)[HOA_SYMBOL] as HoaMetaLike | undefined;
  if (!meta || typeof meta.wrapper !== 'string' || !Array.isArray(meta.inner)) return undefined;
  return meta;
}

function localInnermostAction(fn: AnyAction): AnyAction {
  let current = fn;
  for (let guard = 0; guard < 100; guard += 1) {
    const meta = localGetHoaMeta(current);
    const next = meta?.inner[0];
    if (!meta || typeof next !== 'function') return current;
    current = next;
  }
  return current;
}

/** The fallback used when `@codeinkit/flows-hoa` is not installed. */
export const localHoaApi: HoaApi = Object.freeze({
  getHoaMeta: localGetHoaMeta,
  innermostAction: localInnermostAction,
});

let cached: { api: HoaApi; source: 'package' | 'local' } | undefined;

function loadPackage(): HoaApi | undefined {
  try {
    const proc = (globalThis as { process?: { cwd?: () => string; getBuiltinModule?: (id: string) => any } }).process;
    if (!proc || typeof proc.getBuiltinModule !== 'function' || typeof proc.cwd !== 'function') return undefined;

    const nodeModule = proc.getBuiltinModule('node:module');
    const nodePath = proc.getBuiltinModule('node:path');
    if (!nodeModule || !nodePath) return undefined;

    const requireFromProject = nodeModule.createRequire(nodePath.join(proc.cwd(), 'skuld-test-resolve.js'));
    const pkg = requireFromProject('@codeinkit/flows-hoa');
    if (pkg && typeof pkg.getHoaMeta === 'function' && typeof pkg.innermostAction === 'function') {
      return { getHoaMeta: pkg.getHoaMeta, innermostAction: pkg.innermostAction };
    }
  } catch {
    // not installed, or not loadable here: the local reader is used
  }
  return undefined;
}

/** The metadata readers in use, and where they came from. `custom` wins when given. */
export function resolveHoaApi(custom?: Partial<HoaApi>): { api: HoaApi; source: 'option' | 'package' | 'local' } {
  if (custom && typeof custom.getHoaMeta === 'function' && typeof custom.innermostAction === 'function') {
    return { api: { getHoaMeta: custom.getHoaMeta, innermostAction: custom.innermostAction }, source: 'option' };
  }
  if (!cached) {
    const pkg = loadPackage();
    cached = pkg ? { api: pkg, source: 'package' } : { api: localHoaApi, source: 'local' };
  }
  return cached;
}

/** Wrapper names around a step, outermost first: `withRetry(withTimeout(fn))` => ['withRetry', 'withTimeout']. */
export function wrappersOf(step: AnyAction, api: HoaApi): string[] {
  const names: string[] = [];
  let current: unknown = step;
  for (let guard = 0; guard < 100; guard += 1) {
    const meta = api.getHoaMeta(current);
    if (!meta) break;
    names.push(meta.wrapper);
    const next = meta.inner[0];
    if (typeof next !== 'function') break;
    current = next;
  }
  return names;
}
