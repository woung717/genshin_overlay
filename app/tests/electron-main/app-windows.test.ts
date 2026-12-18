// Control window renderer load failures are logged instead of becoming unhandled rejections.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  log: vi.fn(),
  loadURL: vi.fn(),
  state: {
    APP_ROOT: '/app-root',
    mainWin: undefined as unknown,
    previewMonitor: undefined as unknown,
    fixtureMode: true,
    previewsEnabled: false,
    windowThumbnails: { clear: vi.fn() },
    db: { tag: 'db' },
  },
}));

vi.mock('../../electron/data/db', () => ({ log: mocks.log }));
vi.mock('../../electron/main/minimap/minimap-state-payload', () => ({ broadcastMinimapState: vi.fn() }));
vi.mock('../../electron/main/minimap/minimap-runtime-state', () => ({ minimapDataActive: vi.fn(() => false) }));
vi.mock('../../electron/main/overlay/overlay-visibility', () => ({ hideOverlay: vi.fn(), showOverlay: vi.fn() }));
vi.mock('../../electron/main-state', () => ({ S: mocks.state }));
vi.mock('electron', () => ({
  app: { focus: vi.fn() },
  BrowserWindow: class {
    webContents = {
      setWindowOpenHandler: vi.fn(),
      on: vi.fn(),
    };
    loadURL(url: string) { return mocks.loadURL(url); }
    on() {}
    show() {}
    focus() {}
    isDestroyed() { return false; }
  },
}));

import { createMainWindow } from '../../electron/main/runtime/app-windows';

interface MockWindow {
  webContents: {
    on: ReturnType<typeof vi.fn>;
    loadURL: (url: string) => Promise<void>;
  };
}

beforeEach(() => {
  mocks.log.mockReset();
  mocks.loadURL.mockReset();
  mocks.state.mainWin = undefined;
});

describe('control window load failures', () => {
  it('logs both rejected loadURL promises and did-fail-load events', async () => {
    mocks.loadURL.mockRejectedValueOnce(new Error('renderer missing'));
    createMainWindow();
    const win = mocks.state.mainWin as MockWindow;
    await Promise.resolve();
    await Promise.resolve();

    expect(mocks.log).toHaveBeenCalledWith(
      mocks.state.db,
      'error',
      'window',
      'control renderer load failed',
      expect.stringContaining('Error: renderer missing'),
    );

    const onDidFailLoad = win.webContents.on.mock.calls.find(([event]) => event === 'did-fail-load')?.[1] as
      | ((event: unknown, code: number, desc: string, url: string) => void)
      | undefined;
    expect(onDidFailLoad).toBeTypeOf('function');
    onDidFailLoad?.({}, -6, 'ERR_FILE_NOT_FOUND', 'file:///app-root/dist/renderer/index.html?window=control');

    expect(mocks.log).toHaveBeenCalledWith(
      mocks.state.db,
      'error',
      'window',
      expect.stringContaining('control renderer load failed code=-6 desc=ERR_FILE_NOT_FOUND'),
    );
  });
});
