import { Flows } from '@codeinkit/flows';
import { skuldTest } from '@skuldai/test';
import { describe, expect, it } from 'vitest';

import { showSaved } from '../../../src/actions/note/showSaved';
import { fakePorts, mutating } from '../../support/fakePorts';

describe('showSaved', () => {
  it('@effect toast.show - tells the user the note is saved', async () => {
    const { store, toast, nav } = fakePorts();
    const t = skuldTest({ Flows, ports: { store, toast, nav }, flow: { id: 'note/showSaved', module: { default: [showSaved] } }, mutating });
    const data = { note: { title: 'Groceries' } };
    expect(await t.runStep('showSaved', data)).toBe(data);
    expect(toast.show).toHaveBeenCalledWith('Saved');
    expect(t.effectsOf('showSaved').map((e) => e.target)).toEqual(['store.dispatch', 'toast.show', 'nav.back']);
  });
});
