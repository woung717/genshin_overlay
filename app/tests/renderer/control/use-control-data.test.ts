// useControlData 직접 테스트: 초기 상태 로딩 실패 노출과 재조회 복구.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  data: undefined as { state: Record<string, unknown> | null; appVersion: string | null; error: string | null } | undefined,
  effects: [] as Array<() => void | (() => void)>,
  invoke: vi.fn(async (_channel: string, _payload?: unknown): Promise<unknown> => ({})),
}));

vi.mock('react', async () => {
  const actual = await vi.importActual<typeof import('react')>('react');
  return {
    ...actual,
    useState: (initial: { state: Record<string, unknown> | null; appVersion: string | null; error: string | null }) => {
      if (h.data === undefined) h.data = initial;
      const setData = (updater: unknown): void => {
        h.data = typeof updater === 'function'
          ? (updater as (prev: typeof h.data) => typeof h.data)(h.data)
          : updater as typeof h.data;
      };
      return [h.data, setData];
    },
    useEffect: (effect: () => void | (() => void)) => {
      h.effects.push(effect);
    },
  };
});

vi.mock('../../../src/bridge', () => ({ bridge: { invoke: h.invoke } }));

import { useControlData } from '../../../src/control/hooks/useControlData';

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

beforeEach(() => {
  vi.useFakeTimers();
  h.data = undefined;
  h.effects = [];
  h.invoke.mockReset();
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe('useControlData', () => {
  it('reports initial load failures and clears them after a successful refresh', async () => {
    h.invoke.mockImplementation(async (channel: string) => {
      if (channel === 'state:get') throw new Error('state down');
      if (channel === 'app:info') return { version: '1.0.0' };
      return 'ok';
    });
    const api = useControlData();
    const cleanups = h.effects.map((effect) => effect()).filter((value) => typeof value === 'function');
    await flush();
    expect(h.data?.error).toBe('앱 상태를 불러오지 못했습니다: Error: state down');
    expect(h.data?.appVersion).toBe('1.0.0');
    expect(api.error).toBeNull();

    h.invoke.mockResolvedValueOnce({ profileEpoch: 0 });
    await api.refreshState();
    expect(h.data?.error).toBeNull();
    expect(h.data?.state).toEqual({ profileEpoch: 0 });
    for (const cleanup of cleanups) cleanup();
  });

  it('reports refresh failures without discarding the last error state', async () => {
    h.invoke.mockResolvedValue({});
    const api = useControlData();
    h.effects.map((effect) => effect());
    await flush();
    h.invoke.mockRejectedValueOnce(new Error('refresh down'));
    await expect(api.refreshState()).resolves.toBeUndefined();
    expect(h.data?.error).toBe('앱 상태를 다시 불러오지 못했습니다: Error: refresh down');
  });
});

describe('useControlData failure envelopes', () => {
  it('surfaces resolved state:get failure envelopes instead of storing them as state', async () => {
    h.invoke.mockResolvedValue({ profileEpoch: 0 });
    const api = useControlData();
    h.effects.map((effect) => effect());
    await flush();
    h.invoke.mockResolvedValueOnce({ ok: false, error: 'state denied' });
    await expect(api.refreshState()).resolves.toBeUndefined();
    expect(h.data?.error).toBe('앱 상태를 다시 불러오지 못했습니다: state denied');
    expect(h.data?.state).toEqual({ profileEpoch: 0 });
  });
});
