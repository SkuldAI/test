/** A CommonJS test file: ts-jest compiles these imports to require() calls. */
import { Flows } from '@codeinkit/flows';
import { VERSION, covers, skuldTest } from '@skuldai/test';

import * as ping from '../../../src/flows/ping/ping';

const setup = () => skuldTest({
  Flows,
  ports: { clock: { now: () => 1000 }, pings: { save: async () => undefined } },
  flow: { id: 'ping/ping', module: ping },
});

describe('stampPing', () => {
  it('puts the time on data.at', async () => {
    const t = setup();
    expect(await t.runStep('stampPing', {})).toEqual({ at: 1000 });
    expect(t.effects().map((e) => e.wrapper)).toEqual([undefined]);
  });
});

describe('storePing', () => {
  it('@effect pings.save - stores the ping once', async () => {
    const t = setup();
    await t.runStep('storePing', { at: 1000 });
    t.expectEffects([{ target: 'pings.save', access: 'write', wrapper: null }]);
    // the retry wrapper reads the clock itself, for its attempt report
    expect(t.effects().filter((e) => e.target === 'clock.now').map((e) => e.wrapper)).toEqual(['withRetry', 'withRetry']);
  });
});

describe('ping/ping', () => {
  it('runs on the engine, loaded with require()', covers('@writes data.at', async () => {
    const t = setup();
    expect((await t.runFlow({})).at).toBe(1000);
    expect(typeof require).toBe('function');
    expect(VERSION).toBe(require('@skuldai/test/package.json').version);
    // the "require" condition of the exports map: the CommonJS build
    expect(require.resolve('@skuldai/test').split(/[\\/]/).slice(-3).join('/')).toBe('dist/cjs/index.js');
  }));
});
