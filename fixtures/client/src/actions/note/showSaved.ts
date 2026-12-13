import type { Unsafe } from '../../infra/unsafe';

/**
 * @effect store.dispatch
 * @effect toast.show
 * @effect nav.back
 */
export function showSaved<D extends object>(data: D, unsafe: Pick<Unsafe, 'store' | 'toast' | 'nav'>): D {
  unsafe.store.dispatch({ type: 'note/saved' });
  unsafe.toast.show('Saved');
  unsafe.nav.back();
  return data;
}
