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
  S.minimapSettingsCache = { enabled: true, auto: true, dynamicScale: false, placeCache: false, scaleByMap: {} };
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
    } as never;
    expect(minimapSettings()).toMatchObject({ enabled: true, auto: true, dynamicScale: true, scaleByMap: { '2': 0.75 } });
  });
});
