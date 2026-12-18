// Direct unit coverage for bundled marker/label asset loading.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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

vi.mock('../../electron/data/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../electron/data/db')>();
  return { ...actual, log: vi.fn() };
});

import { log } from '../../electron/data/db';
import { HOYOLAB_ATLAS_OFFSETS } from '../../electron/hoyolab/browser-focus';
import { S } from '../../electron/main-state';
import { loadAssetsIntoDb } from '../../electron/data/assets-load';

function writeBundledFixtures(): string {
  const appRoot = mkdtempSync(path.join(os.tmpdir(), 'genshin-assets-load-'));
  const assetsDir = path.join(appRoot, 'assets');
  mkdirSync(assetsDir, { recursive: true });
  writeFileSync(path.join(assetsDir, 'points_map2.json'), JSON.stringify({
    labels: {
      '13': { id: 13, name: 'Teleport', parent: 1, icon: 'teleport.png' },
      '46': { id: 46, name: 'Domain', parent: 1 },
    },
    points: [
      { id: 101, label_id: 13, x_pos: 200, y_pos: 100, area_id: 7, point_group: { group_id: 3, floor_id: 4 } },
      { id: 102, label_id: 46, x_pos: 10, y_pos: 20, area_id: 8, point_group: null },
    ],
  }));
  writeFileSync(path.join(assetsDir, 'points_map7.json'), JSON.stringify({ points: [] }));
  writeFileSync(path.join(assetsDir, 'label_tree_map7.json'), JSON.stringify({
    labels: { '5': { id: 5, name: 'Group', parent: 0 } },
  }));
  return appRoot;
}

function installFakes(appRoot: string, upsertMarkers = vi.fn(), upsertLabelMeta = vi.fn()) {
  const exec = vi.fn();
  S.APP_ROOT = appRoot;
  S.db = { exec } as never;
  S.persist = { upsertMarkers, upsertLabelMeta } as never;
  S.markerTotals = new Map([[1, 10]]);
  return { exec, upsertMarkers, upsertLabelMeta };
}

beforeEach(() => {
  vi.mocked(log).mockClear();
});

describe('loadAssetsIntoDb', () => {
  it('imports bundled points and labels for available maps and skips missing ones', () => {
    const appRoot = writeBundledFixtures();
    const { exec, upsertMarkers, upsertLabelMeta } = installFakes(appRoot);

    loadAssetsIntoDb();

    expect(upsertMarkers).toHaveBeenCalledTimes(2);
    expect(upsertMarkers).toHaveBeenNthCalledWith(1, [
      {
        map_id: 2, point_id: 101, label_id: 13, area_id: 7,
        x: 200 * 0.5 + HOYOLAB_ATLAS_OFFSETS[2][0], y: 100 * 0.5 + HOYOLAB_ATLAS_OFFSETS[2][1],
        floor_id: 4, group_id: 3, source: 'bundled',
      },
      {
        map_id: 2, point_id: 102, label_id: 46, area_id: 8,
        x: 10 * 0.5 + HOYOLAB_ATLAS_OFFSETS[2][0], y: 20 * 0.5 + HOYOLAB_ATLAS_OFFSETS[2][1],
        floor_id: null, group_id: null, source: 'bundled',
      },
    ]);
    expect(upsertMarkers).toHaveBeenNthCalledWith(2, []);

    expect(upsertLabelMeta).toHaveBeenCalledTimes(2);
    expect(upsertLabelMeta).toHaveBeenNthCalledWith(1, [
      { label_id: 13, name: 'Teleport', parent_id: 1, icon: 'teleport.png', map_id: 2 },
      { label_id: 46, name: 'Domain', parent_id: 1, icon: undefined, map_id: 2 },
    ]);
    expect(upsertLabelMeta).toHaveBeenNthCalledWith(2, [
      { label_id: 5, name: 'Group', parent_id: 0, icon: undefined, map_id: 7 },
    ]);

    expect(exec.mock.calls.map(([sql]) => sql)).toEqual(['BEGIN', 'COMMIT', 'BEGIN', 'COMMIT']);
    expect(S.markerTotals.size).toBe(0);

    expect(log).toHaveBeenCalledWith(S.db, 'info', 'assets', expect.stringContaining('맵 2 마커 2개'));
    expect(log).toHaveBeenCalledWith(S.db, 'info', 'assets', expect.stringContaining('맵 7 마커 0개'));
    expect(log).toHaveBeenCalledWith(S.db, 'warn', 'assets', '맵 9 마커 로딩 실패', expect.stringContaining('번들 에셋 파싱 실패'));
    expect(log).toHaveBeenCalledWith(S.db, 'warn', 'assets', '맵 34 마커 로딩 실패', expect.stringContaining('번들 에셋 파싱 실패'));
  });

  it('rolls back a failed write and continues loading the remaining maps', () => {
    const appRoot = writeBundledFixtures();
    const writeError = new Error('upsert failed');
    const upsertMarkers = vi.fn();
    const upsertLabelMeta = vi.fn();
    const { exec } = installFakes(appRoot, upsertMarkers, upsertLabelMeta);
    upsertMarkers.mockImplementationOnce(() => { throw writeError; });

    loadAssetsIntoDb();

    expect(exec.mock.calls.map(([sql]) => sql)).toEqual([
      'BEGIN', 'ROLLBACK', 'BEGIN', 'COMMIT',
    ]);
    expect(log).toHaveBeenCalledWith(
      S.db, 'warn', 'assets', '맵 2 마커 로딩 실패', expect.stringContaining('upsert failed'),
    );
    // 실패한 map 2의 라벨은 저장되지 않았고, 이어지는 map 7은 정상 처리되었다.
    expect(upsertLabelMeta).toHaveBeenCalledTimes(1);
    expect(upsertLabelMeta).toHaveBeenCalledWith([
      { label_id: 5, name: 'Group', parent_id: 0, icon: undefined, map_id: 7 },
    ]);
    // map2 성공 + map7 성공 정보 로그 + 실패/미존재 경고 로그.
    expect(log).toHaveBeenCalledWith(S.db, 'info', 'assets', expect.stringContaining('맵 7 마커 0개'));
  });
});

describe('loadAssetsIntoDb malformed fixtures', () => {
  it('rejects malformed top-level, point, and label shapes without writing partial data', () => {
    const appRoot = writeBundledFixtures();
    const assetsDir = path.join(appRoot, 'assets');
    writeFileSync(path.join(assetsDir, 'points_map2.json'), JSON.stringify([]));
    writeFileSync(path.join(assetsDir, 'points_map7.json'), JSON.stringify({ points: [] }));
    writeFileSync(path.join(assetsDir, 'label_tree_map7.json'), JSON.stringify({
      labels: { '5': { id: 5, name: 123, parent: 0 } },
    }));
    writeFileSync(path.join(assetsDir, 'points_map9.json'), JSON.stringify({
      points: [{ id: 101, label_id: 13, x_pos: 'bad', y_pos: 100, area_id: 7 }],
    }));
    const { exec, upsertMarkers, upsertLabelMeta } = installFakes(appRoot);

    loadAssetsIntoDb();

    expect(exec).not.toHaveBeenCalled();
    expect(upsertMarkers).not.toHaveBeenCalled();
    expect(upsertLabelMeta).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(S.db, 'warn', 'assets', '맵 2 마커 로딩 실패', expect.stringContaining('최상위 객체 아님'));
    expect(log).toHaveBeenCalledWith(S.db, 'warn', 'assets', '맵 7 마커 로딩 실패', expect.stringContaining('label 5 name 오류'));
    expect(log).toHaveBeenCalledWith(S.db, 'warn', 'assets', '맵 9 마커 로딩 실패', expect.stringContaining('point 0 좌표 오류'));
  });

  it('reports malformed JSON through the existing bundled parse error path without writing', () => {
    const appRoot = writeBundledFixtures();
    const assetsDir = path.join(appRoot, 'assets');
    writeFileSync(path.join(assetsDir, 'points_map2.json'), '{not-json');
    const { exec, upsertMarkers, upsertLabelMeta } = installFakes(appRoot);

    loadAssetsIntoDb();

    expect(exec.mock.calls.map(([sql]) => sql)).toEqual(['BEGIN', 'COMMIT']);
    expect(upsertMarkers).toHaveBeenCalledTimes(1);
    expect(upsertMarkers).toHaveBeenCalledWith([]);
    expect(log).toHaveBeenCalledWith(
      S.db, 'warn', 'assets', '맵 2 마커 로딩 실패',
      expect.stringContaining('번들 에셋 파싱 실패'),
    );
    expect(log).toHaveBeenCalledWith(S.db, 'info', 'assets', '맵 7 마커 0개 캐싱 완료');
    expect(upsertLabelMeta).toHaveBeenCalledTimes(1);
  });
});
