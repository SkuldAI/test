/**
 * Fake ports for the fixture server. Plain functions, no jest.fn or vi.fn: the recording
 * `unsafe` of @skuldai/test tracks the calls, so these tests run on jest and on vitest alike.
 */
import { Readable } from 'node:stream';
import { createMemoryIdempotencyStore } from '@codeinkit/flows-hoa';

import type { AccountDoc, Ports } from '../../src/infra/unsafe';

export const NOW = Date.UTC(2030, 0, 10, 12, 0, 0);

export interface FakeOptions {
  /** accounts that already exist */
  accounts?: AccountDoc[];
  /** the next mailer.send rejects */
  mailerFails?: boolean;
}

export function fakePorts(options: FakeOptions = {}) {
  const accounts: AccountDoc[] = [...(options.accounts ?? [])];
  const audit: Array<Record<string, unknown>> = [];
  const mails: Array<{ to: string; subject: string }> = [];

  class AuditEntry {
    constructor(private readonly fields: Record<string, unknown>) {}

    async save(): Promise<void> {
      audit.push({ ...this.fields });
    }
  }

  const ports: Ports = {
    log: { info: () => undefined, warn: () => undefined },
    clock: { now: () => NOW },
    mailer: {
      send: async (message) => {
        if (options.mailerFails) throw new Error('smtp is down');
        mails.push(message);
      },
    },
    idempotency: createMemoryIdempotencyStore({ now: () => NOW }),
    models: {
      Account: {
        findOne: async ({ email }) => accounts.find((a) => a.email === email) ?? null,
        create: async (fields) => {
          const account = { _id: `acc-${accounts.length + 1}`, ...fields };
          accounts.push(account);
          return account;
        },
      },
      AuditEntry,
    },
  };

  return { ports: ports as unknown as Record<string, unknown>, accounts, audit, mails };
}

/** The `req` the http trigger puts on unsafe: readBody reads the JSON body from it. */
export const fakeReq = (body?: unknown) => Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
