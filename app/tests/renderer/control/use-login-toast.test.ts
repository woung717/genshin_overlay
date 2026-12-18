// useLoginToast 직접 테스트: 계정 미확인 안내 표시·자동 닫힘·관리 창 열기 성공/실패 처리.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LOGIN_TOAST_VISIBLE_MS } from '../../../src/time';

const h = vi.hoisted(() => ({
  state: undefined as { shown: boolean; visible: boolean; error: string | null } | undefined,
  effects: [] as Array<() => void | (() => void)>,
  sync: { state: 'disconnected' as string, account_known: false, last_error: null as string | null },
  invoke: vi.fn(async () => ({ ok: true })),
}));

vi.mock('react', async () => {
  const actual = await vi.importActual<typeof import('react')>('react');
  return {
    ...actual,
    useReducer: (reducer: (state: { shown: boolean; visible: boolean; error: string | null }, action: { type: string; message?: string }) => { shown: boolean; visible: boolean; error: string | null }, initial: { shown: boolean; visible: boolean; error: string | null }) => {
      if (h.state === undefined) h.state = initial;
      const dispatch = (action: { type: string; message?: string }): void => { h.state = reducer(h.state as { shown: boolean; visible: boolean; error: string | null }, action); };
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
  h.sync = { state: 'account_unknown', account_known: false, last_error: '로그인 필요' };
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
  h.invoke.mockReset();
  h.invoke.mockResolvedValue({ ok: true });
  h.sync = { state: 'disconnected', account_known: false, last_error: null };
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe('useLoginToast', () => {
  it('starts hidden and shows once after account_unknown is reported', () => {
    const initial = renderToast();
    expect(initial.visible).toBe(false);
    const shown = showToast();
    expect(shown.visible).toBe(true);
    runEffects();
    vi.advanceTimersByTime(LOGIN_TOAST_VISIBLE_MS);
    expect(renderToast().visible).toBe(false);
  });

  it('does not show account_unknown toast when account is already known', () => {
    h.state = undefined;
    h.effects = [];
    h.sync = { state: 'account_unknown', account_known: true, last_error: '로그인 필요' };
    renderToast();
    runEffects();
    expect(renderToast().visible).toBe(false);
  });

  it('hides immediately when the account becomes known', () => {
    showToast();
    runEffects();
    h.sync = { ...h.sync, account_known: true };
    const api = renderToast();
    expect(api.visible).toBe(true);
    runEffects();
    expect(renderToast().visible).toBe(false);
  });

  it('opens the management window and hides only on success', async () => {
    const api = showToast();
    runEffects();
    await api.openManager();
    expect(h.invoke).toHaveBeenCalledWith('hoyolab_manager:open');
    expect(renderToast()).toMatchObject({ visible: false, error: null });

    const again = showToast();
    runEffects();
    h.invoke.mockResolvedValueOnce({ error: '열기 실패' });
    await again.openManager();
    expect(renderToast()).toMatchObject({ visible: true, error: '열기 실패' });

    h.invoke.mockResolvedValueOnce({ ok: false });
    await again.openManager();
    expect(renderToast()).toMatchObject({ visible: true, error: 'HoYoLAB 관리 창을 열지 못했습니다.' });

    h.invoke.mockRejectedValueOnce(new Error('boom'));
    await again.openManager();
    expect(renderToast()).toMatchObject({ visible: true, error: 'HoYoLAB 관리 창을 열지 못했습니다: Error: boom' });
  });

  it('dismisses through the returned dismiss callback', () => {
    const api = showToast();
    api.dismiss();
    expect(renderToast().visible).toBe(false);
  });
});
