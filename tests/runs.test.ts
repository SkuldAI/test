/** runStep, runUntil, runThrough, runFlow on the real engine; attribution; HOA wrappers (spec 3.3, risks). */
import { Flows } from '@codeinkit/flows';
import { ActionTimeoutError, createMemoryIdempotencyStore, getHoaMeta, innermostAction, withFallback, withIdempotency, withRetry, withTimeout } from '@codeinkit/flows-hoa';
import type { Action } from '@codeinkit/flows';

import { skuldTest, SkuldTestError } from '../src/index';
import type { SkuldTestOptions } from '../src/index';

interface TestPorts {
  db: { find(id: string): Promise<{ id: string }>; save(doc: object): Promise<void>; saved: () => object[] };
  mailer: { send(to: string): Promise<void> };
  log: { info(message: string): void };
  clock: { now(): number; sleep(ms: number): Promise<void> };
  idempotency: ReturnType<typeof createMemoryIdempotencyStore>;
}
type U = TestPorts & { state: Record<string, any> };

function ports(overrides: Partial<TestPorts> = {}): TestPorts {
  const saved: object[] = [];
  return {
    db: { find: async (id) => ({ id }), save: async (doc) => { saved.push(doc); }, saved: () => saved },
    mailer: { send: async () => undefined },
    log: { info: () => undefined },
    clock: { now: () => 1000, sleep: async () => undefined },
    idempotency: createMemoryIdempotencyStore({ now: () => 1000 }),
    ...overrides,
  };
}

async function loadUser(data: { id?: string }, unsafe: U) {
  const user = await unsafe.db.find(data.id ?? 'u1');
  unsafe.state.user = user;
  return { ...data, user };
}
function addGreeting(data: { user?: { id: string } }) {
  return { ...data, greeting: `hello ${data.user?.id}` };
}
async function saveGreeting(data: { greeting?: string }, unsafe: U) {
  await unsafe.db.save({ greeting: data.greeting, by: unsafe.state.user?.id });
  return { ...data, saved: true };
}
/** The wrappers read the clock for their attempt reports; these tests look at the action's own calls. */
const noClock = (effects: Array<{ target: string }>) => effects.filter((e) => e.target !== 'clock.now');

async function notify(data: object, unsafe: U) {
  await unsafe.mailer.send('ada@example.com');
  unsafe.log.info('sent');
  return data;
}

const greet = { default: [loadUser, addGreeting, saveGreeting, notify] };
const make = (module: { default: unknown }, p: Partial<TestPorts> = {}, extra: Partial<SkuldTestOptions> = {}) =>
  skuldTest({ Flows, ports: ports(p) as unknown as Record<string, unknown>, flow: { id: 'user/greet', module }, ...extra });

describe('runStep', () => {
  it('calls the step with the data and the recording unsafe, and attributes its effects', async () => {
    const t = make(greet);
    const out = await t.runStep('loadUser', { id: 'u7' });
    expect(out).toEqual({ id: 'u7', user: { id: 'u7' } });
    expect(t.effects().map((e) => `${e.action}: ${e.target}`)).toEqual(['loadUser: db.find', 'loadUser: state.user']);
    expect(t.effects()[0]?.hoa).toBeUndefined();
  });

  it('keeps unsafe.state between runStep calls and takes a state option', async () => {
    const t = make(greet);
    await t.runStep('loadUser', {});
    await t.runStep('saveGreeting', { greeting: 'hi' });
    expect(t.unsafe.db.saved()).toEqual([{ greeting: 'hi', by: 'u1' }]);

    await t.runStep('saveGreeting', { greeting: 'yo' }, { state: { user: { id: 'other' } } });
    expect(t.unsafe.db.saved()[1]).toEqual({ greeting: 'yo', by: 'other' });
    expect(t.unsafe.state.user).toEqual({ id: 'other' });
  });

  it('passes a context like the engine\'s and rethrows the step\'s error', async () => {
    let seen: any;
    const t = make({ default: [function first(data: object) { return data; }, function probe(data: object, _unsafe: unknown, ctx: any) { seen = ctx; throw new Error('nope'); }] });
    await expect(t.runStep('probe', {})).rejects.toThrow('nope');
    expect(seen).toMatchObject({ flowName: 'user/greet', i: 1 });
    expect(seen.clone({ a: 1 })).toEqual({ a: 1 });
  });

  it('runs the whole wrapped step, or only the innermost action with { inner: true }', async () => {
    let attempts = 0;
    async function flaky(data: object, unsafe: U) {
      attempts += 1;
      await unsafe.db.find('x');
      if (attempts < 2) throw new Error('flaky');
      return { ...data, attempts };
    }
    const t = make({ default: [withRetry(flaky as Action, { maxAttempts: 3, idempotent: true, backoffMs: 1, jitter: false })] });

    expect(await t.runStep('flaky', {})).toEqual({ attempts: 2 });
    expect(t.effectsOf('flaky').filter((e) => e.target === 'db.find')).toHaveLength(2);
    expect(t.effectsOf('flaky').every((e) => e.hoa?.join() === 'withRetry')).toBe(true);
    // the wrapper's own port use (the backoff sleep) is attributed to the wrapped action
    expect(t.effectsOf('flaky').map((e) => e.target)).toContain('clock.sleep');

    attempts = 0;
    t.reset();
    await expect(t.runStep('flaky', {}, { inner: true })).rejects.toThrow('flaky');
    expect(t.effects().map((e) => [e.target, e.hoa])).toEqual([['db.find', undefined]]);
  });
});

describe('runUntil and runThrough', () => {
  it('runs the steps before the step on the real engine and returns the data it would receive, with the state', async () => {
    const t = make(greet);
    const before = await t.runUntil('saveGreeting', { id: 'u2' });
    expect(before).toEqual({ data: { id: 'u2', user: { id: 'u2' }, greeting: 'hello u2', $$: {} }, state: { user: { id: 'u2' } } });
    expect(t.effects().map((e) => e.action)).toEqual(['loadUser', 'loadUser']);

    // the spec's pattern: run up to the step, reset, run the step alone with the real data and state
    t.reset();
    await t.runStep('saveGreeting', before.data);
    t.expectEffects([{ target: 'db.save', access: 'write' }]);
    expect(t.unsafe.db.saved()).toEqual([{ greeting: 'hello u2', by: 'u2' }]);
  });

  it('runThrough includes the step itself', async () => {
    const t = make(greet);
    const after = await t.runThrough('saveGreeting', {});
    expect(after.data.saved).toBe(true);
    expect(after.ended).toBeUndefined();
    expect(t.effectsOf('notify')).toEqual([]);
    expect((await t.runUntil({ index: 0 }, { a: 1 })).data).toEqual({ a: 1, $$: {} });
  });

  it('behaves like the real prefix: data is cloned between steps and every run gets a fresh state', async () => {
    const seen: unknown[] = [];
    function mutate(data: { list: number[] }) { data.list.push(1); seen.push(data.list); return data; }
    function check(data: { list: number[] }, unsafe: U) { seen.push(data.list); unsafe.state.n = (unsafe.state.n ?? 0) + 1; return data; }
    const t = make({ default: [mutate, check, function last(data: object) { return data; }] });

    await t.runUntil('last', { list: [] });
    expect(seen[0]).not.toBe(seen[1]); // the engine cloned the data between the steps
    expect(seen[1]).toEqual([1]);
    const again = await t.runUntil('last', { list: [] });
    expect(again.state).toEqual({ n: 1 }); // not 2: a new execution has a new state
    expect((await t.runUntil('last', { list: [] }, { state: { n: 10 } })).state).toEqual({ n: 11 });
  });

  it('marks an early end when a step before the target sets $$.done', async () => {
    function stop(data: object) { return { ...data, stopped: true, $$: { done: true } }; }
    const t = make({ default: [loadUser, stop, saveGreeting, notify] });

    const before = await t.runUntil('saveGreeting', {});
    expect(before.ended).toBe(true);
    expect(before.data).toMatchObject({ stopped: true, $$: { done: true } });

    const through = await t.runThrough('notify', {});
    expect(through.ended).toBe(true);
    expect(t.effectsOf('saveGreeting')).toEqual([]);

    // $$.done set by the step itself is its result, not an early end
    expect((await t.runThrough('stop', {})).ended).toBeUndefined();
    expect((await t.runUntil('stop', {})).ended).toBeUndefined();
  });

  it('stops and says so when a step jumps to a flow that was not given', async () => {
    function route(data: object) { return { ...data, $$: { jump: 'user/welcome' } }; }
    const t = make({ default: [loadUser, route, saveGreeting] });
    await expect(t.runUntil('saveGreeting', {})).rejects.toThrow(SkuldTestError);
    await expect(t.runUntil('saveGreeting', {})).rejects.toThrow(
      'step "route" jumps to the flow "user/welcome", which was not given to skuldTest. The run stops here. Pass flows: { \'user/welcome\': <its module> } to follow the jump.',
    );
    await expect(t.runFlow({})).rejects.toThrow('user/welcome');
  });

  it('follows a jump to a flow given in `flows`, attributes its effects, and reports where it went', async () => {
    function route(data: object) { return { ...data, $$: { jump: 'user/welcome' } }; }
    async function welcome(data: object, unsafe: U) { await unsafe.mailer.send('new@example.com'); return { ...data, welcomed: true }; }
    const t = make({ default: [loadUser, route, saveGreeting] }, {}, { flows: { 'user/welcome': { default: [welcome] } } });

    const before = await t.runUntil('saveGreeting', {});
    expect(before).toMatchObject({ ended: true, jumpedTo: 'user/welcome', data: { welcomed: true } });
    expect(t.effectsOf('welcome').map((e) => e.target)).toEqual(['mailer.send']);
    expect(t.effectsOf('saveGreeting')).toEqual([]);

    const through = await t.runThrough('route', {});
    expect(through.jumpedTo).toBe('user/welcome');
    expect(through.ended).toBeUndefined();
  });
});

describe('runFlow', () => {
  it('runs the real array on the project\'s engine and attributes every effect to its step', async () => {
    const t = make(greet);
    const out = await t.runFlow({ id: 'u3' });
    expect(out).toMatchObject({ greeting: 'hello u3', saved: true });
    expect(t.effects().map((e) => `${e.action}: ${e.kind} ${e.target} ${e.access}`)).toEqual([
      'loadUser: port db.find read',
      'loadUser: state state.user write',
      'saveGreeting: port db.save write',
      'notify: port mailer.send write',
      'notify: port log.info read',
    ]);
    expect(t.effectsOf('saveGreeting')).toHaveLength(1);
    expect(t.effectsOf('addGreeting')).toEqual([]);
    expect(t.stateWrites()).toEqual([{ key: 'state.user', action: 'loadUser' }]);
  });

  it('passes ports, scope and state the way the engine does, and lets engine options through', async () => {
    let seen: any;
    function probe(data: object, unsafe: any, ctx: any) { seen = { keys: Object.keys(unsafe).sort(), flowName: ctx.flowName, i: ctx.i, runId: typeof ctx.runId }; return data; }
    const clones: unknown[] = [];
    const t = make({ default: [probe] }, {}, {
      scope: { req: { url: '/x' } },
      engineOptions: { clone: (v: unknown) => { clones.push(v); return JSON.parse(JSON.stringify(v)); } },
    });
    await t.runFlow({ a: 1 });
    expect(seen).toEqual({ keys: ['clock', 'db', 'idempotency', 'log', 'mailer', 'req', 'state'], flowName: 'user/greet', i: 0, runId: 'string' });
    expect(clones.length).toBeGreaterThan(0);
    expect(Object.keys(t.unsafe).sort()).toEqual(seen.keys);
  });

  it('rejects with the step\'s error and keeps the effects made before it', async () => {
    const t = make(greet, { mailer: { send: async () => { throw new Error('smtp down'); } } });
    await expect(t.runFlow({})).rejects.toThrow('smtp down');
    expect(t.effectsOf('notify')).toMatchObject([{ target: 'mailer.send', outcome: 'threw' }]);
    expect(t.effectsOf('saveGreeting')).toMatchObject([{ target: 'db.save', outcome: 'ok' }]);
  });

  it('reaches unnamed and duplicated steps by index in effectsOf', async () => {
    const t = make({ default: [loadUser, async (data: object, unsafe: U) => { await unsafe.db.save({}); return data; }, loadUser] });
    await t.runFlow({});
    expect(t.effectsOf({ index: 1 }).map((e) => [e.action, e.target])).toEqual([['#1', 'db.save']]);
    expect(t.effectsOf({ index: 0 })).toHaveLength(2);
    expect(t.effectsOf({ index: 2 })).toHaveLength(2);
    expect(t.effectsOf('loadUser')).toHaveLength(4);
  });

  it('attributes an effect made outside any step to unknown', async () => {
    const t = make(greet);
    await t.unsafe.db.find('direct');
    expect(t.effects()).toMatchObject([{ action: 'unknown', target: 'db.find' }]);
    expect(t.effectsOf('unknown')).toHaveLength(1);
  });
});

describe('HOA-wrapped steps on the engine keep their metadata, names and behaviour', () => {
  it('withRetry: retries, and the wrapped step still carries its HOA metadata', async () => {
    let attempts = 0;
    async function flaky(data: object, unsafe: U) { attempts += 1; await unsafe.db.save({ attempts }); if (attempts < 3) throw new Error('again'); return { ...data, attempts }; }
    const step = withRetry(flaky as Action, { maxAttempts: 3, idempotent: true, backoffMs: 1, jitter: false });
    const seen: Array<{ name: string; wrapper?: string; inner: string }> = [];
    function spy(data: object, _u: unknown, ctx: any) { return data; }
    const t = make({ default: [step, spy] });

    // the function the engine runs is the helper's copy: it must look like the original
    const realRegister = Flows.prototype.register;
    Flows.prototype.register = function (name: string, flow: ReadonlyArray<Action>) {
      for (const fn of flow) seen.push({ name: fn.name, wrapper: getHoaMeta(fn)?.wrapper, inner: innermostAction(fn).name });
      return realRegister.call(this, name, flow);
    };
    try {
      expect(await t.runFlow({})).toMatchObject({ attempts: 3 });
    } finally {
      Flows.prototype.register = realRegister;
    }
    expect(seen).toEqual([
      { name: 'withRetry(flaky)', wrapper: 'withRetry', inner: 'flaky' },
      { name: 'spy', wrapper: undefined, inner: 'spy' },
    ]);
    expect(getHoaMeta(step)?.wrapper).toBe('withRetry'); // the original is untouched
    expect(t.effectsOf('flaky').filter((e) => e.target === 'db.save').map((e) => e.hoa)).toEqual([['withRetry'], ['withRetry'], ['withRetry']]);
  });

  it('withTimeout: times out with ActionTimeoutError and gives the action a signal', async () => {
    let signal: any;
    async function slow(data: object, unsafe: U, ctx: any) {
      signal = ctx.signal;
      await unsafe.db.find('slow');
      await new Promise((resolve) => setTimeout(resolve, 200));
      return data;
    }
    const t = make({ default: [withTimeout(slow as Action, { ms: 20 })] });
    await expect(t.runFlow({})).rejects.toBeInstanceOf(ActionTimeoutError);
    expect(signal.aborted).toBe(true);
    expect(noClock(t.effectsOf('slow'))).toMatchObject([{ target: 'db.find', hoa: ['withTimeout'] }]);
    expect(t.effectsOf('slow')[0]).toMatchObject({ target: 'clock.now', access: 'read', hoa: ['withTimeout'] });
    await expect(t.runStep('slow', {})).rejects.toMatchObject({ code: 'ETIMEOUT' });
  });

  it('withFallback: runs the fallback and attributes both to the wrapped action', async () => {
    async function primary(_data: object, unsafe: U): Promise<object> { await unsafe.db.save({ try: 1 }); throw new Error('primary failed'); }
    async function recover(data: any, unsafe: U) { unsafe.log.info('recovering'); return { recovered: data.fallbackFrom.action }; }
    const t = make({ default: [withFallback(primary as Action, recover as Action)] });
    expect(await t.runFlow({})).toMatchObject({ recovered: 'primary' });
    expect(t.steps()).toEqual([{ index: 0, name: 'primary', wrappers: ['withFallback'] }]);
    expect(noClock(t.effectsOf('primary')).map((e: any) => `${e.target} ${e.outcome} ${e.hoa}`)).toEqual(['db.save ok withFallback', 'log.info ok withFallback']);
  });

  it('withIdempotency: claims the key once, replays the stored result, and its store calls carry the wrapper name', async () => {
    let runs = 0;
    async function charge(data: { amount?: number }, unsafe: U) { runs += 1; await unsafe.db.save({ amount: data.amount }); return { charged: data.amount }; }
    const t = make({ default: [withIdempotency(charge as Action, { fingerprint: (d: any) => d.amount })] });
    const input = { amount: 5, headers: { 'idempotency-key': 'k1' } };

    expect(await t.runFlow(input)).toMatchObject({ charged: 5 });
    expect(await t.runFlow(input)).toMatchObject({ charged: 5 });
    expect(runs).toBe(1);

    const writes = t.effectsOf('charge').filter((e) => e.access === 'write').map((e) => e.target);
    expect(writes).toEqual(['idempotency.claim', 'db.save', 'idempotency.set', 'idempotency.claim']);
    expect(t.effectsOf('charge').every((e) => e.hoa?.join() === 'withIdempotency')).toBe(true);
    await expect(t.runFlow({ amount: 6, headers: { 'idempotency-key': 'k1' } })).rejects.toMatchObject({ code: 'EIDEMPOTENCY_CONFLICT' });
  });

  it('nested wrappers and the ACTION_ATTEMPT report still work through the helper\'s copy', async () => {
    let attempts = 0;
    async function verify(data: object, unsafe: U) { attempts += 1; await unsafe.db.find('t'); if (attempts === 1) throw Object.assign(new Error('timeout'), { code: 'ETIMEOUT' }); return { ...data, ok: true }; }
    const step = withRetry(withTimeout(verify as Action, { ms: 500 }), { maxAttempts: 2, idempotent: true, backoffMs: 1, jitter: false, retryOn: (e: any) => e?.code === 'ETIMEOUT' });
    const t = make({ default: [step] });
    expect(await t.runFlow({})).toMatchObject({ ok: true });
    expect(t.steps()[0]).toEqual({ index: 0, name: 'verify', wrappers: ['withRetry', 'withTimeout'] });
    expect(t.effectsOf('verify').filter((e) => e.target === 'db.find').map((e) => e.hoa)).toEqual([['withRetry', 'withTimeout'], ['withRetry', 'withTimeout']]);
  });

  it('keeps attribution right when a timed-out action is still running while the next step runs', async () => {
    async function slow(data: object, unsafe: U) { await new Promise((r) => setTimeout(r, 40)); await unsafe.db.save({ late: true }); return data; }
    async function recover(data: object) { return data; }
    async function next(data: object, unsafe: U) { await new Promise((r) => setTimeout(r, 80)); unsafe.log.info('next'); return data; }
    const t = make({ default: [withFallback(withTimeout(slow as Action, { ms: 10 }), recover as Action), next] });
    await t.runFlow({});
    expect(noClock(t.effects()).map((e: any) => `${e.action}: ${e.target}`)).toEqual(['slow: db.save', 'next: log.info']);
  });
});

describe('effects, reset, expectEffects', () => {
  it('reset() drops the recorded effects and keeps the state', async () => {
    const t = make(greet);
    await t.runUntil('saveGreeting', {});
    t.reset();
    expect(t.effects()).toEqual([]);
    expect(t.unsafe.state.user).toEqual({ id: 'u1' });
  });

  it('expectEffects passes when the writes match, in any order, and ignores unlisted reads', async () => {
    const t = make(greet);
    await t.runFlow({});
    t.expectEffects([
      { target: 'mailer.send', access: 'write' },
      { target: 'db.save', access: 'write', action: 'saveGreeting' },
      { target: 'state.user', kind: 'state' },
    ]);
    t.expectEffects([
      { target: 'mailer.send' }, { target: 'db.save' }, { target: 'state.user' },
      { target: 'db.find', access: 'read' }, { target: 'log.info', access: 'read' },
    ], { reads: true });
  });

  it('expectEffects throws on a missing effect, on an extra write, and on a wrong count', async () => {
    const t = make(greet);
    await t.runFlow({});
    expect(() => t.expectEffects([{ target: 'db.save' }, { target: 'state.user' }])).toThrow('Extra (recorded, not expected): write mailer.send (by notify)');
    expect(() => t.expectEffects([{ target: 'db.save' }, { target: 'state.user' }, { target: 'mailer.send' }, { target: 'models.Note.save', access: 'write' }]))
      .toThrow('Missing (expected, not recorded): write models.Note.save');
    expect(() => t.expectEffects([{ target: 'db.save', count: 2 }, { target: 'state.user' }, { target: 'mailer.send' }])).toThrow('Missing');
    expect(() => t.expectEffects([{ target: 'db.save' }, { target: 'state.user' }, { target: 'mailer.send' }], { reads: true })).toThrow('Extra (recorded, not expected): read db.find (by loadUser); read log.info (by notify)');
    expect(() => t.expectEffects([{ target: 'db.find', access: 'read' }, { target: 'db.find', access: 'read' }, { target: 'db.save' }, { target: 'state.user' }, { target: 'mailer.send' }])).toThrow(SkuldTestError);
    await t.runStep('saveGreeting', {});
    t.expectEffects([{ target: 'db.save', count: 2 }, { target: 'state.user' }, { target: 'mailer.send' }]);
  });
});
