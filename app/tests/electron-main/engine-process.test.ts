// Engine process exit must close the EngineClient reconnect loop and clear state.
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
import { handleEngineProcessExit } from '../../electron/main/runtime/engine/engine-process';

beforeEach(() => {
  S.shuttingDown = true;
  S.persist = {
    getSetting: vi.fn((_key: string, fallback: unknown) => fallback),
    getSettingValidated: vi.fn((_key: string, fallback: unknown) => fallback),
    markerCountByMap: vi.fn(() => 0),
    getCollected: vi.fn(() => new Set()),
    getLabelFilters: vi.fn(() => new Map()),
  } as never;
  S.db = { prepare: vi.fn(() => ({ run: vi.fn() })) } as never;
});

describe('handleEngineProcessExit', () => {
  it('closes the EngineClient so reconnect timers cannot outlive the process', () => {
    const close = vi.fn();
    S.engineHandleRef = { client: { close }, child: { kill: vi.fn() } } as never;
    S.engineState = 'tracking';
    S.gameWindowReady = true;
    S.gameWindowVisible = true;
    S.gameWindowActive = true;
    S.gameWindowMinimized = true;

    handleEngineProcessExit(7);

    expect(close).toHaveBeenCalledTimes(1);
    expect(S.engineHandleRef).toBeNull();
    expect(S.engineState).toBe('failed');
    expect(S.engineDetail).toContain('code=7');
    expect(S.gameWindowReady).toBe(false);
    expect(S.gameWindowVisible).toBe(false);
    expect(S.gameWindowActive).toBe(false);
    expect(S.gameWindowMinimized).toBe(false);
  });
});
