/** Step names, wrappers, and reaching steps by name or by index (spec 3.2, 3.3). */
import { Flows } from '@codeinkit/flows';
import { defineHoa, getHoaMeta, innermostAction, withFallback, withIdempotency, withRetry, withTimeout } from '@codeinkit/flows-hoa';
import type { Action } from '@codeinkit/flows';

import { localHoaApi, resolveHoaApi, skuldTest, SkuldTestError } from '../src/index';

function loadUser(data: object) { return { ...data, user: 'ada' }; }
function saveUser(data: object) { return { ...data, saved: true }; }
function backup(data: object) { return { ...data, backup: true }; }
function withAudit(action: Action): Action {
  const audited: Action = (data, unsafe, ctx) => action(data, unsafe, ctx);
  return defineHoa(audited, { wrapper: 'withAudit', inner: [action] });
}

const wrappedFlow = {
  default: [
    loadUser,
    withRetry(saveUser, { maxAttempts: 2, idempotent: true }),
    withTimeout(function sendMail(data: object) { return data; }, { ms: 50 }),
    withFallback(function primary(data: object) { return data; }, backup),
    withIdempotency(function charge(data: object) { return data; }),
    withAudit(withRetry(withTimeout(function deep(data: object) { return data; }, { ms: 50 }), { maxAttempts: 2, idempotent: true })),
  ],
};

const make = (module: { default: unknown }, extra: Record<string, unknown> = {}) =>
  skuldTest({ Flows, ports: {}, flow: { id: 'user/save', module }, ...extra });

describe('steps()', () => {
  it('lists every step with the innermost action name and its wrappers, outermost first', () => {
    expect(make(wrappedFlow).steps()).toEqual([
      { index: 0, name: 'loadUser', wrappers: [] },
      { index: 1, name: 'saveUser', wrappers: ['withRetry'] },
      { index: 2, name: 'sendMail', wrappers: ['withTimeout'] },
      { index: 3, name: 'primary', wrappers: ['withFallback'] },
      { index: 4, name: 'charge', wrappers: ['withIdempotency'] },
      { index: 5, name: 'deep', wrappers: ['withAudit', 'withRetry', 'withTimeout'] },
    ]);
  });

  it('marks unnamed and duplicated steps', () => {
    const t = make({ default: [loadUser, (data: object) => data, saveUser, loadUser, withRetry((data: object) => data, { maxAttempts: 1, idempotent: true })] });
    expect(t.steps()).toEqual([
      { index: 0, name: 'loadUser', wrappers: [], duplicate: true },
      { index: 1, name: null, wrappers: [], anonymous: true },
      { index: 2, name: 'saveUser', wrappers: [] },
      { index: 3, name: 'loadUser', wrappers: [], duplicate: true },
      { index: 4, name: null, wrappers: ['withRetry'], anonymous: true },
    ]);
  });

  it('gives the same answers with the real flows-hoa package and with the local fallback', () => {
    const real = make(wrappedFlow, { hoa: { getHoaMeta, innermostAction } }).steps();
    const local = make(wrappedFlow, { hoa: localHoaApi }).steps();
    expect(local).toEqual(real);
    for (const step of wrappedFlow.default) {
      expect(localHoaApi.innermostAction(step)).toBe(innermostAction(step));
      expect(localHoaApi.getHoaMeta(step)).toBe(getHoaMeta(step));
    }
  });

  it('prefers the installed flows-hoa package over the local reader', () => {
    expect(resolveHoaApi().source).toBe('package');
    expect(resolveHoaApi({ getHoaMeta, innermostAction }).source).toBe('option');
  });
});

describe('reaching a step', () => {
  it('reaches a flow-local step by name, wrapped or not', async () => {
    const t = make(wrappedFlow);
    expect(await t.runStep('loadUser', { a: 1 })).toEqual({ a: 1, user: 'ada' });
    expect(await t.runStep('saveUser', { a: 1 })).toEqual({ a: 1, saved: true });
    expect(await t.runStep('deep', { a: 1 })).toEqual({ a: 1 });
  });

  it('always reaches a step by { index }', async () => {
    const t = make({ default: [loadUser, (data: object) => ({ ...data, anonymous: true }), loadUser] });
    expect(await t.runStep({ index: 1 }, {})).toEqual({ anonymous: true });
    expect(await t.runStep({ index: 2 }, {})).toEqual({ user: 'ada' });
  });

  it('throws a clear error for a duplicated name and asks for { index }', async () => {
    const t = make({ default: [loadUser, saveUser, loadUser] });
    await expect(t.runStep('loadUser', {})).rejects.toThrow(SkuldTestError);
    await expect(t.runStep('loadUser', {})).rejects.toThrow('the step name "loadUser" is listed 2 times (indexes 0, 2). Reach it with { index } instead.');
    await expect(t.runUntil('loadUser', {})).rejects.toThrow('{ index }');
    expect(() => t.effectsOf('loadUser')).not.toThrow();
  });

  it('throws a clear error for an unknown name and points at unnamed steps', async () => {
    const t = make({ default: [loadUser, (data: object) => data] });
    await expect(t.runStep('nope', {})).rejects.toThrow('no step named "nope". Steps: 0: loadUser, 1: (unnamed). Unnamed steps (indexes 1) can only be reached with { index }.');
    await expect(t.runStep({ index: 9 }, {})).rejects.toThrow('no step at index 9. The flow has 2 steps.');
  });

  it('refuses a module without a default-exported array of functions', () => {
    expect(() => make({ default: undefined })).toThrow('no default-exported array of steps');
    expect(() => make({ default: [loadUser, 'x'] })).toThrow('step 1 is not a function');
  });

  it('does not need the flow-local step to be exported, and does not change the module', () => {
    const before = [...wrappedFlow.default];
    const t = make(wrappedFlow);
    t.steps();
    expect(wrappedFlow.default).toEqual(before);
    wrappedFlow.default.forEach((fn, i) => expect(fn).toBe(before[i]));
  });
});
