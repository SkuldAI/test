import type { Note } from '../../infra/unsafe';

/** Tidies the trigger detail onto data.note. Pure. */
export function prepareNote<D extends { detail?: Partial<Note> }>(data: D) {
  const detail = data.detail ?? {};
  const note: Note = { title: (detail.title ?? '').trim(), body: detail.body ?? '' };
  return { ...data, note };
}
