import { Flows } from '@codeinkit/flows';
import { skuldTest } from '@skuldai/test';

import { ensureEmailIsFree } from '../../../src/actions/account/ensureEmailIsFree';
import { fakePorts } from '../../support/fakes';
import type { FakeOptions } from '../../support/fakes';

// The action alone, with only the port it declares: a one-step flow made for the test.
function setup(options: FakeOptions = {}) {
  const { ports } = fakePorts(options);
  return skuldTest({
    Flows,
    ports: { models: ports.models },
    flow: { id: 'account/ensureEmailIsFree', module: { default: [ensureEmailIsFree] } },
  });
}

describe('ensureEmailIsFree', () => {
  it('returns the data unchanged when no account uses the email', async () => {
    const t = setup();
    const data = { input: { email: 'ada@example.com' } };
    expect(await t.runStep('ensureEmailIsFree', data)).toEqual(data);
    t.expectEffects([{ target: 'models.Account.findOne', access: 'read' }]);
  });

  it('@throws {HttpError} 409 - stops when the email is taken', async () => {
    const t = setup({ accounts: [{ _id: 'acc-1', email: 'ada@example.com', name: 'Ada' }] });
    await expect(t.runStep('ensureEmailIsFree', { input: { email: 'ada@example.com' } })).rejects.toMatchObject({ status: 409 });
    expect(t.effects().filter((e) => e.access === 'write')).toEqual([]);
  });
});
