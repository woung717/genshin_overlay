// HoYoLAB map expand failure must roll back to the collapsed shell state.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import os from 'node:os';

vi.mock('electron', () => {
  class WindowMock {
    webContents = { send: vi.fn(), on: vi.fn(), executeJavaScript: vi.fn(async () => null), isLoading: () => false, isDestroyed: () => false, getURL: () => '' };
    isDestroyed() { return false; }
    isVisible() { return false; }
    setBackgroundColor() {}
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
import { resetHoyolabMapBounds, setHoyolabMapCollapsed } from '../../electron/main/hoyolab/window/hoyolab-collapse';
import { resizeHoyolabMapToWidth } from '../../electron/main/hoyolab/window/hoyolab-map-resize';

beforeEach(() => {
  S.shuttingDown = true;
  S.fixtureMode = false;
  S.hoyolabManagerMode = false;
  S.mapOpen = false;
  S.hoyolabView = null;
  S.hoyolabManagerShell = undefined;
  S.db = { prepare: vi.fn(() => ({ run: vi.fn() })) } as never;
});

describe('setHoyolabMapCollapsed expand failure', () => {
  it('restores collapsed state and returns an error when setBounds fails', () => {
    const expanded = { x: 100, y: 100, width: 640, height: 480 };
    const setBounds = vi.fn((bounds: { width: number }) => {
      if (bounds.width === expanded.width) throw new Error('setBounds failed');
    });
    const setMinimumSize = vi.fn();
    S.hoyolabMapCollapsed = true;
    S.hoyolabMapExpandedBounds = { ...expanded };
    S.hoyolabMapWin = {
      isDestroyed: () => false,
      setBounds,
      setMinimumSize,
      setBackgroundColor: vi.fn(),
    } as never;

    const result = setHoyolabMapCollapsed(false);

    expect(result).toEqual({ ok: false, collapsed: true, error: 'Error: setBounds failed' });
    expect(S.hoyolabMapCollapsed).toBe(true);
    expect(S.hoyolabMapExpandedBounds).toEqual(expanded);
    expect(setMinimumSize).toHaveBeenNthCalledWith(1, 320, 240);
    expect(setMinimumSize).toHaveBeenNthCalledWith(2, 18, 72);
    expect(setBounds).toHaveBeenCalledWith(expanded, false);
    expect(setBounds).toHaveBeenLastCalledWith({ x: 100, y: 304, width: 18, height: 72 }, false);
  });
});

describe('resetHoyolabMapBounds failures', () => {
  it('restores the collapsed shell state and reports the error when resetting bounds fails', () => {
    const expanded = { x: 100, y: 100, width: 640, height: 480 };
    let setBoundsCalls = 0;
    const setBounds = vi.fn(() => {
      setBoundsCalls += 1;
      if (setBoundsCalls === 2) throw new Error('reset bounds failed');
    });
    const setMinimumSize = vi.fn();
    const setSetting = vi.fn();
    S.hoyolabMapCollapsed = true;
    S.hoyolabMapExpandedBounds = { ...expanded };
    S.hoyolabMapWin = {
      isDestroyed: () => false,
      isVisible: () => false,
      setBounds,
      setMinimumSize,
      setBackgroundColor: vi.fn(),
    } as never;
    S.persist = { setSetting } as never;

    const result = resetHoyolabMapBounds();

    expect(result).toEqual({ ok: false, error: 'Error: reset bounds failed' });
    expect(S.hoyolabMapCollapsed).toBe(true);
    expect(S.hoyolabMapExpandedBounds).toEqual(expanded);
    expect(setSetting).not.toHaveBeenCalled();
    expect(setMinimumSize).toHaveBeenNthCalledWith(1, 320, 240);
    expect(setMinimumSize).toHaveBeenNthCalledWith(2, 18, 72);
    expect(setBounds).toHaveBeenCalledTimes(3);
    expect(setBounds).toHaveBeenLastCalledWith({ x: 100, y: 304, width: 18, height: 72 }, false);
  });

  it('does not reset bounds or persist when uncollapsing fails', () => {
    const expanded = { x: 100, y: 100, width: 640, height: 480 };
    const setBounds = vi.fn((bounds: { width: number }) => {
      if (bounds.width === expanded.width) throw new Error('expand failed');
    });
    const setSetting = vi.fn();
    S.hoyolabMapCollapsed = true;
    S.hoyolabMapExpandedBounds = { ...expanded };
    S.hoyolabMapWin = {
      isDestroyed: () => false,
      isVisible: () => false,
      setBounds,
      setMinimumSize: vi.fn(),
      setBackgroundColor: vi.fn(),
    } as never;
    S.persist = { setSetting } as never;

    const result = resetHoyolabMapBounds();

    expect(result).toEqual({ ok: false, error: 'Error: expand failed' });
    expect(S.hoyolabMapCollapsed).toBe(true);
    expect(S.hoyolabMapExpandedBounds).toEqual(expanded);
    expect(setSetting).not.toHaveBeenCalled();
    expect(setBounds).toHaveBeenCalledTimes(2);
  });
});

describe('resizeHoyolabMapToWidth failures', () => {
  it('returns an error without resizing when uncollapsing fails', () => {
    const expanded = { x: 100, y: 100, width: 640, height: 480 };
    const setBounds = vi.fn((bounds: { width: number }) => {
      if (bounds.width === expanded.width) throw new Error('expand failed');
    });
    S.hoyolabMapCollapsed = true;
    S.hoyolabMapExpandedBounds = { ...expanded };
    S.hoyolabMapWin = {
      isDestroyed: () => false,
      isVisible: () => false,
      getBounds: () => expanded,
      setBounds,
      setMinimumSize: vi.fn(),
      setBackgroundColor: vi.fn(),
    } as never;

    const result = resizeHoyolabMapToWidth(500);

    expect(result).toEqual({ ok: false, error: 'Error: expand failed' });
    expect(S.hoyolabMapCollapsed).toBe(true);
    expect(S.hoyolabMapExpandedBounds).toEqual(expanded);
    expect(setBounds).toHaveBeenCalledTimes(2);
  });

  it('restores the collapsed shell state when the resized bounds cannot be applied', () => {
    const expanded = { x: 100, y: 100, width: 640, height: 480 };
    const setBounds = vi.fn((bounds: { width: number }) => {
      if (bounds.width !== expanded.width && bounds.width !== 18) throw new Error('resize failed');
    });
    const setMinimumSize = vi.fn();
    S.hoyolabMapCollapsed = true;
    S.hoyolabMapExpandedBounds = { ...expanded };
    S.hoyolabMapWin = {
      isDestroyed: () => false,
      isVisible: () => false,
      getBounds: () => expanded,
      setBounds,
      setMinimumSize,
      setBackgroundColor: vi.fn(),
    } as never;

    const result = resizeHoyolabMapToWidth(500);

    expect(result).toEqual({ ok: false, error: 'Error: resize failed' });
    expect(S.hoyolabMapCollapsed).toBe(true);
    expect(S.hoyolabMapExpandedBounds).toEqual(expanded);
    expect(setMinimumSize).toHaveBeenNthCalledWith(1, 320, 240);
    expect(setMinimumSize).toHaveBeenNthCalledWith(2, 18, 72);
    expect(setBounds).toHaveBeenLastCalledWith({ x: 100, y: 304, width: 18, height: 72 }, false);
  });
});
