/** The UI ports of the fixture client. */
export interface Note {
  id?: string;
  title: string;
  body: string;
}

export interface Ports {
  store: { dispatch(action: { type: string; payload?: unknown }): void; getState(): { pending: boolean } };
  server: { call(flow: string, input: unknown, options?: { signal?: unknown }): Promise<{ note: Note }> };
  toast: { show(message: string): void };
  nav: { back(): void };
}

export type Unsafe = Ports & { state: { savedId?: string } };
