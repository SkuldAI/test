/**
 * ACCOUNT/CREATE
 *
 * POST /api/account               (optional header: Idempotency-Key)
 *
 * ACTIONS:
 *   - readBody               parse the request body onto data.body
 *   - validateAccountInput   body -> data.input (trimmed email and name)
 *   - ensureEmailIsFree      409 when the email is taken (shared action)
 *   - saveAccount            store the account once per Idempotency-Key
 *   - recordSignup           write an audit entry
 *   - sendWelcomeEmail       send the welcome mail
 *   - formatAccount          201 and the public account
 *
 * STATE (unsafe.state):
 *   - account      written by saveAccount
 *
 * Flow-local actions are named functions and are NOT exported: tests reach them by name
 * through the default-exported array.
 */
import { withIdempotency } from '@codeinkit/flows-hoa';
import type { Action } from '@codeinkit/flows';

import { ensureEmailIsFree } from '../../actions/account/ensureEmailIsFree';
import type { AccountDoc, Unsafe } from '../../infra/unsafe';
import { HttpError } from '../../lib/httpError';

export const triggers = [{ type: 'http', method: 'POST', path: 'account' }];

export default [
  readBody,
  validateAccountInput,
  ensureEmailIsFree,
  withIdempotency(saveAccount as Action, { scope: 'account/create', fingerprint: (data: any) => data.input }),
  recordSignup,
  sendWelcomeEmail,
  formatAccount,
];

interface AccountInput {
  email: string;
  name: string;
}

/** @writes data.body */
async function readBody<D extends object>(data: D, unsafe: Pick<Unsafe, 'req'>) {
  let text = '';
  for await (const chunk of unsafe.req) text += chunk.toString();

  let body: unknown = {};
  if (text !== '') {
    try {
      body = JSON.parse(text);
    } catch {
      throw new HttpError(400, 'the body is not valid JSON');
    }
  }
  return { ...data, body };
}

/**
 * @writes data.input
 * @throws {HttpError} 400 when the email or the name is missing
 */
function validateAccountInput<D extends { body?: unknown }>(data: D) {
  const body = (data.body ?? {}) as Record<string, unknown>;
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const name = typeof body.name === 'string' ? body.name.trim() : '';

  if (!/^[^@\s]+@[^@\s]+$/.test(email)) throw new HttpError(400, 'email: is required');
  if (name === '') throw new HttpError(400, 'name: is required');

  const input: AccountInput = { email, name };
  return { ...data, input };
}

/**
 * Returns ONLY the account: the result is what the idempotency store keeps.
 *
 * @effect models.Account.create
 * @writes state.account
 */
async function saveAccount(data: { input: AccountInput }, unsafe: Pick<Unsafe, 'models' | 'state' | 'log'>) {
  const account = await unsafe.models.Account.create({ email: data.input.email, name: data.input.name });

  unsafe.state.account = account;
  unsafe.log.info('account created', { id: account._id });

  return { account: { id: account._id, email: account.email, name: account.name } };
}

/** @effect models.AuditEntry.save */
async function recordSignup<D extends { account: { id: string } }>(data: D, unsafe: Pick<Unsafe, 'models' | 'clock'>) {
  const entry = new unsafe.models.AuditEntry({ kind: 'signup', accountId: data.account.id, at: unsafe.clock.now() });

  await entry.save();

  return data;
}

/** @effect mailer.send */
async function sendWelcomeEmail<D extends { account: { email: string } }>(data: D, unsafe: Pick<Unsafe, 'mailer'>) {
  await unsafe.mailer.send({ to: data.account.email, subject: 'Welcome' });

  return data;
}

function formatAccount(data: { account: Pick<AccountDoc, 'email' | 'name'> & { id: string } }) {
  return { status: 201, response: { result: data.account, success: true } };
}
