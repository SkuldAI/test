import { Flows } from '@codeinkit/flows';
import { skuldTest } from '@skuldai/test';
import { describe, expect, it } from 'vitest';

import * as submitNote from '../../../src/flows/note/submit_note';
import { fakePorts, mutating } from '../../support/fakePorts';

const DETAIL = { detail: { title: '  Groceries ', body: 'Oat milk' } };

function setup() {
  const ports = fakePorts();
  const t = skuldTest({ Flows, ports, flow: { id: 'note/submit_note', module: submitNote }, mutating });
  return { t, ports };
}

describe('prepareNote', () => {
  it('trims the title onto data.note', async () => {
    const { t } = setup();
    const out = await t.runStep('prepareNote', DETAIL);
    expect(out.note).toEqual({ title: 'Groceries', body: 'Oat milk' });
    expect(t.effects()).toEqual([]);
  });
});

describe('showPending', () => {
  it('@effect store.dispatch - marks the store busy', async () => {
    const { t, ports } = setup();
    await t.runStep('showPending', {});
    t.expectEffects([{ target: 'store.dispatch', access: 'write' }]);
    expect(ports.store.getState().pending).toBe(true);
  });
});

describe('saveNoteOnServer', () => {
  it('@effect server.call - saves the prepared note once', async () => {
    const { t, ports } = setup();
    const before = await t.runUntil('saveNoteOnServer', DETAIL);
    t.reset();
    const out = await t.runStep('saveNoteOnServer', before.data);
    expect(out.created).toBe(true);
    t.expectEffects([
      { target: 'server.call', access: 'write' },
      { target: 'state.savedId', access: 'write' },
    ]);
    expect(ports.server.call).toHaveBeenCalledTimes(1);
  });

  it('falls back to rollbackAndExplain and ends the flow when the server fails', async () => {
    const { t, ports } = setup();
    ports.server.call.mockRejectedValueOnce(new Error('offline'));
    const after = await t.runThrough('saveNoteOnServer', DETAIL);
    expect(after.data.$$).toEqual({ done: true });
    expect(t.effectsOf('saveNoteOnServer').map((e) => `${e.target} ${e.outcome}`)).toEqual([
      'server.call threw',
      'store.dispatch ok',
      'toast.show ok',
    ]);
    expect(t.effectsOf('saveNoteOnServer')[0]?.hoa).toEqual(['withFallback', 'withTimeout']);
  });
});

describe('showSaved', () => {
  it('@effect nav.back - confirms and goes back to the list', async () => {
    const { t } = setup();
    await t.runStep('showSaved', {});
    t.expectEffects([
      { target: 'store.dispatch', access: 'write' },
      { target: 'toast.show', access: 'write' },
      { target: 'nav.back', access: 'write' },
    ]);
  });
});

describe('note/submit_note', () => {
  it('declares the dom trigger', () => {
    expect(submitNote.triggers).toEqual([{ type: 'dom', event: 'note.submit', concurrency: 'drop' }]);
  });

  it('saves the note, confirms and goes back', async () => {
    const { t } = setup();
    const out = await t.runFlow(DETAIL);
    expect(out.note).toEqual({ id: 'n1', title: 'Groceries', body: 'Oat milk' });
    expect(t.effects().map((e) => `${e.action}: ${e.target}`)).toEqual([
      'showPending: store.dispatch',
      'saveNoteOnServer: server.call',
      'saveNoteOnServer: state.savedId',
      'showSaved: store.dispatch',
      'showSaved: toast.show',
      'showSaved: nav.back',
    ]);
  });
});

describe('note/submit_note: errors', () => {
  it('rolls back and never shows "Saved" when the server fails', async () => {
    const { t, ports } = setup();
    ports.server.call.mockRejectedValueOnce(new Error('offline'));
    const out = await t.runFlow(DETAIL);
    expect(out.$$).toEqual({ done: true });
    expect(t.effectsOf('showSaved')).toEqual([]);
    expect(ports.toast.show).toHaveBeenCalledWith('Could not save the note');
  });
});
