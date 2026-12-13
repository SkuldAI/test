import type { Unsafe } from '../../infra/unsafe';

/** @effect store.dispatch */
export function showPending<D extends object>(data: D, unsafe: Pick<Unsafe, 'store'>): D {
  unsafe.store.dispatch({ type: 'note/pending' });
  return data;
}
