// overlay:state broadcasts the same canonical input snapshot returned by inputSnapshot().
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  broadcast: vi.fn(),
  state: {
    overlayVisible: true,
    clickMode: false,
    overlayChordMask: 2,
    modifierState: 2,
    receiving: false,
    overlayActivationProtection: { ok: true },
    lastModifierAt: 0,
    inputElevation: { self: true, game: null },
    lastInputBroadcast: '',
    fixtureMode: false,
  },
}));

vi.mock('electron', () => ({ screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }) } }));
vi.mock('../../electron/main-state', () => ({ S: mocks.state }));
vi.mock('../../electron/data/db', () => ({ log: vi.fn() }));
vi.mock('../../electron/main/overlay/broadcast', () => ({ broadcast: mocks.broadcast }));
vi.mock('../../electron/main/minimap/minimap-runtime-state', () => ({
  isMinimapInputMode: () => false,
  minimapCursorOverMarker: vi.fn(),
}));

import { broadcastInputState, inputSnapshot } from '../../electron/main/overlay/overlay-input';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.state.overlayVisible = true;
  mocks.state.clickMode = false;
  mocks.state.overlayChordMask = 2;
  mocks.state.modifierState = 2;
  mocks.state.receiving = false;
  mocks.state.overlayActivationProtection = { ok: true };
  mocks.state.lastModifierAt = 0;
  mocks.state.inputElevation = { self: true, game: null };
  mocks.state.lastInputBroadcast = '';
});

describe('canonical overlay input snapshot', () => {
  it('includes armed and broadcasts the exact snapshot shape', () => {
    mocks.state.lastModifierAt = Date.now();
    const snap = inputSnapshot();
    expect(snap).toEqual({
      armed: true,
      clickChord: 'Shift',
      clickChordMask: 2,
      state: 2,
      healthy: true,
      receiving: false,
      clickMode: false,
      mode: 'map',
      protection: { ok: true },
      elevation: { self: true, game: null },
    });
    expect(snap).not.toHaveProperty('chord');
    expect(snap).not.toHaveProperty('protectionOk');

    broadcastInputState(true);
    expect(mocks.broadcast).toHaveBeenCalledTimes(1);
    expect(mocks.broadcast).toHaveBeenCalledWith('overlay:state', snap);
    expect(mocks.state.lastInputBroadcast).toBe(JSON.stringify(snap));

    broadcastInputState(false);
    expect(mocks.broadcast).toHaveBeenCalledTimes(1);
  });
});
