/**
 * PING/PING
 *
 * ACTIONS:
 *   - stampPing    put the time of the ping on data.at
 *   - storePing    store the ping, retried once (the store is idempotent)
 */
import { withRetry } from '@codeinkit/flows-hoa';
import type { Action } from '@codeinkit/flows';

interface PingUnsafe {
  clock: { now(): number };
  pings: { save(ping: { at: number }): Promise<void> };
}

export default [
  stampPing,
  withRetry(storePing as Action, { maxAttempts: 2, backoffMs: 1, jitter: false, idempotent: true }),
];

/** @writes data.at */
function stampPing<D extends object>(data: D, unsafe: Pick<PingUnsafe, 'clock'>) {
  return { ...data, at: unsafe.clock.now() };
}

/** @effect pings.save */
async function storePing<D extends { at: number }>(data: D, unsafe: Pick<PingUnsafe, 'pings'>) {
  await unsafe.pings.save({ at: data.at });

  return data;
}
