import type { Unsafe } from '../../infra/unsafe';
import { HttpError } from '../../lib/httpError';

/**
 * Stops the flow with 409 when an account already uses the email.
 *
 * @reads data.input.email
 * @throws {HttpError} 409 when the email is taken
 */
export async function ensureEmailIsFree<D extends { input: { email: string } }>(data: D, unsafe: Pick<Unsafe, 'models'>): Promise<D> {
  const existing = await unsafe.models.Account.findOne({ email: data.input.email });

  if (existing) throw new HttpError(409, 'an account with this email already exists');

  return data;
}
