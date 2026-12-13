/** The recording unsafe: ports, model classes, state, res, access, redaction, frozen ports. */
import { Flows, deepFreeze } from '@codeinkit/flows';
import { createMemoryIdempotencyStore, defineHoa, withFallback, withIdempotency, withRetry } from '@codeinkit/flows-hoa';

import { REDACTED, WRITE_VERBS, isWriteMethod, skuldTest } from '../src/index';
import type { SkuldTestOptions } from '../src/index';

const noSteps = { default: [function only(data: object) { return data; }] };
const make = (ports: Record<string, unknown>, extra: Partial<SkuldTestOptions> = {}) =>
  skuldTest({ Flows, ports, flow: { id: 'x/y', module: noSteps }, ...extra });

describe('recording ports', () => {
  it('records every method call, deep, and returns the fake\'s result', async () => {
    const t = make({
      log: { info: () => undefined },
      db: { users: { findOne: async (q: { id: number }) => ({ id: q.id }), insertOne: (doc: object) => ({ ...doc, ok: true }) } },
    });
    expect(await t.unsafe.db.users.findOne({ id: 7 })).toEqual({ id: 7 });
    expect(t.unsafe.db.users.insertOne({ a: 1 })).toEqual({ a: 1, ok: true });
    t.unsafe.log.info('hello');

    expect(t.effects()).toEqual([
      { action: 'unknown', kind: 'port', target: 'db.users.findOne', access: 'read', args: [{ id: 7 }], outcome: 'ok' },
      { action: 'unknown', kind: 'port', target: 'db.users.insertOne', access: 'write', args: [{ a: 1 }], outcome: 'ok' },
      { action: 'unknown', kind: 'port', target: 'log.info', access: 'read', args: ['hello'], outcome: 'ok' },
    ]);
  });

  it('marks a call that throws, or whose promise rejects, as threw', async () => {
    const t = make({
      a: { boom: () => { throw new Error('sync'); }, later: async () => { throw new Error('async'); } },
    });
    expect(() => t.unsafe.a.boom()).toThrow('sync');
    await expect(t.unsafe.a.later()).rejects.toThrow('async');
    expect(t.effects().map((e) => [e.target, e.outcome])).toEqual([['a.boom', 'threw'], ['a.later', 'threw']]);
  });

  it('works with deep-frozen ports and never writes to them', async () => {
    class Note {
      title: string;
      constructor(fields: { title: string }) { this.title = fields.title; }
      async save() { return this.title; }
    }
    const ports = deepFreeze({ config: { retries: 3, nested: { list: [1, 2] } }, models: { Note, Account: { findOne: () => null } } });
    const snapshot = JSON.stringify(Object.getOwnPropertyDescriptors(ports.models));
    const t = make(ports);

    expect(t.unsafe.config.retries).toBe(3);
    expect(t.unsafe.config.nested.list[1]).toBe(2);
    expect([...t.unsafe.config.nested.list]).toEqual([1, 2]);
    expect(t.unsafe.models.Account.findOne()).toBeNull();
    const note = new t.unsafe.models.Note({ title: 'x' });
    expect(await note.save()).toBe('x');

    expect(Object.isFrozen(ports)).toBe(true);
    expect(Object.keys(ports)).toEqual(['config', 'models']);
    expect(JSON.stringify(Object.getOwnPropertyDescriptors(ports.models))).toBe(snapshot);
    expect(t.effects().map((e) => e.target)).toEqual(['models.Account.findOne', 'models.Note.new', 'models.Note.save']);
  });

  it('keeps plain port objects read-only, as the engine\'s deep freeze does', () => {
    const ports = { config: { retries: 3, list: [1] }, client: new (class Client { timeout = 1; })() };
    const t = make(ports);
    expect(() => { t.unsafe.config.retries = 4; }).toThrow(TypeError);
    expect(() => { t.unsafe.config.list.push(2); }).toThrow(TypeError);
    expect(() => { delete t.unsafe.config.retries; }).toThrow(TypeError);
    expect(ports.config).toEqual({ retries: 3, list: [1] });
    // a class instance is not frozen by the engine either
    t.unsafe.client.timeout = 5;
    expect(ports.client.timeout).toBe(5);

    const loose = make({ config: { retries: 3 } }, { freezePorts: false });
    loose.unsafe.config.retries = 9;
    expect(loose.unsafe.config.retries).toBe(9);
  });

  it('records a model class: the constructor call, instance methods and static methods', async () => {
    const saved: object[] = [];
    class Note {
      static findOne = (query: object) => ({ found: query });
      static base = { isValidObjectId: (id: string) => id.length === 24 };
      #secret = 'private field';
      title: string;
      constructor(fields: { title: string }) { this.title = fields.title; }
      async save() { saved.push({ title: this.title, secret: this.#secret }); return this; }
      get upper() { return this.title.toUpperCase(); }
    }
    const t = make({ models: { Note } });
    const UnsafeNote = t.unsafe.models.Note;

    const note = new UnsafeNote({ title: 'hello' });
    note.title = 'changed';
    await note.save();
    expect(saved).toEqual([{ title: 'changed', secret: 'private field' }]);
    expect(note.upper).toBe('CHANGED');
    expect(note instanceof Note).toBe(true);
    expect(note instanceof UnsafeNote).toBe(true);
    expect(UnsafeNote.name).toBe('Note');
    expect(UnsafeNote.findOne({ id: 1 })).toEqual({ found: { id: 1 } });
    expect(UnsafeNote.base.isValidObjectId('a'.repeat(24))).toBe(true);

    expect(t.effects().map((e) => [e.target, e.access, e.args])).toEqual([
      ['models.Note.new', 'read', [{ title: 'hello' }]],
      ['models.Note.save', 'write', []],
      ['models.Note.findOne', 'read', [{ id: 1 }]],
      ['models.Note.base.isValidObjectId', 'read', ['a'.repeat(24)]],
    ]);
  });

  it('works with mock functions that carry properties (jest.fn, vi.fn style)', () => {
    const calls: unknown[][] = [];
    const fn = Object.assign((...args: unknown[]) => { calls.push(args); return 'ok'; }, { mock: { calls } });
    const t = make({ ids: { uuid: fn } });
    expect(t.unsafe.ids.uuid(1, 2)).toBe('ok');
    expect(t.unsafe.ids.uuid.call(null, 3)).toBe('ok');
    expect(t.unsafe.ids.uuid.apply(null, [4])).toBe('ok');
    expect(fn.mock.calls).toEqual([[1, 2], [3], [4]]);
    expect(typeof t.unsafe.ids.uuid).toBe('function');
    expect(t.effects()).toHaveLength(3);
  });

  it('calls port methods with the real object as `this`, so Map ports and private state work', () => {
    const plain = { n: 2, double() { return this.n * 2; } };
    const t = make({ cache: new Map<string, number>(), plain });
    t.unsafe.cache.set('a', 1);
    expect(t.unsafe.cache.get('a')).toBe(1);
    expect(t.unsafe.cache.size).toBe(1);
    expect(t.unsafe.plain.double()).toBe(4);
    expect(t.effects().map((e) => [e.target, e.access])).toEqual([['cache.set', 'write'], ['cache.get', 'read'], ['plain.double', 'read']]);
  });

  it('keeps a chain recorded when a method returns its own object', () => {
    const builder = { parts: [] as string[], add(p: string) { this.parts.push(p); return this; }, build() { return this.parts.join(' '); } };
    const t = make({ client: new (class { b = builder; })() });
    expect(t.unsafe.client.b.add('a').add('b').build()).toBe('a b');
    expect(t.effects().map((e) => e.target)).toEqual(['client.b.add', 'client.b.add', 'client.b.build']);
  });

  it('gives the same proxy for the same port every time', () => {
    const t = make({ models: { Account: { findOne: () => null } } });
    expect(t.unsafe.models).toBe(t.unsafe.models);
    expect(t.unsafe.models.Account.findOne).toBe(t.unsafe.models.Account.findOne);
  });
});

describe('access: read or write', () => {
  it('reads the verb from the method name', () => {
    for (const method of ['save', 'create', 'insertOne', 'updateMany', 'findOneAndUpdate', 'findByIdAndDelete', 'deleteOne', 'remove', 'set', 'put', 'post', 'send', 'sendMail', 'publish', 'push', 'write', 'claim', 'send_email']) {
      expect([method, isWriteMethod(method)]).toEqual([method, true]);
    }
    for (const method of ['find', 'findOne', 'get', 'getSettings', 'offset', 'info', 'now', 'verifyIdToken', 'readyState', 'resend', 'new']) {
      expect([method, isWriteMethod(method)]).toEqual([method, false]);
    }
    expect(WRITE_VERBS).toEqual(expect.arrayContaining(['create', 'insert', 'update', 'delete', 'send', 'charge', 'post', 'enqueue']));
  });

  it('lets `mutating` name the write methods of a port path', () => {
    const models = { Note: { save: () => 1, archive: () => 1, find: () => 1 } };
    const t = make({ models, toast: { show: () => 1, save: () => 1 }, other: { save: () => 1 } }, {
      mutating: { 'models.*': ['archive'], toast: ['show'] },
    });
    t.unsafe.models.Note.save();
    t.unsafe.models.Note.archive();
    t.unsafe.models.Note.find();
    t.unsafe.toast.show();
    t.unsafe.toast.save();
    t.unsafe.other.save();
    expect(t.effects().map((e) => `${e.target} ${e.access}`)).toEqual([
      'models.Note.save read', 'models.Note.archive write', 'models.Note.find read', 'toast.show write', 'toast.save read', 'other.save write',
    ]);
  });
});

describe('argument snapshots', () => {
  it('redacts secret-looking keys at any depth', () => {
    const t = make({ http: { post: () => undefined } });
    t.unsafe.http.post('/login', {
      headers: { Authorization: 'Bearer abc', 'x-api-token': 't', cookie: 'sid=1', accept: 'json' },
      body: { password: 'hunter2', clientSecret: 's', user: 'ada', nested: [{ refreshToken: 'r' }] },
    });
    expect(t.effects()[0]?.args).toEqual(['/login', {
      headers: { Authorization: REDACTED, 'x-api-token': REDACTED, cookie: REDACTED, accept: 'json' },
      body: { password: REDACTED, clientSecret: REDACTED, user: 'ada', nested: [{ refreshToken: REDACTED }] },
    }]);
    expect(JSON.stringify(t.effects())).not.toContain('hunter2');
  });

  it('caps every argument at 2 KB', () => {
    const t = make({ store: { put: () => undefined } });
    t.unsafe.store.put('k', { blob: 'x'.repeat(5000) });
    const [key, big] = t.effects()[0]?.args as [string, string];
    expect(key).toBe('k');
    expect(typeof big).toBe('string');
    expect(big.startsWith('[truncated 5011 bytes] ')).toBe(true);
    expect(big.length).toBeLessThanOrEqual(2048);

    const small = make({ store: { put: () => undefined } }, { argCap: 20 });
    small.unsafe.store.put({ a: 'x'.repeat(100) });
    expect((small.effects()[0]?.args[0] as string).length).toBeLessThanOrEqual(20);
  });

  it('snapshots at call time and survives values that are not JSON', () => {
    const t = make({ q: { push: () => undefined } });
    const job: Record<string, unknown> = { n: 1 };
    job.self = job;
    t.unsafe.q.push(job, () => 1, new Date(0), new Error('bad'), 10n, undefined, Buffer.from('abc'));
    job.n = 2;
    expect(t.effects()[0]?.args).toEqual([
      { n: 1, self: '[circular]' }, '[function anonymous]', '1970-01-01T00:00:00.000Z', '[Error: bad]', '10n', null, '[binary 3 bytes]',
    ]);
  });
});

describe('state and res', () => {
  it('records writes to unsafe.state as kind state', () => {
    const t = make({}, { state: { existing: 1 } });
    t.unsafe.state.account = { id: 'a1' };
    Object.assign(t.unsafe.state, { locale: 'en' });
    delete t.unsafe.state.existing;
    expect(t.unsafe.state.account).toEqual({ id: 'a1' });
    expect(t.stateWrites()).toEqual([
      { key: 'state.account', action: 'unknown' },
      { key: 'state.locale', action: 'unknown' },
      { key: 'state.existing', action: 'unknown' },
    ]);
    expect(t.effects()[0]).toEqual({ action: 'unknown', kind: 'state', target: 'state.account', access: 'write', args: [{ id: 'a1' }], outcome: 'ok' });
  });

  it('records res writes as kind response, through a chain, and leaves reads as reads', () => {
    const sent: unknown[] = [];
    const res = {
      statusCode: 200,
      headers: {} as Record<string, string>,
      status(code: number) { this.statusCode = code; return this; },
      setHeader(name: string, value: string) { this.headers[name] = value; },
      getHeader(name: string) { return this.headers[name]; },
      json(body: unknown) { sent.push(body); return this; },
    };
    const req = { headers: { host: 'x' } };
    const t = make({}, { scope: { req, res } });

    t.unsafe.res.status(201).json({ ok: true });
    t.unsafe.res.setHeader('x-a', '1');
    expect(t.unsafe.res.getHeader('x-a')).toBe('1');
    t.unsafe.res.statusCode = 204;

    expect(res.statusCode).toBe(204);
    expect(sent).toEqual([{ ok: true }]);
    expect(t.unsafe.req).toBe(req);
    expect(t.effects().map((e) => [e.kind, e.target, e.access])).toEqual([
      ['response', 'res.status', 'write'],
      ['response', 'res.json', 'write'],
      ['response', 'res.setHeader', 'write'],
      ['response', 'res.getHeader', 'read'],
      ['response', 'res.statusCode', 'write'],
    ]);
  });

  it('refuses a scope key that collides with a port, as the engine does', () => {
    expect(() => make({ log: {} }, { scope: { log: {} } })).toThrow('unsafe key "log" collides with a port');
  });
});

describe('wrapper: who made the call', () => {
  const ports = () => ({
    clock: { now: () => 1 },
    db: { save: async (_doc?: unknown) => undefined, find: async () => null, fail: async () => { throw new Error('down'); } },
    idempotency: createMemoryIdempotencyStore(),
    log: { info: () => undefined },
  });
  const pick = (effects: Array<{ target: string; wrapper?: string }>) => effects.map((e) => `${e.target}${e.wrapper ? ` <${e.wrapper}>` : ''}`).sort();

  async function charge(data: { key?: string }, unsafe: any) {
    await unsafe.db.find();
    await storeCharge(unsafe);
    unsafe.state.charged = true;
    return { ok: true };
  }
  // a helper the action awaits is still the action
  async function storeCharge(unsafe: any) {
    await Promise.resolve();
    await unsafe.db.save({});
  }
  const idempotent = () => withIdempotency(charge as any, { scope: 'pay', key: (data: any) => data.key, fingerprint: () => 'same' });

  it('names the wrapper on the calls withIdempotency makes itself, and leaves the action\'s own calls without the key', async () => {
    const t = make(ports(), { flow: { id: 'pay/charge', module: { default: [idempotent()] } } });
    await t.runStep('charge', { key: 'k1' });

    expect(pick(t.effects())).toEqual([
      'clock.now <withIdempotency>', 'clock.now <withIdempotency>', 'clock.now <withIdempotency>', 'clock.now <withIdempotency>',
      'db.find', 'db.save', 'idempotency.claim <withIdempotency>', 'idempotency.set <withIdempotency>', 'state.charged',
    ]);
    const claim = t.effects().find((e) => e.target === 'idempotency.claim');
    expect(claim).toMatchObject({ action: 'charge', access: 'write', wrapper: 'withIdempotency', hoa: ['withIdempotency'] });
    const save = t.effects().find((e) => e.target === 'db.save') as object;
    expect('wrapper' in save).toBe(false); // absent, not undefined
    expect(save).toMatchObject({ action: 'charge', hoa: ['withIdempotency'] });
  });

  it('gives the same answer for a run on the engine', async () => {
    const t = make(ports(), { flow: { id: 'pay/charge', module: { default: [idempotent()] } } });
    await t.runFlow({ key: 'k2' });

    expect(pick(t.effects().filter((e) => e.target !== 'clock.now'))).toEqual([
      'db.find', 'db.save', 'idempotency.claim <withIdempotency>', 'idempotency.set <withIdempotency>', 'state.charged',
    ]);
    expect(t.effects().filter((e) => e.target === 'clock.now').every((e) => e.wrapper === 'withIdempotency')).toBe(true);
  });

  it('names the nearest wrapper when wrappers are nested', async () => {
    let calls = 0;
    async function flaky(_data: object, unsafe: any) {
      calls += 1;
      await unsafe.db.find();
      if (calls === 1) await unsafe.db.fail();
      return { ok: true };
    }
    const step = withRetry(withIdempotency(flaky as any, { scope: 'x', key: () => 'k', fingerprint: () => 'f' }), { maxAttempts: 2, backoffMs: 1, jitter: false, idempotent: 'via-key' });
    const t = make({ ...ports(), clock: { now: () => 1, sleep: async () => undefined } }, { flow: { id: 'x/flaky', module: { default: [step] } } });
    await t.runStep('flaky', {});

    const byWrapper = (wrapper: string | undefined) => [...new Set(t.effects().filter((e) => e.wrapper === wrapper).map((e) => e.target))].sort();
    expect(byWrapper(undefined)).toEqual(['db.fail', 'db.find']);
    expect(byWrapper('withRetry')).toEqual(['clock.now', 'clock.sleep']);
    expect(byWrapper('withIdempotency')).toEqual(['clock.now', 'idempotency.claim', 'idempotency.delete', 'idempotency.set']);
  });

  it('treats the fallback of withFallback as an action, and a custom defineHoa wrapper as a wrapper', async () => {
    async function primary(_data: object, unsafe: any) { await unsafe.db.fail(); }
    async function backup(_data: object, unsafe: any) { await unsafe.db.save({}); return { ok: true }; }
    const withAudit = (action: any) => defineHoa(async (data: any, unsafe: any, ctx: any) => {
      unsafe.log.info('before');
      return action(data, unsafe, ctx);
    }, { wrapper: 'withAudit', inner: [action] });

    const t = make(ports(), { flow: { id: 'x/primary', module: { default: [withAudit(withFallback(primary as any, backup as any))] } } });
    await t.runStep('primary', {});

    expect(pick(t.effects().filter((e) => e.target !== 'clock.now'))).toEqual(['db.fail', 'db.save', 'log.info <withAudit>']);
    expect(t.effects().filter((e) => e.target === 'clock.now').every((e) => e.wrapper === 'withFallback')).toBe(true);
  });

  it('names no wrapper when it cannot know: an unwrapped step, `inner: true`, an unnamed action, a call outside the async chain', async () => {
    const plain = make(ports(), { flow: { id: 'pay/charge', module: { default: [charge] } } });
    await plain.runStep('charge', {});
    expect(plain.effects().some((e) => 'wrapper' in e)).toBe(false);

    const inner = make(ports(), { flow: { id: 'pay/charge', module: { default: [idempotent()] } } });
    await inner.runStep('charge', { key: 'k' }, { inner: true });
    expect(pick(inner.effects())).toEqual(['db.find', 'db.save', 'state.charged']);

    const unnamed = make(ports(), { flow: { id: 'x/unnamed', module: { default: [withRetry(async (_d: object, unsafe: any) => { await unsafe.db.find(); return {}; }, { maxAttempts: 1, idempotent: true })] } } });
    await unnamed.runStep({ index: 0 }, {});
    expect(unnamed.effects().length).toBeGreaterThan(1);
    expect(unnamed.effects().some((e) => 'wrapper' in e)).toBe(false);

    // a .then callback has no stack back to the action or the wrapper: nothing is claimed
    function chained(_data: object, unsafe: any) { return Promise.resolve().then(() => unsafe.db.save({})).then(() => ({})); }
    const lost = make(ports(), { flow: { id: 'x/chained', module: { default: [withRetry(chained as any, { maxAttempts: 1, idempotent: true })] } } });
    await lost.runStep('chained', {});
    expect(lost.effects().find((e) => e.target === 'db.save')).not.toHaveProperty('wrapper');
    expect(lost.effects().filter((e) => e.target === 'clock.now').every((e) => e.wrapper === 'withRetry')).toBe(true);
  });

  it('names no wrapper for a call a wrapper makes after an await in a helper of its own (it looks like a callback of the action)', async () => {
    async function audit(unsafe: any) { await Promise.resolve(); unsafe.log.info('late'); }
    async function work(_data: object, unsafe: any) { await unsafe.db.find(); return {}; }
    const withAudit = (action: any) => defineHoa(async (data: any, unsafe: any, ctx: any) => {
      unsafe.log.info('now');
      await audit(unsafe);
      return action(data, unsafe, ctx);
    }, { wrapper: 'withAudit', inner: [action] });

    const t = make(ports(), { flow: { id: 'x/work', module: { default: [withAudit(work)] } } });
    await t.runStep('work', {});
    expect(t.effects().map((e) => [e.target, e.wrapper])).toEqual([['log.info', 'withAudit'], ['log.info', undefined], ['db.find', undefined]]);
  });

  it('is not fooled by an action named like the recorder\'s own functions, and leaves Error.prepareStackTrace alone', async () => {
    async function record(_data: object, unsafe: any) { await unsafe.db.save({}); unsafe.state.done = true; return {}; }
    const before = { prepare: (Error as any).prepareStackTrace, limit: Error.stackTraceLimit };
    const t = make(ports(), { flow: { id: 'x/record', module: { default: [withRetry(record as any, { maxAttempts: 1, idempotent: true })] } } });
    await t.runStep('record', {});

    expect(pick(t.effects())).toEqual(['clock.now <withRetry>', 'clock.now <withRetry>', 'db.save', 'state.done']);
    expect((Error as any).prepareStackTrace).toBe(before.prepare);
    expect(Error.stackTraceLimit).toBe(before.limit);
  });

  it('lets expectEffects ask for the wrapper, or for the action itself with null', async () => {
    const t = make(ports(), { flow: { id: 'pay/charge', module: { default: [idempotent()] } } });
    await t.runStep('charge', { key: 'k3' });

    t.expectEffects([
      { target: 'idempotency.claim', wrapper: 'withIdempotency' },
      { target: 'idempotency.set', wrapper: 'withIdempotency' },
      { target: 'db.save', wrapper: null },
      { target: 'state.charged', wrapper: null },
    ]);
    expect(() => t.expectEffects([
      { target: 'idempotency.claim', wrapper: null },
      { target: 'idempotency.set' }, { target: 'db.save' }, { target: 'state.charged' },
    ])).toThrow(/Extra \(recorded, not expected\): write idempotency\.claim \(by charge\) \(through withIdempotency\)/);
  });
});
