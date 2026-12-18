// HoYoLAB 페이지 브리지 주입은 허용된 지도 페이지 URL에서만 수행한다.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import os from 'node:os';

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => os.tmpdir(), getVersion: () => '0.1.0', commandLine: { appendSwitch: vi.fn() }, on: vi.fn(), quit: vi.fn(), setPath: vi.fn(), whenReady: () => new Promise(() => undefined), requestSingleInstanceLock: () => true },
  BaseWindow: class {}, BrowserWindow: class {}, WebContentsView: class {}, Tray: class {}, Menu: {}, screen: {}, ipcMain: { on: vi.fn(), handle: vi.fn() }, globalShortcut: {}, shell: {}, dialog: {}, nativeImage: {}, desktopCapturer: {}, systemPreferences: { getMediaAccessStatus: () => 'granted' }, contextBridge: {}, ipcRenderer: {},
}));

import { S } from '../../electron/main-state';
import { ensureHoyolabPageBridge, hoyolabPageBridge } from '../../electron/main/hoyolab/hoyolab-page-bridge';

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


describe('typed HoYoLAB map bridge client', () => {
  it('validates areas, setArea, setCenter, setPlayerMarker and setLabels responses through one bridge', async () => {
    S.hoyolabMapBridgeReady = true;
    const { executeJavaScript } = setView(ALLOWED_URL);

    executeJavaScript.mockResolvedValueOnce({
      ok: true,
      current: { id: 0, map_id: 2 },
      areas: [{ id: 0, name: '전체', map_id: 2, l_x: 0, l_y: 0, r_x: 10, r_y: 10 }],
    });
    await expect(hoyolabPageBridge.areas()).resolves.toEqual({
      currentId: 0,
      currentMapId: 2,
      areas: [{ id: 0, name: '전체', map_id: 2, l_x: 0, l_y: 0, r_x: 10, r_y: 10 }],
    });
    expect(executeJavaScript).toHaveBeenLastCalledWith('window.__genshinOverlayHoyolab.areas()', true);

    executeJavaScript.mockResolvedValueOnce({ ok: true, changed: true, paused: false, area: { id: 0, name: '전체', map_id: 2 } });
    await expect(hoyolabPageBridge.setArea(0)).resolves.toEqual({
      ok: true,
      changed: true,
      paused: false,
      area: { id: 0, name: '전체', map_id: 2 },
    });
    expect(executeJavaScript).toHaveBeenLastCalledWith('window.__genshinOverlayHoyolab.setArea(0)', true);

    executeJavaScript.mockResolvedValueOnce({ ok: true, via: 'router', paused: false });
    await expect(hoyolabPageBridge.setCenter(2, 123.4, -56.7)).resolves.toEqual({ ok: true, via: 'router', paused: false });
    expect(executeJavaScript).toHaveBeenLastCalledWith('window.__genshinOverlayHoyolab.setCenter(2, 123.4, -56.7)', true);

    executeJavaScript.mockResolvedValueOnce({ ok: true, paused: false });
    await expect(hoyolabPageBridge.setPlayerMarker(12.34, true)).resolves.toEqual({ ok: true, paused: false });
    expect(executeJavaScript).toHaveBeenLastCalledWith('window.__genshinOverlayHoyolab.setPlayerMarker(12.3, true)', true);

    executeJavaScript.mockResolvedValueOnce({ ok: true, considered: 2, changed: 1, page_map_id: 2 });
    await expect(hoyolabPageBridge.setLabels([{ label_id: 46, visible: false }])).resolves.toEqual({
      ok: true, considered: 2, changed: 1, page_map_id: 2,
    });
    expect(executeJavaScript).toHaveBeenLastCalledWith(
      'window.__genshinOverlayHoyolab.setLabels([{"label_id":46,"visible":false}])',
      true,
    );

    executeJavaScript.mockResolvedValueOnce({ ok: true, point_id: 4482, label_id: 79, content: 'detail', img: null, last_update_time: null });
    await expect(hoyolabPageBridge.detail(4482)).resolves.toEqual({
      ok: true, point_id: 4482, label_id: 79, content: 'detail', img: null, last_update_time: null,
    });
  });

  it('invalidates bridge readiness and logs the original error when a bridge call throws', async () => {
    S.hoyolabMapBridgeReady = true;
    const { executeJavaScript } = setView(ALLOWED_URL);
    const run = vi.fn();
    S.db = { prepare: vi.fn(() => ({ run })) } as never;
    executeJavaScript.mockRejectedValueOnce(new Error('page crashed'));

    await expect(hoyolabPageBridge.setPlayerMarker(45, true)).resolves.toEqual({ ok: false, paused: false });

    expect(S.hoyolabMapBridgeReady).toBe(false);
    expect(run).toHaveBeenCalledWith(
      expect.any(Number),
      'warn',
      'hoyolab-map',
      '지도 페이지 플레이어 마커 갱신 실패',
      expect.stringContaining('page crashed'),
    );
  });
});
