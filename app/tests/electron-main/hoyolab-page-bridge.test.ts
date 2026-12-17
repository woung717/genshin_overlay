// HoYoLAB 페이지 브리지 주입은 허용된 지도 페이지 URL에서만 수행한다.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import os from 'node:os';

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => os.tmpdir(), getVersion: () => '0.1.0', commandLine: { appendSwitch: vi.fn() }, on: vi.fn(), quit: vi.fn(), setPath: vi.fn(), whenReady: () => new Promise(() => undefined), requestSingleInstanceLock: () => true },
  BaseWindow: class {}, BrowserWindow: class {}, WebContentsView: class {}, Tray: class {}, Menu: {}, screen: {}, ipcMain: { on: vi.fn(), handle: vi.fn() }, globalShortcut: {}, shell: {}, dialog: {}, nativeImage: {}, desktopCapturer: {}, systemPreferences: { getMediaAccessStatus: () => 'granted' }, contextBridge: {}, ipcRenderer: {},
}));

import { S } from '../../electron/main-state';
import { ensureHoyolabPageBridge } from '../../electron/main/hoyolab/hoyolab-page-bridge';

const EVIL_URL = 'https://evil.example/ys/app/interactive-map/index.html';
const ALLOWED_URL = 'https://act.hoyolab.com/ys/app/interactive-map/index.html';

function setView(url: string) {
  const executeJavaScript = vi.fn(async () => true);
  const send = vi.fn();
  S.hoyolabView = {
    webContents: {
      isDestroyed: () => false,
      isLoading: () => false,
      getURL: () => url,
      executeJavaScript,
      send,
    },
  } as never;
  return { executeJavaScript, send };
}

beforeEach(() => {
  S.hoyolabMapBridgeReady = false;
  S.hoyolabMapCollapsed = false;
  S.hoyolabManagerMode = false;
});

describe('ensureHoyolabPageBridge URL allowlist', () => {
  it('does not execute bridge scripts on a disallowed URL', async () => {
    const { executeJavaScript } = setView(EVIL_URL);
    expect(await ensureHoyolabPageBridge()).toBe(false);
    expect(executeJavaScript).not.toHaveBeenCalled();
    expect(S.hoyolabMapBridgeReady).toBe(false);
  });

  it('injects the bridge on an allowed HoYoLAB map URL', async () => {
    const { executeJavaScript } = setView(ALLOWED_URL);
    expect(await ensureHoyolabPageBridge()).toBe(true);
    expect(executeJavaScript).toHaveBeenCalled();
    expect(S.hoyolabMapBridgeReady).toBe(true);
  });
});
