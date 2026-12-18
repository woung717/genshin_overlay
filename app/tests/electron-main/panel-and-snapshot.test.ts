// 패널 기본 설정과 상태 스냅샷 일관성 테스트.
import { describe, expect, it, vi } from 'vitest';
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
import { clearRegionOverrides, panelPreferences } from '../../electron/main/panel/panel-preferences';
import { buildProfileChangedPayload, buildStateSnapshot } from '../../electron/main/runtime/state-snapshot';

function mockPersist(initial?: Record<string, unknown>) {
  const values: Record<string, unknown> = { ...(initial ?? {}) };
  const getSetting = vi.fn((key: string, fallback: unknown) => key in values ? values[key] : fallback);
  const persist = {
    getSetting,
    getSettingValidated: vi.fn((key: string, fallback: unknown, guard: (value: unknown) => boolean) => {
      const value = getSetting(key, fallback);
      return guard(value) ? value : fallback;
    }),
    setSetting: vi.fn((key: string, value: unknown) => { values[key] = value; }),
    profile: vi.fn(() => ({ id: 'default-local', name: '기본', kind: 'local' })),
    profiles: vi.fn(() => []),
    getLabelFilters: vi.fn(() => new Map()),
    markerCountByMap: vi.fn(() => 0),
    getCollected: vi.fn(() => new Set()),
    calibrationSummary: vi.fn(() => ({ pairs: 0, maps: [] })),
    calibrationPairs: vi.fn(() => []),
  };
  S.persist = persist as never;
  return persist;
}

describe('panelPreferences', () => {
  it('uses shared defaults and removes regional overrides when clearing', () => {
    const persist = mockPersist();
    S.shuttingDown = true;
    expect(panelPreferences()).toEqual({ opacity: 0.9, markerSize: 1, hideCollected: false });
    persist.getSetting.mockReturnValue({ opacity: 0.7, markerSize: 1.2, hideCollected: true, regionFilters: { '2:1:13': false, '2:1:46': true } });
    clearRegionOverrides([13]);
    expect(persist.setSetting).toHaveBeenCalledWith('panel', expect.objectContaining({ regionFilters: { '2:1:46': true } }));
  });
});

describe('buildStateSnapshot', () => {
  it('reports the same fresh-profile panel defaults as panelPreferences', () => {
    S.shuttingDown = true;
    mockPersist();
    S.sync = { status: { state: 'disconnected' } } as never;
    S.gameWindowsService = { list: () => [] } as never;
    S.currentMarkers = [];
    const snapshot = buildStateSnapshot();
    expect(snapshot.panel).toEqual(panelPreferences());
    expect(snapshot.panel).toMatchObject({ opacity: 0.9, markerSize: 1, hideCollected: false });
  });

  it('narrows profile:changed payload to fields consumed by the renderer', () => {
    S.shuttingDown = true;
    mockPersist();
    S.sync = { status: { state: 'disconnected' } } as never;
    S.gameWindowsService = { list: () => [] } as never;
    S.currentMarkers = [];
    S.profileEpoch = 4;
    const payload = buildProfileChangedPayload();
    expect(Object.keys(payload).sort((a, b) => a.localeCompare(b))).toEqual([
      'collapsed', 'counts', 'filters', 'markers', 'panel', 'profile', 'profileEpoch', 'profiles', 'sync',
    ]);
    expect(payload.profileEpoch).toBe(4);
  });
});
