// useLoginToast 직접 테스트: 미연결 안내 상시 표시·숨김 저장·지도창 열기 성공/실패 처리.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  state: undefined as { suppressed: boolean; error: string | null } | undefined,
  effects: [] as Array<() => void | (() => void)>,
  sync: { state: 'disconnected' as string, account_known: false, last_error: null as string | null },
  invoke: vi.fn(async () => ({ ok: true })),
  storage: new Map<string, string>(),
}));

vi.mock('react', async () => {
  const actual = await vi.importActual<typeof import('react')>('react');
  return {
    ...actual,
    useReducer: (
      reducer: (state: { suppressed: boolean; error: string | null }, action: { type: string; message?: string }) => { suppressed: boolean; error: string | null },
      initial: { suppressed: boolean; error: string | null },
    ) => {
      if (h.state === undefined) h.state = initial;
      const dispatch = (action: { type: string; message?: string }): void => {
        h.state = reducer(h.state as { suppressed: boolean; error: string | null }, action);
      };
      return [h.state, dispatch];
    },
    useEffect: (effect: () => void | (() => void)) => { h.effects.push(effect); },
  };
});

vi.mock('../../../src/bridge', () => ({ bridge: { invoke: h.invoke } }));
vi.mock('../../../src/store', () => ({
  useApp: (selector: (state: { sync: typeof h.sync }) => unknown) => selector({ sync: h.sync }),
}));

import { useLoginToast } from '../../../src/control/hooks/useLoginToast';

function renderToast() {
  h.effects = [];
  return useLoginToast();
}

function runEffects(): void {
  const pending = h.effects;
  h.effects = [];
  for (const effect of pending) effect();
}

function showToast(): ReturnType<typeof useLoginToast> {
  h.state = undefined;
  h.effects = [];
  h.sync = { state: 'disconnected', account_known: false, last_error: null };
  renderToast();
  runEffects();
  const api = renderToast();
  expect(api.visible).toBe(true);
  return api;
}

beforeEach(() => {
  vi.useFakeTimers();
  h.state = undefined;
  h.effects = [];
  h.storage.clear();
  h.invoke.mockReset();
  h.invoke.mockResolvedValue({ ok: true });
  h.sync = { state: 'disconnected', account_known: false, last_error: null };
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => h.storage.get(key) ?? null,
    setItem: (key: string, value: string) => { h.storage.set(key, value); },
  });
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('useLoginToast', () => {
  it('stays visible whenever the account is not known', () => {
    const api = showToast();
    runEffects();
    vi.advanceTimersByTime(60_000);
    expect(renderToast().visible).toBe(true);
    expect(api.visible).toBe(true);
  });

  it('does not show the toast when the account is already known', () => {
    h.sync = { state: 'account_unknown', account_known: true, last_error: '로그인 필요' };
    expect(renderToast().visible).toBe(false);
  });

  it('hides immediately when the account becomes known', () => {
    showToast();
    runEffects();
    h.sync = { ...h.sync, account_known: true };
    expect(renderToast().visible).toBe(false);
  });

  it('opens the map window without hiding while still logged out and surfaces errors', async () => {
    const api = showToast();
    runEffects();
    await api.openManager();
    expect(h.invoke).toHaveBeenCalledWith('hoyolab_manager:open');
    expect(renderToast()).toMatchObject({ visible: true, error: null });

    h.invoke.mockResolvedValueOnce({ error: '열기 실패' });
    await api.openManager();
    expect(renderToast()).toMatchObject({ visible: true, error: '열기 실패' });

    h.invoke.mockResolvedValueOnce({ ok: false });
    await api.openManager();
    expect(renderToast()).toMatchObject({ visible: true, error: 'HoYoLAB 관리 창을 열지 못했습니다.' });

    h.invoke.mockRejectedValueOnce(new Error('boom'));
    await api.openManager();
    expect(renderToast()).toMatchObject({ visible: true, error: 'HoYoLAB 관리 창을 열지 못했습니다: Error: boom' });
  });

  it('suppresses the toast permanently through storage', () => {
    const api = showToast();
    api.suppress();
    expect(renderToast().visible).toBe(false);
    expect(h.storage.size).toBe(1);

    h.state = undefined;
    h.effects = [];
    expect(renderToast().visible).toBe(false);
  });
});
