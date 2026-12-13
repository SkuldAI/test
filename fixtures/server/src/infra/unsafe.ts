/** The ports of the fixture server, and the unsafe object every action receives. */
import type { IdempotencyStore } from '@codeinkit/flows-hoa';

export interface AccountDoc {
  _id: string;
  email: string;
  name: string;
}

export interface AuditEntryDoc {
  save(): Promise<void>;
}

export interface Ports {
  log: { info(message: string, meta?: unknown): void; warn(message: string, meta?: unknown): void };
  clock: { now(): number };
  mailer: { send(message: { to: string; subject: string }): Promise<void> };
  idempotency: IdempotencyStore;
  models: {
    Account: {
      findOne(query: { email: string }): Promise<AccountDoc | null>;
      create(fields: { email: string; name: string }): Promise<AccountDoc>;
    };
    AuditEntry: new (fields: { kind: string; accountId: string; at: number }) => AuditEntryDoc;
  };
}

export interface State {
  account?: AccountDoc;
}

export type Unsafe = Ports & { state: State; req: AsyncIterable<Uint8Array | string> };
