// Direct unit coverage for current profile JSON backup helper.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, statSync } from 'node:fs';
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
import { backupCurrentProfile } from '../../electron/data/profile-backup';

afterEach(() => {
  vi.useRealTimers();
});

describe('backupCurrentProfile', () => {
  it('writes an owner-only, pretty-printed profile backup in the backups directory', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-02T03:04:05.678Z'));
    const userDataDir = mkdtempSync(path.join(os.tmpdir(), 'genshin-profile-backup-'));
    S.userDataDir = userDataDir;
    const document = {
      version: 3,
      active_profile_id: 'profile-a',
      profile: { id: 'profile-a', name: '메인', kind: 'local', account_id: null },
      collected: [{ map_id: 2, point_id: 10, collected: true }],
    };
    S.persist = {
      profileId: 'profile-a',
      exportProfile: vi.fn(() => document),
    } as never;

    const file = backupCurrentProfile('manual_check');

    expect(path.dirname(file)).toBe(path.join(userDataDir, 'backups'));
    expect(path.basename(file)).toBe('manual_check-2026-01-02T03-04-05-678Z-profile-a.json');
    expect(readFileSync(file, 'utf8')).toBe(JSON.stringify(document, null, 2));
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readdirSync(path.join(userDataDir, 'backups'))).toEqual([path.basename(file)]);
  });

  it('creates the backups directory and refuses to overwrite an existing backup file', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-02T03:04:05.678Z'));
    const userDataDir = mkdtempSync(path.join(os.tmpdir(), 'genshin-profile-backup-collision-'));
    S.userDataDir = userDataDir;
    S.persist = {
      profileId: 'profile-a',
      exportProfile: vi.fn(() => ({ version: 3 })),
    } as never;

    const first = backupCurrentProfile('collision');
    expect(path.basename(first)).toBe('collision-2026-01-02T03-04-05-678Z-profile-a.json');
    expect(() => backupCurrentProfile('collision')).toThrow();
  });
});
