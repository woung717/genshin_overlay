// Overlay input target IPC sanitization must tolerate malformed payloads.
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
import { handleOverlayIpcMessage } from '../../electron/main/overlay/overlay-input-targets';
import { mapMarkerHitRegistered, markerHitRegistered } from '../../electron/main/markers/marker-hit-registration';

const displayedMarker = (over: Partial<{ map_id: number; point_id: number; label_id: number; x: number; y: number }> = {}) => ({
  map_id: 2, point_id: 7, label_id: 2, x: 200, y: 100, collected: false, favorite: false, ...over,
});

beforeEach(() => {
  S.shuttingDown = true;
  S.engineHandleRef = null;
  S.inputTargets = [];
  S.registeredMarkerKeys = new Set();
  S.overlayOcclusions = [];
  S.occlusionSignature = '';
  S.mapLocated = false;
  S.latestLocation = null;
  S.currentMarkers = [];
  S.markerZoomScale = 1;
  S.minimapRoster = null;
  S.gameWindowActive = false;
  S.overlayVisible = false;
  S.mapOpen = true;
  S.persist = {
    getSettingValidated: vi.fn((_key: string, fallback: unknown) => ({ ...(fallback as object), markerSize: 1 })),
  } as never;
});

describe('overlay input target sanitization', () => {
  it('ignores malformed top-level payloads and non-numeric rect fields', () => {
    expect(() => handleOverlayIpcMessage('overlay:input_targets', [null])).not.toThrow();
    expect(() => handleOverlayIpcMessage('overlay:input_targets', ['bad'])).not.toThrow();
    expect(S.inputTargets).toEqual([]);

    handleOverlayIpcMessage('overlay:input_targets', [{
      rects: [
        null,
        { x: 1, y: 2, width: '5', height: '5' },
        { x: 1, y: 2, width: 3, height: 4 },
        { x: Number.NaN, y: 2, width: 3, height: 4 },
      ],
    }]);
    expect(S.inputTargets).toEqual([{ x: 1, y: 2, width: 3, height: 4 }]);
  });

  it('sanitizes occlusion rows and marker keys without throwing on bad elements', () => {
    handleOverlayIpcMessage('overlay:input_targets', [{
      rects: [{ x: 0, y: 0, width: 10, height: 10 }],
      occlusions: [
        null,
        { x: -1, y: 0, width: 0.5, height: 0.5 },
        { x: 'bad', y: 0, width: 0.5, height: 0.5 },
        { x: 0, y: 0, width: 0.5, height: 0.5 },
      ],
      markerKeys: ['2:1', 7, null],
    }]);
    expect(S.overlayOcclusions).toEqual([{ x: 0, y: 0, width: 0.5, height: 0.5 }]);
    expect(S.registeredMarkerKeys).toEqual(new Set(['2:1']));
    expect(S.inputTargets).toEqual([{ x: 0, y: 0, width: 10, height: 10 }]);
  });
});

describe('geometric map marker hit registration', () => {
  it('validates against S.currentMarkers without DOM-published marker keys', () => {
    const marker = displayedMarker();
    S.currentMarkers = [marker];
    S.registeredMarkerKeys = new Set(); // 렌더러 publish 키 없이도 표시 목록+기하로 유효
    expect(markerHitRegistered('2:7')).toBe(true);
    expect(mapMarkerHitRegistered('2:7')).toBe(true);

    // 오래된/임의의 publish 키만으로는 등록되지 않는다.
    S.registeredMarkerKeys = new Set(['2:7', '2:999']);
    S.currentMarkers = [];
    expect(markerHitRegistered('2:7')).toBe(false);
    expect(mapMarkerHitRegistered('2:999')).toBe(false);
  });

  it('rejects markers excluded from the displayed list (panel/HUD occlusion/offscreen)', () => {
    S.registeredMarkerKeys = new Set(['2:7']);
    S.currentMarkers = []; // 패널 가림/화면밖으로 pushMarkers가 제외한 상태
    expect(markerHitRegistered('2:7')).toBe(false);
  });

  it('rejects markers without finite hit-box geometry', () => {
    S.currentMarkers = [displayedMarker({ x: Number.NaN })];
    expect(markerHitRegistered('2:7')).toBe(false);
    S.currentMarkers = [displayedMarker({ y: Number.POSITIVE_INFINITY })];
    expect(markerHitRegistered('2:7')).toBe(false);
    S.currentMarkers = [displayedMarker()];
    expect(markerHitRegistered('2:7')).toBe(true);
    expect(markerHitRegistered('bad-key')).toBe(false);
  });
});
