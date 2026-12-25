import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isProfileScopedChannel } from '../../electron/ipc-profile-scope';

const mocks = vi.hoisted(() => ({
  on: vi.fn(),
  removeListener: vi.fn(),
  send: vi.fn(),
  invoke: vi.fn(),
  exposeInMainWorld: vi.fn(),
}));

vi.mock('electron', () => ({
  ipcRenderer: {
    on: mocks.on,
    removeListener: mocks.removeListener,
    send: mocks.send,
    invoke: mocks.invoke,
  },
  contextBridge: { exposeInMainWorld: mocks.exposeInMainWorld },
}));

interface ExposedBridge {
  input: Record<string, (...args: unknown[]) => unknown>;
  invoke: (channel: string, payload?: unknown) => Promise<unknown>;
}

const loadBridge = async (): Promise<ExposedBridge> => {
  vi.resetModules();
  mocks.on.mockReset();
  mocks.removeListener.mockReset();
  mocks.send.mockReset();
  mocks.invoke.mockReset();
  mocks.invoke.mockResolvedValue({ ok: true });
  mocks.exposeInMainWorld.mockReset();
  await import('../../electron/preload');
  expect(mocks.exposeInMainWorld).toHaveBeenCalledWith('genshinOverlay', expect.any(Object));
  return mocks.exposeInMainWorld.mock.calls[0][1] as ExposedBridge;
};

beforeEach(() => {
  mocks.invoke.mockResolvedValue({ ok: true });
});

describe('preload bridge', () => {
  it('allows only whitelisted IPC channels and scopes profile-mutating calls', async () => {
    const bridge = await loadBridge();
    const profileListener = mocks.on.mock.calls.find(([channel]) => channel === 'profile:changed')?.[1] as
      ((event: unknown, state: { profileEpoch: number }) => void) | undefined;
    expect(profileListener).toBeTypeOf('function');
    profileListener?.(null, { profileEpoch: 4 });

    await bridge.invoke('collected:set', { map_id: 2, point_id: 1, collected: true });
    expect(mocks.invoke).toHaveBeenLastCalledWith('collected:set', {
      __genshinOverlayProfile: 4,
      payload: { map_id: 2, point_id: 1, collected: true },
    });

    await bridge.invoke('capture:status');
    expect(mocks.invoke).toHaveBeenLastCalledWith('capture:status', undefined);

    await bridge.invoke('debug:save_logs');
    expect(mocks.invoke).toHaveBeenLastCalledWith('debug:save_logs', undefined);

    await bridge.invoke('logs:open_folder');
    expect(mocks.invoke).toHaveBeenLastCalledWith('logs:open_folder', undefined);

    await expect(bridge.invoke('evil:exec')).rejects.toThrow('허용되지 않은 IPC 채널');
  });

  it('wraps every profile-scoped channel including sync refresh/filter channels', async () => {
    const bridge = await loadBridge();
    const profileListener = mocks.on.mock.calls.find(([channel]) => channel === 'profile:changed')?.[1] as
      ((event: unknown, state: { profileEpoch: number }) => void) | undefined;
    profileListener?.(null, { profileEpoch: 7 });

    for (const channel of ['sync:refresh', 'sync:filters_pull', 'sync:filters_push', 'profiles:create']) {
      expect(isProfileScopedChannel(channel)).toBe(true);
      await bridge.invoke(channel, { marker: channel });
      expect(mocks.invoke).toHaveBeenLastCalledWith(channel, {
        __genshinOverlayProfile: 7,
        payload: { marker: channel },
      });
    }
    for (const channel of ['sync:focus_now', 'capture:status']) {
      expect(isProfileScopedChannel(channel)).toBe(false);
      await bridge.invoke(channel, { marker: channel });
      expect(mocks.invoke).toHaveBeenLastCalledWith(channel, { marker: channel });
    }
  });

  it('forwards typed calls and returns listener cleanup functions', async () => {
    const bridge = await loadBridge();
    bridge.input.setTargets({ rects: [], markerKeys: ['2:1'] });
    expect(mocks.send).toHaveBeenCalledWith('overlay:input_targets', { rects: [], markerKeys: ['2:1'] });

    const callback = vi.fn();
    const cleanup = bridge.input.onCounts(callback) as () => void;
    const [, listener] = mocks.on.mock.calls.find(([channel]) => channel === 'counts:set') as [string, (...args: unknown[]) => void];
    listener(null, { total: 3 });
    expect(callback).toHaveBeenCalledWith({ total: 3 });
    cleanup();
    expect(mocks.removeListener).toHaveBeenCalledWith('counts:set', listener);
  });
});
