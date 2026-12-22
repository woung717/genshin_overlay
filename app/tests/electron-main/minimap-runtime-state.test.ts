// 미니맵 표시/입력 상태 판정 순수 규칙 테스트.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import os from 'node:os';

vi.mock('electron', () => {
  class WindowMock {
    webContents = { send: vi.fn(), on: vi.fn(), executeJavaScript: vi.fn(async () => null), isLoading: () => false, isDestroyed: () => false, getURL: () => '' };
    isDestroyed() { return false; }
    isVisible() { return true; }
    isMinimized() { return false; }
    isFocusable() { return true; }
    setFocusable() {}
    setMovable() {}
    setIgnoreMouseEvents() {}
    setBounds() {}
    getBounds() { return { x: 0, y: 0, width: 800, height: 600 }; }
    setMinimumSize() {}
    setBackgroundColor() {}
    show() {}
    hide() {}
    focus() {}
    blur() {}
    destroy() {}
    on() {}
    once() {}
    loadURL() { return Promise.resolve(); }
  }
  return {
    app: {
      whenReady: () => new Promise(() => undefined),
      setPath: vi.fn(), requestSingleInstanceLock: vi.fn(() => true),
      on: vi.fn(), quit: vi.fn(), isPackaged: false, getVersion: () => '0.1.0',
      getPath: () => os.tmpdir(), commandLine: { appendSwitch: vi.fn() },
    },
    BaseWindow: WindowMock, BrowserWindow: WindowMock, WebContentsView: WindowMock,
    Tray: class { setToolTip() {} setContextMenu() {} destroy() {} on() {} },
    Menu: { buildFromTemplate: vi.fn(() => ({})), setApplicationMenu: vi.fn() },
    screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }), getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 800, height: 600 } }), getAllDisplays: () => [], getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 800, height: 600 } }), screenToDipRect: (_w: unknown, r: unknown) => r },
    ipcMain: { handle: vi.fn(), on: vi.fn(), removeHandler: vi.fn() },
    globalShortcut: { register: vi.fn(() => true), unregister: vi.fn(), unregisterAll: vi.fn() },
    shell: { openExternal: vi.fn() },
    dialog: { showMessageBox: vi.fn(), showOpenDialog: vi.fn(), showSaveDialog: vi.fn() },
    nativeImage: { createFromBitmap: vi.fn(() => ({ toJPEG: () => Buffer.from([]) })) },
    desktopCapturer: { getSources: vi.fn(async () => []) },
    systemPreferences: { getMediaAccessStatus: vi.fn(() => 'granted') },
    contextBridge: { exposeInMainWorld: vi.fn() },
    ipcRenderer: { on: vi.fn(), send: vi.fn(), invoke: vi.fn(), removeListener: vi.fn() },
  };

});

import { S } from '../../electron/main-state';
import {
  isMinimapInputMode,
  minimapCursorOverMarker,
  minimapDataActive,
  minimapRosterMarkerVisible,
  minimapSettings,
} from '../../electron/main/minimap/minimap-runtime-state';
import { applyMinimapCalibration, applyMinimapResync } from '../../electron/main/minimap/minimap-settings-apply';
import type { MinimapMessage } from '../../electron/data/protocol/protocol';

const circleDip = { x: 100, y: 100, radius: 150 };

beforeEach(() => {
  S.startRequested = true;
  S.mapOpen = false;
  S.minimapCloseVerifyPending = false;
  S.gameWindowActive = true;
  S.overlayVisible = true;
  S.gameWindowReady = true;
  S.minimapVisible = true;
  S.minimapLost = false;
  S.minimapAnchor = { mapId: 2, floor: null, x: 100, y: 100 };
  S.minimapTrack = { dx: 0, dy: 0 };
  S.minimapCircleDip = circleDip;
  S.minimapRosterShift = { x: 0, y: 0 };
  S.minimapRoster = {
    mapId: 2, floor: null, scale: 1, circle: { x: 0, y: 0, radius: 200 }, circleDip,
    gameScale: { x: 1, y: 1 }, origin: { x: 100, y: 100 }, markers: [{ map_id: 2, point_id: 1, label_id: 1, atlas_x: 100, atlas_y: 100, x: 100, y: 100, collected: false, favorite: false }],
    markerSize: 1, half: 16, hitHalf: 12, signature: 'sig', builtAt: 1,
  };
  S.minimapSettingsCache = { enabled: true, auto: true, dynamicScale: false, placeCache: false, fps: 20, scaleByMap: {} };
});

describe('minimap runtime state predicates', () => {
  it('treats minimap mode as active only when data is active and game window is active', () => {
    expect(minimapDataActive()).toBe(true);
    expect(isMinimapInputMode()).toBe(true);
    S.gameWindowActive = false;
    expect(isMinimapInputMode()).toBe(false);
    S.minimapCloseVerifyPending = true;
    expect(minimapDataActive()).toBe(false);
  });

  it('filters markers against the minimap circle and shift', () => {
    const roster = S.minimapRoster;
    if (!roster) throw new Error('roster missing');
    const near = { map_id: 2, point_id: 1, label_id: 1, atlas_x: 100, atlas_y: 100, x: 100, y: 100, collected: false, favorite: false };
    const far = { ...near, point_id: 2, x: 500, y: 500 };
    expect(minimapRosterMarkerVisible(roster, near)).toBe(true);
    expect(minimapRosterMarkerVisible(roster, far)).toBe(false);
    expect(minimapCursorOverMarker({ x: 103, y: 100 })).toBe(true);
    expect(minimapCursorOverMarker({ x: 500, y: 500 })).toBe(false);
  });

  it('uses shared minimap defaults when no setting is cached', () => {
    S.minimapSettingsCache = null;
    S.persist = {
      getSetting: vi.fn(() => ({ enabled: true, auto: true, scaleByMap: { '2': 0.75 } })),
      getSettingValidated: vi.fn((_key: string, _fallback: unknown, guard: (value: unknown) => boolean) => {
        const raw = { enabled: true, auto: true, scaleByMap: { '2': 0.75 } };
        return guard(raw) ? raw : _fallback;
      }),
    } as never;
    expect(minimapSettings()).toMatchObject({ enabled: true, auto: true, dynamicScale: true, fps: 20, scaleByMap: { '2': 0.75 } });
  });

  it('ignores a stored auto=false and always enables automatic scale matching', () => {
    S.minimapSettingsCache = null;
    S.persist = {
      getSettingValidated: vi.fn((_key: string, fallback: unknown, guard: (value: unknown) => boolean) => {
        const raw = { enabled: true, auto: false, scaleByMap: {} };
        return guard(raw) ? raw : fallback;
      }),
    } as never;
    expect(minimapSettings().auto).toBe(true);
  });

  it('clamps persisted minimap fps to the 20..60 range', () => {
    for (const [stored, expected] of [[99, 60], [5, 20], [45, 45]] as const) {
      S.minimapSettingsCache = null;
      S.persist = {
        getSettingValidated: vi.fn((_key: string, fallback: unknown, guard: (value: unknown) => boolean) => {
          const raw = { enabled: true, auto: true, fps: stored, scaleByMap: {} };
          return guard(raw) ? raw : fallback;
        }),
      } as never;
      expect(minimapSettings().fps).toBe(expected);
    }
  });
});

describe('minimap resync automatic correction', () => {
  it('applies resync even when a legacy settings cache says auto is false', () => {
    const resync = {
      id: 1, session: 2, map_id: 2, floor_id: null,
      x: 500, y: 600, scale: 0.5, shift: [3, -4] as [number, number],
      inliers: 20, score: 0.9,
    };
    const msg: MinimapMessage = {
      v: 2, type: 'engine.minimap', seq: 1, visible: true, lost: false,
      circle: { x: 0, y: 0, radius: 10 }, dx: 0, dy: 0, session: 2,
    };
    S.minimapAnchor = { mapId: 2, floor: null, x: 100, y: 100 };
    S.minimapTrack = { dx: 10, dy: 20 };
    S.minimapAutoStatus = { state: 'manual' };
    S.minimapSession = 2;
    S.minimapSettingsCache = { ...(S.minimapSettingsCache ?? minimapSettings()), auto: false };
    S.db = { prepare: vi.fn(() => ({ run: vi.fn() })) } as never;
    S.candidateCache = { clear: vi.fn() } as never;
    S.minimapRoster = null;

    expect(applyMinimapResync(resync, msg)).toBe(true);
    expect(S.minimapAnchor).toEqual({ mapId: 2, floor: null, x: 500, y: 600 });
    expect(S.minimapTrack).toEqual({ dx: 0, dy: 0 });
    expect(S.minimapAutoStatus?.state).toBe('applied');
  });
});

describe('minimap calibration validation', () => {
  it('rejects automatic calibration with non-positive map ids', () => {
    S.minimapSettingsCache = { ...(S.minimapSettingsCache ?? minimapSettings()), auto: true };
    S.mapOpen = false;
    S.db = { prepare: vi.fn(() => ({ run: vi.fn() })) } as never;
    const calibration = {
      ok: true, scale: 1, anchor_x: 10, anchor_y: 20, inliers: 10, score: 0.9,
      rotation: 0, dx: 0, dy: 0, map_id: 2, floor_id: null,
    } as NonNullable<MinimapMessage['calibration']>;
    for (const mapId of [0, -2]) {
      expect(applyMinimapCalibration({ ...calibration, map_id: mapId })).toBe(false);
    }
  });
});
