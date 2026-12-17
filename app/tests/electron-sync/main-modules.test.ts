// Direct coverage for the split main-process modules; imports them with a mocked Electron runtime.
import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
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
    screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }), getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 800, height: 600 } }), getAllDisplays: () => [], screenToDipRect: (_w: unknown, r: unknown) => r },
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

describe('split main-process modules', () => {
  it('loads every functional module and exposes exports', async () => {
    const modules = await Promise.all([
      import('../../electron/main/hoyolab/hoyolab-collection-mutations'),
      import('../../electron/main/hoyolab/hoyolab-detail-fetch'),
      import('../../electron/main/hoyolab/hoyolab-detail-readiness'),
      import('../../electron/main/hoyolab/hoyolab-filter-apply'),
      import('../../electron/main/hoyolab/hoyolab-filter-events'),
      import('../../electron/main/hoyolab/hoyolab-filter-push'),
      import('../../electron/main/hoyolab/hoyolab-manager-state'),
      import('../../electron/main/hoyolab/hoyolab-marked-changes'),
      import('../../electron/main/hoyolab/hoyolab-page-bridge'),
      import('../../electron/main/hoyolab/hoyolab-remote-sync'),
      import('../../electron/main/hoyolab/window/hoyolab-browser-focus'),
      import('../../electron/main/hoyolab/window/hoyolab-collapse'),
      import('../../electron/main/hoyolab/window/hoyolab-manager-window'),
      import('../../electron/main/hoyolab/window/hoyolab-map-destroy'),
      import('../../electron/main/hoyolab/window/hoyolab-map-flags'),
      import('../../electron/main/hoyolab/window/hoyolab-map-interaction'),
      import('../../electron/main/hoyolab/window/hoyolab-map-open'),
      import('../../electron/main/hoyolab/window/hoyolab-map-resize'),
      import('../../electron/main/hoyolab/window/hoyolab-map-state'),
      import('../../electron/main/hoyolab/window/hoyolab-map-tracking'),
      import('../../electron/main/hoyolab/window/hoyolab-map-window'),
      import('../../electron/main/hoyolab/window/hoyolab-map-window-state'),
      import('../../electron/main/hoyolab/window/hoyolab-marked-input'),
      import('../../electron/main/hoyolab/window/hoyolab-marked-queue'),
      import('../../electron/main/hoyolab/window/hoyolab-page-view'),
      import('../../electron/main/input/input-diagnostics'),
      import('../../electron/main/input/input-native-state'),
      import('../../electron/main/input/input-route-common'),
      import('../../electron/main/input/input-start'),
      import('../../electron/main/ipc/ipc-handlers'),
      import('../../electron/main/ipc/ipc-handlers-app-update'),
      import('../../electron/main/ipc/ipc-handlers-capture'),
      import('../../electron/main/ipc/ipc-handlers-hoyolab-map'),
      import('../../electron/main/ipc/ipc-handlers-labels-logs'),
      import('../../electron/main/ipc/ipc-handlers-markers'),
      import('../../electron/main/ipc/ipc-handlers-minimap-settings'),
      import('../../electron/main/ipc/ipc-handlers-overlay-window'),
      import('../../electron/main/ipc/ipc-handlers-state-profiles'),
      import('../../electron/main/ipc/ipc-handlers-sync'),
      import('../../electron/main/ipc/ipc-handlers-sync-filters'),
      import('../../electron/main/markers/marker-detail-resolve'),
      import('../../electron/main/markers/marker-hit-registration'),
      import('../../electron/main/markers/marker-input-routing'),
      import('../../electron/main/minimap/counts-floor-cache'),
      import('../../electron/main/minimap/engine-anchor-sync'),
      import('../../electron/main/minimap/minimap-anchor-state'),
      import('../../electron/main/minimap/minimap-messages'),
      import('../../electron/main/minimap/minimap-pose-projection'),
      import('../../electron/main/minimap/minimap-roster-push'),
      import('../../electron/main/minimap/minimap-runtime-state'),
      import('../../electron/main/minimap/minimap-settings-apply'),
      import('../../electron/main/minimap/minimap-state-payload'),
      import('../../electron/main/minimap/minimap-state-reset'),
      import('../../electron/main/overlay/broadcast'),
      import('../../electron/main/overlay/capture-diagnostics'),
      import('../../electron/main/overlay/capture-start'),
      import('../../electron/main/overlay/detection-handlers'),
      import('../../electron/main/overlay/overlay-create'),
      import('../../electron/main/overlay/overlay-input'),
      import('../../electron/main/overlay/overlay-input-targets'),
      import('../../electron/main/overlay/overlay-settings'),
      import('../../electron/main/overlay/overlay-visibility'),
      import('../../electron/main/overlay/probe'),
      import('../../electron/main/panel/panel-filter-actions'),
      import('../../electron/main/panel/panel-input-routing'),
      import('../../electron/main/panel/panel-preferences'),
      import('../../electron/main/panel/panel-view-actions'),
      import('../../electron/main/runtime/app-entry'),
      import('../../electron/main/runtime/app-lifecycle'),
      import('../../electron/main/runtime/app-windows'),
      import('../../electron/main/runtime/calibration/calibration-apply'),
      import('../../electron/main/runtime/calibration/calibration-state'),
      import('../../electron/main/runtime/calibration/location-apply'),
      import('../../electron/main/runtime/engine/engine-config'),
      import('../../electron/main/runtime/engine/engine-messages'),
      import('../../electron/main/runtime/engine/engine-process'),
      import('../../electron/main/runtime/profiles-progress'),
      import('../../electron/main/runtime/restore-check'),
      import('../../electron/main/runtime/shortcuts'),
      import('../../electron/main/runtime/state-snapshot'),
      import('../../electron/main/runtime/tray/tray'),
      import('../../electron/main/runtime/tray/tray-refresh'),
      import('../../electron/main/runtime/update/app-update-apply'),
      import('../../electron/main/runtime/update/app-update-check'),
      import('../../electron/main/runtime/update/app-update-download'),
      import('../../electron/main/selftest/hoyolab-selftest'),
      import('../../electron/main/selftest/input-selftest-basic'),
      import('../../electron/main/selftest/input-selftest-dom'),
      import('../../electron/main/selftest/input-selftest-fixtures'),
      import('../../electron/main/selftest/input-selftest-overlay'),
      import('../../electron/main/selftest/input-selftest-panel-basic'),
      import('../../electron/main/selftest/input-selftest-panel-settings'),
      import('../../electron/main/selftest/input-selftest-pending'),
      import('../../electron/main/selftest/input-selftest-support'),
      import('../../electron/main/selftest/start-input-selftest'),
      import('../../electron/main/selftest/zero-shown')
    ]);
    expect(modules.length).toBeGreaterThanOrEqual(91);
    for (const mod of modules) {
      expect(Object.keys(mod).length).toBeGreaterThan(0);
    }
    const stateMod = await import('../../electron/main-state');
    expect(path.isAbsolute(stateMod.S.APP_ROOT)).toBe(true);
    expect(typeof stateMod.S.roundScale).toBe('function');
    const stateTypes = await import('../../electron/main-state-types');
    expect(stateTypes).toBeDefined();
  });

  it('loads the main entry with a mocked Electron runtime', async () => {
    vi.stubEnv('GENSHIN_OVERLAY_USER_DATA', mkdtempSync(path.join(os.tmpdir(), 'genshin-main-entry-')));
    try {
      const entry = await import('../../electron/main');
      expect(entry.gameWindowsService).toBeDefined();
      expect(typeof entry.gameWindowsService.list).toBe('function');
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
