// Engine hello mini-map self-check follows the same tracking visibility gate as sync.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import os from 'node:os';

vi.mock('electron', () => {
  class WindowMock {
    webContents = { send: vi.fn(), on: vi.fn(), executeJavaScript: vi.fn(async () => null), isLoading: () => false, isDestroyed: () => false, getURL: () => '' };
    isDestroyed() { return false; }
    isVisible() { return true; }
    isMinimized() { return false; }
    setBounds() {}
    getBounds() { return { x: 0, y: 0, width: 800, height: 600 }; }
    setMinimumSize() {}
    setBackgroundColor() {}
    show() {}
    hide() {}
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
    screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }), getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }), getAllDisplays: () => [], getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }), screenToDipRect: (_w: unknown, r: unknown) => r },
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
import { minimapSelfCheckAllowed } from '../../electron/main/hoyolab/window/hoyolab-map-tracking';

beforeEach(() => {
  S.shuttingDown = false;
  S.hoyolabManagerMode = false;
  S.startRequested = true;
  S.hoyolabMapExplicitlyOpen = false;
  S.mapOpen = false;
  S.gameWindowMinimized = false;
  S.hoyolabMapSizePreviewUntil = 0;
  S.hoyolabMapWin = { isDestroyed: () => false } as never;
  S.persist = {
    getSettingValidated: vi.fn((key: string, fallback: unknown) => key === 'hoyolab.map_window' ? true : fallback),
  } as never;
});

describe('minimapSelfCheckAllowed', () => {
  it('requires a visible/trackable map window', () => {
    expect(minimapSelfCheckAllowed()).toBe(true);
    S.startRequested = false;
    expect(minimapSelfCheckAllowed()).toBe(false);
    S.startRequested = true;
    S.hoyolabManagerMode = true;
    expect(minimapSelfCheckAllowed()).toBe(false);
    S.hoyolabManagerMode = false;
    S.hoyolabMapWin = { isDestroyed: () => true } as never;
    expect(minimapSelfCheckAllowed()).toBe(false);
  });
});
