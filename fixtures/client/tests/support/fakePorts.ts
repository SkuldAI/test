/** Fake UI ports. `vi.fn()` fakes work under the recording unsafe like any other function. */
import { vi } from 'vitest';

import type { Note } from '../../src/infra/unsafe';

export function fakePorts() {
  const state = { pending: false };

  return {
    store: {
      dispatch: vi.fn((action: { type: string }) => { state.pending = action.type === 'note/pending'; }),
      getState: vi.fn(() => state),
    },
    server: { call: vi.fn(async (_flow: string, note: Note) => ({ note: { ...note, id: 'n1' } })) },
    toast: { show: vi.fn() },
    nav: { back: vi.fn() },
  };
}

/** UI ports use their own verbs, so the write methods are named per port. */
export const mutating = {
  store: ['dispatch'],
  server: ['call'],
  toast: ['show'],
  nav: ['back'],
};
