// IPC 입력 검증이 상태를 오염시키지 않는지 확인한다.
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
import { buildCaptureInputHandlers } from '../../electron/main/ipc/ipc-handlers-capture';
import { buildMarkerCalibrationHandlers } from '../../electron/main/ipc/ipc-handlers-markers';
import { buildMinimapSettingsHandlers } from '../../electron/main/ipc/ipc-handlers-minimap-settings';

const captureHandlers = buildCaptureInputHandlers();
const markerHandlers = buildMarkerCalibrationHandlers();
const minimapHandlers = buildMinimapSettingsHandlers();
const invoke = (handlers: Record<string, (payload: unknown, sender?: Electron.WebContents) => unknown>, channel: string, payload: unknown): unknown =>
  handlers[channel](payload);

beforeEach(() => {
  S.shuttingDown = true;
  S.manualMapId = 2;
  S.manualFloor = 3;
  S.engineHandleRef = null;
  S.persist = {
    getSetting: vi.fn((key: string, fallback: unknown) => fallback),
    setSetting: vi.fn(),
    calibrationSummary: vi.fn(() => ({ pairs: 0, maps: [] })),
    calibrationPairs: vi.fn(() => []),
    markerCountByMap: vi.fn(() => 0),
    getLabelFilters: vi.fn(() => new Map()),
    getCollected: vi.fn(() => new Set()),
    profileId: 'default-local',
  } as never;
  S.markerTotals = new Map();
});

describe('manual layer IPC validation', () => {
  it('rejects undefined/empty/non-numeric floor and map values without mutating selection', () => {
    for (const invalid of [undefined, '', 'abc', Number.NaN, 1.5, 0, -1]) {
      const floorResult = invoke(markerHandlers, 'floor:set', invalid) as { ok?: boolean; error?: string };
      expect(floorResult.ok).toBe(false);
      expect(floorResult.error).toBeTruthy();
      expect(S.manualFloor).toBe(3);
      const mapResult = invoke(markerHandlers, 'map:select', invalid) as { ok?: boolean; error?: string };
      expect(mapResult.ok).toBe(false);
      expect(S.manualMapId).toBe(2);
    }
  });

  it('accepts valid positive layer ids and null clears', () => {
    expect(invoke(markerHandlers, 'floor:set', 5)).toBe(true);
    expect(S.manualFloor).toBe(5);
    expect(invoke(markerHandlers, 'floor:set', null)).toBe(true);
    expect(S.manualFloor).toBeNull();
    expect(invoke(markerHandlers, 'map:select', 7)).toBe(true);
    expect(S.manualMapId).toBe(7);
  });
});

describe('recognition layer validation', () => {
  it('does not mutate manual selection when floor validation fails', () => {
    const result = invoke(captureHandlers, 'recognition:layer', { mode: 'floor', map_id: 9, floor_id: null }) as { error?: string };
    expect(result.error).toBe('층을 선택하세요');
    expect(S.manualMapId).toBe(2);
    expect(S.manualFloor).toBe(3);
  });
});

describe('minimap settings validation', () => {
  it('rejects non-numeric scale values before range coercion', () => {
    const result = invoke(minimapHandlers, 'minimap:settings', { scale: 'abc' }) as { error?: string };
    expect(result.error).toContain('숫자');
    expect(S.persist.setSetting).not.toHaveBeenCalled();
  });
});
