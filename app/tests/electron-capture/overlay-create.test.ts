// Overlay creation: activation-protection retry cap and renderer load failure handling.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import os from 'node:os';

const protectOverlayActivation = vi.hoisted(() => vi.fn());
const loadUrlMock = vi.hoisted(() => vi.fn());
const logRun = vi.hoisted(() => vi.fn());

vi.mock('electron', () => {
  class WindowMock {
    webContents = {
      send: vi.fn(), on: vi.fn(), executeJavaScript: vi.fn(async () => null),
      setWindowOpenHandler: vi.fn(), isLoading: () => false, isDestroyed: () => false, getURL: () => '',
    };
    isDestroyed() { return false; }
    isVisible() { return false; }
    isMinimized() { return false; }
    isFocusable() { return true; }
    setFocusable() {}
    setMovable() {}
    setIgnoreMouseEvents() {}
    setAlwaysOnTop() {}
    setContentProtection() {}
    setVisibleOnAllWorkspaces() {}
    setHiddenInMissionControl() {}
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
    loadURL(url: string) { return loadUrlMock(url); }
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
    screen: {
      getCursorScreenPoint: () => ({ x: 0, y: 0 }),
      getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
      getAllDisplays: () => [],
      getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
      screenToDipRect: (_w: unknown, r: unknown) => r,
    },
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

vi.mock('../../electron/capture/overlay-window', () => ({
  overlayWindowOptions: vi.fn(() => ({})),
  protectOverlayActivation,
}));
vi.mock('../../electron/main/overlay/overlay-input', () => ({
  broadcastInputState: vi.fn(),
  updateInput: vi.fn(),
}));
vi.mock('../../electron/main/overlay/overlay-input-targets', () => ({
  handleOverlayIpcMessage: vi.fn(),
}));
vi.mock('../../electron/main/overlay/overlay-settings', () => ({
  captureOverlayEnabled: vi.fn(() => false),
}));
vi.mock('../../electron/main/runtime/app-windows', () => ({
  asRendererUrl: vi.fn(() => 'file:///renderer/index.html'),
}));

import { S } from '../../electron/main-state';
import { applyOverlayProtection, createOverlay } from '../../electron/main/overlay/overlay-create';

const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');

async function flushPromises(): Promise<void> {
  for (let i = 0; i < 4; i++) await Promise.resolve();
}

beforeEach(() => {
  S.shuttingDown = false;
  logRun.mockReset();
  S.db = { prepare: vi.fn(() => ({ run: logRun })) } as never;
  S.overlay = { isDestroyed: () => false } as never;
  S.overlayActivationProtection = { ok: false };
  protectOverlayActivation.mockReset();
  loadUrlMock.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  if (originalPlatform) Object.defineProperty(process, 'platform', originalPlatform);
});

describe('overlay activation protection retries', () => {
  it('stops after three total attempts on Windows', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    vi.useFakeTimers();
    protectOverlayActivation.mockResolvedValue({ ok: false, error: 'blocked' });

    applyOverlayProtection(0);
    await flushPromises();
    expect(protectOverlayActivation).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1000);
    await flushPromises();
    expect(protectOverlayActivation).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(2000);
    await flushPromises();
    expect(protectOverlayActivation).toHaveBeenCalledTimes(3);
    expect(S.overlayActivationProtection).toEqual({ ok: true, error: 'blocked' });

    await vi.advanceTimersByTimeAsync(10000);
    await flushPromises();
    expect(protectOverlayActivation).toHaveBeenCalledTimes(3);
  });
});

describe('overlay renderer load failure', () => {
  it('catches a rejected loadURL promise and logs it to app_log', async () => {
    protectOverlayActivation.mockResolvedValue({ ok: true });
    loadUrlMock.mockRejectedValueOnce(new Error('renderer missing'));
    createOverlay();
    await flushPromises();
    expect(loadUrlMock).toHaveBeenCalledWith('file:///renderer/index.html?window=overlay');
    expect(logRun).toHaveBeenCalledWith(
      expect.any(Number),
      'error',
      'overlay',
      'renderer loadURL 실패',
      expect.stringContaining('renderer missing'),
    );
  });
});
