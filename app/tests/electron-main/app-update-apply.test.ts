import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const spawnMock = vi.hoisted(() => vi.fn());
const exitApp = vi.hoisted(() => vi.fn());
const logMock = vi.hoisted(() => vi.fn());
const state = vi.hoisted(() => ({
  userDataDir: '',
  downloadedUpdate: null as null | { path: string; info: { tag: string } },
}));

vi.mock('node:child_process', () => ({ spawn: spawnMock }));
vi.mock('../../electron/main/runtime/app-lifecycle', () => ({ exitApp }));
vi.mock('../../electron/data/db', () => ({ log: logMock }));
vi.mock('../../electron/main-state', () => ({ S: state }));

import { applyDownloadedUpdate } from '../../electron/main/runtime/update/app-update-apply';

const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');

beforeEach(() => {
  spawnMock.mockReset();
  exitApp.mockClear();
  logMock.mockClear();
  state.userDataDir = mkdtempSync(path.join(os.tmpdir(), 'genshin-update-apply-'));
  state.downloadedUpdate = { path: path.join(state.userDataDir, 'update.zip'), info: { tag: 'v0.1.30' } };
});

afterEach(() => {
  vi.useRealTimers();
  if (originalPlatform) Object.defineProperty(process, 'platform', originalPlatform);
});

describe('applyDownloadedUpdate spawn timeout', () => {
  it('kills the detached child and waits for close before reporting failure', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    vi.useFakeTimers();
    const child = new EventEmitter() as EventEmitter & { kill: ReturnType<typeof vi.fn> };
    child.kill = vi.fn(() => {
      child.emit('close', null, 'SIGKILL');
      return true;
    });
    spawnMock.mockReturnValue(child);

    const pending = applyDownloadedUpdate();
    await vi.advanceTimersByTimeAsync(2000);
    const result = await pending;

    expect(result).toMatchObject({ ok: false });
    expect(result.error).toContain('시간 초과');
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
    expect(exitApp).not.toHaveBeenCalled();
  });
});
