// useSyncSection 훅의 follow 액션 결과 처리(fail envelope 시 상태 미변경)를 React 렌더 없이 검증.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  state: undefined as unknown,
  actions: [] as Array<{ type: string; [key: string]: unknown }>,
  invoke: vi.fn(async (_channel: string, _payload?: unknown): Promise<unknown> => ({ ok: true })),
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
vi.mock('../../../src/store', () => ({
  useApp: (selector: (state: {
    sync: { state: string; account: string | null; account_known: boolean; last_error: string | null; pending_writes: number; interval_missing: string | null };
    hoyolabMap: Record<string, unknown>;
    profile: null;
  }) => unknown) => selector({
    sync: { state: 'ready', account: null, account_known: false, last_error: null, pending_writes: 0, interval_missing: null },
    hoyolabMap: {},
    profile: null,
  }),
}));

import { useSyncSection } from '../../../src/control/hooks/useSyncSection';

function resetHook(): void {
  h.state = undefined;
  h.actions = [];
  h.invoke.mockReset();
}

beforeEach(resetHook);

describe('useSyncSection follow action', () => {
  it('does not change follow state on resolved error envelope and surfaces failure', async () => {
    h.invoke.mockResolvedValueOnce({ error: 'follow denied' });
    const api = useSyncSection();
    await api.toggleFollow(true);
    expect(h.invoke).toHaveBeenCalledWith('sync:follow', { enabled: true });
    expect(h.actions).toContainEqual({ type: 'begin' });
    expect(h.actions).toContainEqual({ type: 'fail', message: 'follow denied' });
    expect(h.actions.some((action) => action.type === 'follow')).toBe(false);
    expect((h.state as { follow: boolean; failed: boolean; message: string }).follow).toBe(false);
    expect((h.state as { failed: boolean }).failed).toBe(true);
  });

  it('treats ok:false and missing responses as failure', async () => {
    h.invoke.mockResolvedValueOnce({ ok: false, reason: 'denied' });
    const api = useSyncSection();
    await api.toggleFollow(false);
    expect(h.actions).toContainEqual({ type: 'fail', message: 'denied' });
    expect(h.actions.some((action) => action.type === 'follow')).toBe(false);

    resetHook();
    h.invoke.mockResolvedValueOnce(undefined);
    const api2 = useSyncSection();
    await api2.toggleFollow(true);
    expect(h.actions).toContainEqual({ type: 'fail', message: '자동 따라가기 설정 실패' });
    expect(h.actions.some((action) => action.type === 'follow')).toBe(false);
  });

  it('updates follow state on valid success and converts rejection to failure', async () => {
    h.invoke.mockResolvedValueOnce({ ok: true, enabled: true });
    const api = useSyncSection();
    await api.toggleFollow(true);
    expect(h.actions).toContainEqual({ type: 'follow', follow: true });
    expect(h.actions).toContainEqual({
      type: 'success',
      message: '게임 위치를 HoYoLAB 지도에 자동으로 따라가게 했어요.',
    });
    expect((h.state as { follow: boolean; failed: boolean }).follow).toBe(true);

    resetHook();
    h.invoke.mockRejectedValueOnce(new Error('boom'));
    const api2 = useSyncSection();
    await api2.toggleFollow(false);
    expect(h.actions).toContainEqual({ type: 'fail', message: '설정 실패: Error: boom' });
    expect(h.actions.some((action) => action.type === 'follow')).toBe(false);
  });
});
