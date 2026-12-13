import type { Unsafe } from '../../infra/unsafe';

/**
 * The fallback of saveNoteOnServer: undo the optimistic state, tell the user, end the flow.
 *
 * @effect store.dispatch
 * @effect toast.show
 */
export function rollbackAndExplain<D extends object>(data: D, unsafe: Pick<Unsafe, 'store' | 'toast'>) {
  unsafe.store.dispatch({ type: 'note/rollback' });
  unsafe.toast.show('Could not save the note');
  return { ...data, $$: { done: true } };
}
