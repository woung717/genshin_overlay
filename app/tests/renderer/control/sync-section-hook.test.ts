// useSyncSection 훅의 follow 액션 결과 처리(fail envelope 시 상태 미변경)를 React 렌더 없이 검증.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  state: undefined as unknown,
  actions: [] as Array<{ type: string; [key: string]: unknown }>,
  invoke: vi.fn(async (_channel: string, _payload?: unknown): Promise<unknown> => ({ ok: true })),
  setSync: vi.fn(),
}));

vi.mock('react', async () => {
  const actual = await vi.importActual<typeof import('react')>('react');
  return {
    ...actual,
    useReducer: (reducer: (state: unknown, action: { type: string }) => unknown, initial: unknown) => {
      if (h.state === undefined) h.state = initial;
      const dispatch = (action: { type: string }): void => {
        h.actions.push(action);
        h.state = reducer(h.state, action);
      };
      return [h.state, dispatch];
    },
    useEffect: () => undefined,
  };
});

vi.mock('../../../src/bridge', () => ({ bridge: { invoke: h.invoke } }));
vi.mock('../../../src/store', () => {
  const useApp = (selector: (state: {
    sync: { state: string; account: string | null; account_known: boolean; last_error: string | null; pending_writes: number; interval_missing: string | null };
    hoyolabMap: Record<string, unknown>;
    profile: null;
  }) => unknown) => selector({
    sync: { state: 'ready', account: null, account_known: false, last_error: null, pending_writes: 0, interval_missing: null },
    hoyolabMap: {},
    profile: null,
  });
  useApp.getState = () => ({ setSync: h.setSync });
  return { useApp };
});

import { useSyncSection } from '../../../src/control/hooks/useSyncSection';

function resetHook(): void {
  h.state = undefined;
  h.actions = [];
  h.invoke.mockReset();
  h.setSync.mockReset();
}

beforeEach(resetHook);

describe('useSyncSection post-action refresh', () => {
  it('reports action success then surfaces refresh failure with a distinct message', async () => {
    h.invoke.mockImplementation(async (channel: string) => {
      if (channel === 'sync:refresh') return { ok: true, collected: 3 };
      if (channel === 'state:get') throw new Error('refresh down');
      return { ok: true };
    });
    const api = useSyncSection();
    await api.refresh();
    expect(h.invoke).toHaveBeenCalledWith('sync:refresh', undefined);
    expect(h.invoke).toHaveBeenCalledWith('state:get');
    expect(h.actions).toContainEqual({
      type: 'success',
      message: 'HoYoLAB 수집 기록을 불러왔습니다 (3개).',
    });
    expect(h.actions).toContainEqual({
      type: 'fail',
      message: '동기화 상태를 새로 고치지 못했습니다: Error: refresh down',
    });
    expect(h.state).toMatchObject({
      failed: true,
      message: '동기화 상태를 새로 고치지 못했습니다: Error: refresh down',
    });
  });

  it('applies refreshed sync state without marking the action failed', async () => {
    h.invoke.mockImplementation(async (channel: string) => {
      if (channel === 'sync:refresh') return { ok: true, collected: 1 };
      if (channel === 'state:get') {
        return {
          sync: {
            state: 'ready', account: null, account_known: false, last_error: null,
            pending_writes: 0, interval_missing: null,
          },
        };
      }
      return { ok: true };
    });
    const api = useSyncSection();
    await api.refresh();
    expect(h.setSync).toHaveBeenCalledWith({
      state: 'ready', account: null, account_name: null, account_known: false,
      last_error: null, pending_writes: 0, interval_missing: null, page_map_id: null,
    });
    expect(h.state).toMatchObject({ failed: false, message: 'HoYoLAB 수집 기록을 불러왔습니다 (1개).' });
  });

  it('treats resolved state:get failure envelopes as refresh failures', async () => {
    h.invoke.mockImplementation(async (channel: string) => {
      if (channel === 'sync:refresh') return { ok: true, collected: 2 };
      if (channel === 'state:get') return { ok: false, error: 'state denied' };
      return { ok: true };
    });
    const api = useSyncSection();
    await api.refresh();
    expect(h.actions).toContainEqual({
      type: 'success',
      message: 'HoYoLAB 수집 기록을 불러왔습니다 (2개).',
    });
    expect(h.actions).toContainEqual({
      type: 'fail',
      message: '동기화 상태를 새로 고치지 못했습니다: Error: state denied',
    });
  });

  it('does not refresh when the sync action itself fails', async () => {
    h.invoke.mockResolvedValueOnce({ ok: false, error: 'action denied' });
    const api = useSyncSection();
    await api.refresh();
    expect(h.invoke).toHaveBeenCalledTimes(1);
    expect(h.invoke).toHaveBeenCalledWith('sync:refresh', undefined);
    expect(h.setSync).not.toHaveBeenCalled();
    expect(h.actions).toContainEqual({ type: 'fail', message: 'action denied' });
  });
});
