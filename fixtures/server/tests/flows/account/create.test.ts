import { Flows } from '@codeinkit/flows';
import { covers, skuldTest } from '@skuldai/test';

import * as createAccount from '../../../src/flows/account/create';
import { fakePorts, fakeReq } from '../../support/fakes';
import type { FakeOptions } from '../../support/fakes';

const INPUT = { params: {}, query: {}, headers: {} };

function setup(body: unknown = { email: ' Ada@Example.com ', name: 'Ada' }, options: FakeOptions = {}) {
  const fakes = fakePorts(options);
  const t = skuldTest({
    Flows,
    ports: fakes.ports,
    flow: { id: 'account/create', module: createAccount },
    scope: { req: fakeReq(body) },
  });
  return { t, ...fakes };
}

describe('readBody', () => {
  it('parses the JSON body onto data.body', async () => {
    const { t } = setup({ email: 'ada@example.com' });
    const out = await t.runStep('readBody', INPUT);
    expect(out.body).toEqual({ email: 'ada@example.com' });
    t.expectEffects([]);
  });
});

describe('validateAccountInput', () => {
  it('puts the trimmed email and name on data.input', async () => {
    const { t } = setup();
    const out = await t.runStep('validateAccountInput', { body: { email: ' Ada@Example.com ', name: ' Ada ' } });
    expect(out.input).toEqual({ email: 'ada@example.com', name: 'Ada' });
    expect(t.effects()).toEqual([]);
  });

  it('@throws {HttpError} 400 - rejects a missing email', async () => {
    const { t } = setup();
    await expect(t.runStep('validateAccountInput', { body: { name: 'Ada' } })).rejects.toMatchObject({ status: 400 });
  });
});

describe('ensureEmailIsFree', () => {
  it('lets a new email through after one lookup', async () => {
    const { t } = setup();
    const before = await t.runUntil('ensureEmailIsFree', INPUT);
    t.reset();
    await t.runStep('ensureEmailIsFree', before.data);
    t.expectEffects([{ target: 'models.Account.findOne', access: 'read' }]);
  });
});

describe('saveAccount', () => {
  it('@effect models.Account.create - stores the account once', async () => {
    const { t, accounts } = setup();
    // the flow runs up to saveAccount, so data.input is what validation really produced
    const before = await t.runUntil('saveAccount', INPUT);
    t.reset();
    await t.runStep('saveAccount', before.data);
    t.expectEffects([
      { target: 'models.Account.create', access: 'write' },
      { target: 'state.account', access: 'write' },
    ]);
    expect(accounts).toEqual([{ _id: 'acc-1', email: 'ada@example.com', name: 'Ada' }]);
  });

  it('keeps the account on unsafe.state', covers('@writes state.account', async () => {
    const { t } = setup();
    const after = await t.runThrough('saveAccount', INPUT);
    expect(after.state.account).toMatchObject({ email: 'ada@example.com' });
    expect(t.stateWrites()).toEqual([{ key: 'state.account', action: 'saveAccount' }]);
  }));

  it('claims the Idempotency-Key through its wrapper', async () => {
    const { t } = setup();
    await t.runThrough('saveAccount', { ...INPUT, headers: { 'idempotency-key': 'k1' } });
    const claim = t.effectsOf('saveAccount').find((e) => e.target === 'idempotency.claim');
    expect(claim).toMatchObject({ access: 'write', hoa: ['withIdempotency'] });
  });
});

describe('recordSignup', () => {
  it('@effect models.AuditEntry.save - writes one audit entry', async () => {
    const { t, audit } = setup();
    await t.runStep('recordSignup', { account: { id: 'acc-1' } });
    t.expectEffects([{ target: 'models.AuditEntry.save', access: 'write' }]);
    expect(audit).toEqual([{ kind: 'signup', accountId: 'acc-1', at: Date.UTC(2030, 0, 10, 12, 0, 0) }]);
  });
});

describe('sendWelcomeEmail', () => {
  it('@effect mailer.send - sends one welcome mail', async () => {
    const { t, mails } = setup();
    await t.runStep('sendWelcomeEmail', { account: { email: 'ada@example.com' } });
    t.expectEffects([{ target: 'mailer.send', access: 'write' }]);
    expect(mails).toEqual([{ to: 'ada@example.com', subject: 'Welcome' }]);
  });
});

describe('formatAccount', () => {
  it('answers 201 with the public account', async () => {
    const { t } = setup();
    const out = await t.runStep('formatAccount', { account: { id: 'acc-1', email: 'ada@example.com', name: 'Ada' } });
    expect(out).toEqual({ status: 201, response: { result: { id: 'acc-1', email: 'ada@example.com', name: 'Ada' }, success: true } });
  });
});

describe('account/create', () => {
  it('declares POST /api/account', () => {
    expect(createAccount.triggers).toEqual([{ type: 'http', method: 'POST', path: 'account' }]);
  });

  it('creates the account and answers 201', async () => {
    const { t } = setup();
    const out = await t.runFlow(INPUT);
    expect(out.status).toBe(201);
    expect(t.effectsOf('saveAccount').filter((e) => e.access === 'write')).toMatchObject([{ target: 'models.Account.create' }, { target: 'state.account' }]);
    expect(t.effects().filter((e) => e.access === 'write').map((e) => `${e.action}: ${e.target}`)).toEqual([
      'saveAccount: models.Account.create',
      'saveAccount: state.account',
      'recordSignup: models.AuditEntry.save',
      'sendWelcomeEmail: mailer.send',
    ]);
  });
});

describe('account/create: errors', () => {
  it('answers 400 for a missing email and writes nothing', async () => {
    const { t } = setup({});
    await expect(t.runFlow({ headers: {} })).rejects.toMatchObject({ status: 400 });
    expect(t.effects().filter((e) => e.access === 'write')).toEqual([]);
  });

  it('answers 409 for a taken email and writes nothing', async () => {
    const { t } = setup(undefined, { accounts: [{ _id: 'acc-1', email: 'ada@example.com', name: 'Ada' }] });
    await expect(t.runFlow(INPUT)).rejects.toMatchObject({ status: 409 });
    t.expectEffects([]);
  });

  it('keeps the account when the welcome mail fails', async () => {
    const { t, accounts } = setup(undefined, { mailerFails: true });
    await expect(t.runFlow(INPUT)).rejects.toThrow('smtp is down');
    expect(t.effectsOf('sendWelcomeEmail')).toMatchObject([{ target: 'mailer.send', outcome: 'threw' }]);
    expect(accounts).toHaveLength(1);
  });
});
