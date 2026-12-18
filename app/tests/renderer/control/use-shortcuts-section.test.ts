// useShortcutsSection 직접 테스트: 초기 단축키/입력 상태 조회·폴링·저장·클릭 모드 전환.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  state: undefined as Record<string, unknown> | undefined,
  actions: [] as Array<{ type: string; [key: string]: unknown }>,
  effects: [] as Array<() => void | (() => void)>,
  invoke: vi.fn(async (_channel: string, _payload?: unknown): Promise<unknown> => ({ ok: true })),
}));

vi.mock('react', async () => {
  const actual = await vi.importActual<typeof import('react')>('react');
  return {
    ...actual,
    useReducer: (
      reducer: (state: Record<string, unknown>, action: { type: string }) => Record<string, unknown>,
      initialArg: unknown,
    ) => {
      if (h.state === undefined) h.state = initialArg as Record<string, unknown>;
      const dispatch = (action: { type: string }): void => {
        h.actions.push(action);
        h.state = reducer(h.state as Record<string, unknown>, action);
      };
      return [h.state, dispatch];
    },
    useEffect: (effect: () => void | (() => void)) => {
      h.effects.push(effect);
    },
  };
});

vi.mock('../../../src/bridge', () => ({ bridge: { invoke: h.invoke } }));

import { useShortcutsSection } from '../../../src/control/hooks/useShortcutsSection';
import { ko } from '../../../src/i18n.ko';
import { INPUT_STATUS_POLL_MS } from '../../../src/time';

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

beforeEach(() => {
  h.state = undefined;
  h.actions = [];
  h.effects = [];
  h.invoke.mockReset();
  h.invoke.mockResolvedValue({ ok: true });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useShortcutsSection', () => {
  it('loads initial shortcuts and polls updated input status', async () => {
    vi.useFakeTimers();
    let stateCalls = 0;
    h.invoke.mockImplementation(async (channel: string) => {
      if (channel !== 'state:get') return { ok: true };
      stateCalls += 1;
      if (stateCalls === 1) {
        return {
          shortcuts: { toggle: 'CommandOrControl+Alt+O', quit: 'CommandOrControl+Alt+Q' },
          input: { clickChord: 'Ctrl', clickMode: false, healthy: true, receiving: true, state: 1 },
        };
      }
      return { input: { clickChord: 'Alt', clickMode: true, healthy: true, receiving: false, state: 4 } };
    });
    const api = useShortcutsSection();
    expect(api.platform).toBe(api.mac ? 'darwin' : 'win32');
    const cleanup = h.effects[0]();
    await flush();
    expect(h.invoke).toHaveBeenCalledWith('state:get');
    expect(h.state).toMatchObject({
      toggle: 'CommandOrControl+Alt+O',
      quit: 'CommandOrControl+Alt+Q',
      saved: { toggle: 'CommandOrControl+Alt+O', quit: 'CommandOrControl+Alt+Q', clickChord: 'Ctrl' },
    });
    expect((h.state as { inputStatus?: { clickChord?: string } }).inputStatus?.clickChord).toBe('Ctrl');

    vi.advanceTimersByTime(INPUT_STATUS_POLL_MS);
    await flush();
    expect((h.state as { inputStatus?: { clickChord?: string; clickMode?: boolean } }).inputStatus)
      .toMatchObject({ clickChord: 'Alt', clickMode: true });
    expect(typeof cleanup).toBe('function');
    cleanup?.();
  });

  it('updates editable state and rejects invalid chord combinations locally', async () => {
    const api = useShortcutsSection();
    api.setToggle('Ctrl+Alt+O');
    api.setQuit('Ctrl+Alt+Q');
    const before = (h.state as { mask: number }).mask;
    api.toggleBit(1, true);
    expect(h.state).toMatchObject({ toggle: 'Ctrl+Alt+O', quit: 'Ctrl+Alt+Q' });
    expect((h.state as { mask: number }).mask).toBe(before | 1);
    api.toggleBit(1, false);
    expect((h.state as { mask: number }).mask).toBe(before & ~1);

    await api.apply('Ctrl+Alt+O', 'Ctrl+Alt+Q', 4);
    expect(h.invoke).not.toHaveBeenCalled();
    expect(h.state).toMatchObject({ failed: true });
    expect((h.state as { message: string }).message).toContain('Alt 단독');
  });

  it('applies shortcut settings and converts error envelopes into failure messages', async () => {
    const api = useShortcutsSection();
    const mask = (h.state as { mask: number }).mask;
    h.invoke.mockResolvedValueOnce({ error: 'denied' });
    await api.apply(' Ctrl+O ', ' Ctrl+Q ', mask);
    expect(h.invoke).toHaveBeenCalledWith('shortcuts:set', expect.objectContaining({
      toggle: 'Ctrl+O', quit: 'Ctrl+Q',
    }));
    expect(h.state).toMatchObject({ failed: true, message: 'denied' });

    h.invoke.mockResolvedValueOnce({
      ok: true, clickChord: 'Ctrl', shortcuts: { toggle: 'Ctrl+O', quit: 'Ctrl+Q' },
    });
    await api.apply('Ctrl+O', 'Ctrl+Q', mask);
    expect(h.state).toMatchObject({
      failed: false,
      message: ko.settings.shortcutApplyDone,
      saved: { toggle: 'Ctrl+O', quit: 'Ctrl+Q', clickChord: 'Ctrl' },
    });
  });

  it('toggles click mode and surfaces ok:false envelopes', async () => {
    const api = useShortcutsSection();
    h.invoke.mockResolvedValueOnce({ ok: false, reason: 'mode blocked' });
    await api.toggleClickMode();
    expect(h.invoke).toHaveBeenCalledWith('input:set_click_mode', {});
    expect(h.state).toMatchObject({ failed: true, message: 'mode blocked' });

    h.invoke.mockResolvedValueOnce({ ok: true, clickMode: true });
    await api.toggleClickMode();
    expect(h.state).toMatchObject({ failed: false, message: ko.settings.clickModeOn });
  });

  it('surfaces initial and polling load failures without noisy repeats', async () => {
    vi.useFakeTimers();
    h.invoke.mockRejectedValueOnce(new Error('offline'));
    const api = useShortcutsSection();
    const cleanup = h.effects[0]();
    await flush();
    expect(h.state).toMatchObject({
      failed: true,
      message: '단축키 설정을 불러오지 못했습니다: Error: offline',
    });

    h.invoke.mockRejectedValue(new Error('poll down'));
    vi.advanceTimersByTime(INPUT_STATUS_POLL_MS);
    await flush();
    expect(h.state).toMatchObject({
      failed: true,
      message: '입력 상태를 갱신하지 못했습니다: Error: poll down',
    });
    vi.advanceTimersByTime(INPUT_STATUS_POLL_MS);
    await flush();
    expect(h.actions.filter((action) => action.type === 'failed')).toHaveLength(2);
    expect(typeof api.ui.failed).toBe('boolean');
    cleanup?.();
  });

  it('converts rejected shortcut apply and click-mode invokes into failure status', async () => {
    const api = useShortcutsSection();
    const mask = (h.state as { mask: number }).mask;
    h.invoke.mockRejectedValueOnce(new Error('apply down'));
    await api.apply('Ctrl+O', 'Ctrl+Q', mask);
    expect(h.state).toMatchObject({ failed: true, message: '단축키 적용 실패: Error: apply down' });

    h.invoke.mockRejectedValueOnce(new Error('mode down'));
    await api.toggleClickMode();
    expect(h.state).toMatchObject({ failed: true, message: '클릭 모드 전환 실패: Error: mode down' });
  });
});

describe('useShortcutsSection failure envelopes', () => {
  it('surfaces resolved state:get failure envelopes for initial load and polling', async () => {
    vi.useFakeTimers();
    h.invoke.mockResolvedValueOnce({ ok: false, error: 'state denied' });
    const api = useShortcutsSection();
    const cleanup = h.effects[0]();
    await flush();
    expect(h.state).toMatchObject({
      failed: true,
      message: '단축키 설정을 불러오지 못했습니다: state denied',
    });
    h.invoke.mockResolvedValueOnce({ error: 'poll denied' });
    vi.advanceTimersByTime(INPUT_STATUS_POLL_MS);
    await flush();
    expect(h.state).toMatchObject({
      failed: true,
      message: '입력 상태를 갱신하지 못했습니다: poll denied',
    });
    expect(typeof api.ui.failed).toBe('boolean');
    cleanup?.();
  });
});
