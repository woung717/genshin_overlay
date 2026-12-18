// IPC 입력 검증이 상태를 오염시키지 않는지 확인한다.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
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

import { S } from '../../electron/main-state';
import { buildCaptureInputHandlers } from '../../electron/main/ipc/ipc-handlers-capture';
import { buildMarkerCalibrationHandlers } from '../../electron/main/ipc/ipc-handlers-markers';
import { buildMinimapSettingsHandlers } from '../../electron/main/ipc/ipc-handlers-minimap-settings';
import { buildStateProfileHandlers } from '../../electron/main/ipc/ipc-handlers-state-profiles';
import { buildLabelsLogsHandlers } from '../../electron/main/ipc/ipc-handlers-labels-logs';
import { importProgress } from '../../electron/main/runtime/profiles-progress';
import { buildSyncHandlers } from '../../electron/main/ipc/ipc-handlers-sync';
import { buildSyncFilterHandlers } from '../../electron/main/ipc/ipc-handlers-sync-filters';

const captureHandlers = buildCaptureInputHandlers();
const markerHandlers = buildMarkerCalibrationHandlers();
const minimapHandlers = buildMinimapSettingsHandlers();
const stateProfileHandlers = buildStateProfileHandlers();
const labelsLogsHandlers = buildLabelsLogsHandlers();
const syncHandlers = buildSyncHandlers();
const syncFilterHandlers = buildSyncFilterHandlers();
const invoke = (handlers: Record<string, (payload: unknown, sender?: Electron.WebContents) => unknown>, channel: string, payload: unknown): unknown =>
  handlers[channel](payload);

beforeEach(() => {
  S.shuttingDown = true;
  S.manualMapId = 2;
  S.manualFloor = 3;
  S.engineHandleRef = null;
  S.persist = {
    getSetting: vi.fn((key: string, fallback: unknown) => fallback),
    getSettingValidated: vi.fn((_key: string, fallback: unknown) => fallback),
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

  it('rejects malformed panel input payloads without trusting a cast shape', () => {
    for (const invalid of [null, 'panel', [], { action: 42, domEvent: 'click' }, { action: 'panel:tab', domEvent: 'hover' }]) {
      expect(invoke(captureHandlers, 'panel:input', invalid)).toEqual({ ok: false, reason: 'panel payload 형식 오류' });
    }
  });

  it('rejects malformed mutation payloads before reaching persisted state', () => {
    const createProfile = vi.fn();
    S.persist = { ...S.persist, createProfile, renameProfile: vi.fn(), activateProfile: vi.fn() } as never;
    expect(invoke(stateProfileHandlers, 'profiles:create', null)).toEqual({ ok: false, error: '프로필 이름 형식 오류' });
    expect(invoke(stateProfileHandlers, 'profiles:create', { name: '   ' })).toEqual({ ok: false, error: '프로필 이름 형식 오류' });
    expect(invoke(stateProfileHandlers, 'profiles:switch', { id: 5 })).toEqual({ ok: false, error: '프로필 ID 형식 오류' });
    expect(invoke(stateProfileHandlers, 'profiles:rename', [])).toEqual({ ok: false, error: '프로필 이름 형식 오류' });
    expect(createProfile).not.toHaveBeenCalled();

    expect(invoke(markerHandlers, 'collected:set', { map_id: 2, point_id: 'x', collected: true })).toEqual({ error: '수집 상태 값 오류' });
    expect(invoke(markerHandlers, 'collected:batch', { map_id: 2, point_ids: [1, 'x'], collected: true })).toEqual({ error: '일괄 수집 형식 오류' });
    expect(invoke(markerHandlers, 'favorites:set', { point_id: 1, favorite: 'yes' })).toEqual({ error: '즐겨찾기 형식 오류' });
    expect(invoke(markerHandlers, 'filters:set_all', 'yes')).toEqual({ error: 'value boolean 아님' });

    expect(invoke(captureHandlers, 'recognition:layer', { mode: 'invalid' })).toEqual({ error: '층 모드 오류' });
    expect(invoke(captureHandlers, 'recognition:layer', { mode: 'auto', map_id: 'x' })).toEqual({ error: '층/지도 값 오류' });
    expect(invoke(captureHandlers, 'shortcuts:set', null)).toEqual({ error: '단축키 형식 오류' });
    expect(invoke(captureHandlers, 'input:set_click_mode', { enabled: 'yes' })).toEqual({ ok: false, error: '클릭 모드 값 오류' });
  });
});

describe('remote sync guard helper', () => {
  it('denies sync and filter channels through the shared fixture guard with their original messages', async () => {
    const denyRemote = vi.fn(() => true);
    S.fixtureGuard = { denyRemote } as never;
    await expect(syncHandlers['sync:diff'](undefined)).resolves.toEqual({ error: 'fixture 모드에서 원격 비교 금지' });
    await expect(syncHandlers['sync:focus_now'](undefined)).resolves.toEqual({ error: 'fixture 모드에서 지도 이동 금지' });
    await expect(syncFilterHandlers['sync:filters_pull'](undefined)).resolves.toEqual({ error: 'fixture 모드에서 지도 표시 항목 읽기 금지' });
    await expect(syncFilterHandlers['sync:filters_push'](undefined)).resolves.toEqual({ error: 'fixture 모드에서 지도 표시 항목 적용 금지' });
    expect(denyRemote).toHaveBeenCalledWith('sync:diff IPC');
    expect(denyRemote).toHaveBeenCalledWith('sync:focus_now IPC');
    expect(denyRemote).toHaveBeenCalledWith('sync:filters_pull IPC');
    expect(denyRemote).toHaveBeenCalledWith('sync:filters_push IPC');
  });
});

describe('main boundary error logging', () => {
  it('rejects malformed regions.json rows before using them', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'genshin-regions-'));
    const previousRoot = S.APP_ROOT;
    try {
      fs.mkdirSync(path.join(tmp, 'assets'), { recursive: true });
      fs.writeFileSync(path.join(tmp, 'assets', 'regions.json'), JSON.stringify([
        { map_id: 2, area_id: 16, name: 'ok' },
        { map_id: 'bad', area_id: 1, name: 'invalid' },
      ]));
      S.APP_ROOT = tmp;
      S.db = { prepare: vi.fn(() => ({ all: vi.fn(() => []), run: vi.fn() })) } as never;
      S.persist = { ...S.persist, labelNames: vi.fn(() => new Map()) } as never;
      const result = invoke(labelsLogsHandlers, 'labels:list', undefined) as { error?: string };
      expect(result.error).toContain('마커 지역 정보를 읽지 못했습니다');
    } finally {
      S.APP_ROOT = previousRoot;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('logs profile import validation failures before returning the error envelope', () => {
    const logRun = vi.fn();
    S.db = { prepare: vi.fn(() => ({ run: logRun })) } as never;
    const result = importProgress({ format: 'unknown' });
    expect(result.ok).toBe(false);
    expect(logRun).toHaveBeenCalledWith(
      expect.any(Number), 'warn', 'profiles', '프로필 가져오기 실패', expect.stringContaining('Error'),
    );
  });
});
