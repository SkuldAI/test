import type { Note, Unsafe } from '../../infra/unsafe';

/**
 * @effect server.call
 * @writes state.savedId
 */
export async function saveNoteOnServer<D extends { note: Note }>(data: D, unsafe: Pick<Unsafe, 'server' | 'state'>, ctx?: { signal?: unknown }) {
  const { note } = await unsafe.server.call('note/create_note', data.note, { signal: ctx?.signal });
  unsafe.state.savedId = note.id;
  return { ...data, note, created: true };
}
