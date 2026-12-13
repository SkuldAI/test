/**
 * NOTE/SUBMIT_NOTE (UI flow)
 *
 * DOM  flows:note.submit
 *
 * ACTIONS:
 *   - prepareNote        tidy the detail onto data.note
 *   - showPending        store: busy
 *   - saveNoteOnServer   server flow note/create_note (timeout 8 s; on an error:
 *                        rollbackAndExplain, which ends the flow)
 *   - showSaved          store, toast, back to the list
 */
import { withFallback, withTimeout } from '@codeinkit/flows-hoa';
import type { Action } from '@codeinkit/flows';

import { prepareNote } from '../../actions/note/prepareNote';
import { rollbackAndExplain } from '../../actions/note/rollbackAndExplain';
import { saveNoteOnServer } from '../../actions/note/saveNoteOnServer';
import { showPending } from '../../actions/note/showPending';
import { showSaved } from '../../actions/note/showSaved';

export const triggers = [{ type: 'dom', event: 'note.submit', concurrency: 'drop' }];

export default [
  prepareNote,
  showPending,
  withFallback(withTimeout(saveNoteOnServer as Action, { ms: 8000 }), rollbackAndExplain as Action),
  showSaved,
];
