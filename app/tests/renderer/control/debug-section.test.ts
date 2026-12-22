// DebugSection 동작 테스트: 초기 설정 조회 실패를 상태 메시지로 알리되 토글은 계속 사용할 수 있다.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  slots: [] as unknown[],
  cursor: 0,
  status: undefined as { busy: boolean; failed: boolean; message: string } | undefined,
  statusActions: [] as Array<{ type: string }>,
  invoke: vi.fn(async (_channel: string, _payload?: unknown): Promise<unknown> => ({ ok: true })),
  effects: [] as Array<() => void | (() => void)>,
}));

vi.mock('react', async () => {
  const actual = await vi.importActual<typeof import('react')>('react');
  return {
    ...actual,
    useState: (initial: unknown) => {
      const index = h.cursor;
      h.cursor += 1;
      if (!(index in h.slots)) h.slots[index] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
      const setState = (next: unknown): void => {
        h.slots[index] = typeof next === 'function' ? (next as (prev: unknown) => unknown)(h.slots[index]) : next;
      };
      return [h.slots[index], setState];
    },
    useReducer: (
      reducer: (state: Record<string, unknown>, action: { type: string }) => Record<string, unknown>,
      initial: Record<string, unknown>,
    ) => {
      if (h.status === undefined) h.status = initial as unknown as typeof h.status;
      const dispatch = (action: { type: string }): void => {
        h.statusActions.push(action);
        h.status = reducer(h.status as unknown as Record<string, unknown>, action) as unknown as typeof h.status;
      };
      return [h.status, dispatch];
    },
    useEffect: (effect: () => void | (() => void)) => {
      h.effects.push(effect);
    },
  };
});

vi.mock('../../../src/bridge', () => ({ bridge: { invoke: h.invoke } }));

import DebugSection from '../../../src/control/DebugSection';

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

function render(state: Record<string, unknown> | null = null): ReturnType<typeof DebugSection> {
  h.cursor = 0;
  return DebugSection({ state });
}

function runEffects(): void {
  const pending = h.effects;
  h.effects = [];
  for (const effect of pending) effect();
}

function findSwitch(node: unknown): {
  props: {
    'aria-checked'?: boolean;
    disabled?: boolean;
    onClick?: () => void;
  };
} | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findSwitch(child);
      if (found) return found;
    }
    return null;
  }
  if (!node || typeof node !== 'object') return null;
  const element = node as { type?: unknown; props?: { role?: unknown; children?: unknown; 'aria-checked'?: boolean; disabled?: boolean; onClick?: () => void } };
  if (element.type === 'button' && element.props?.role === 'switch') return element;
  return findSwitch(element.props?.children);
}

beforeEach(() => {
  h.slots = [];
  h.cursor = 0;
  h.status = undefined;
  h.statusActions = [];
  h.effects = [];
  h.invoke.mockReset();
  h.invoke.mockResolvedValue({ ok: true });
});

describe('DebugSection', () => {
  it('reports initial fetch rejection and keeps the toggle usable', async () => {
    h.invoke.mockRejectedValueOnce(new Error('fetch down'));
    render();
    runEffects();
    await flush();

    const toggleSwitch = findSwitch(render());
    expect(h.invoke).toHaveBeenCalledWith('debug:capture_overlay');
    expect(h.status).toMatchObject({
      failed: true,
      message: '현재 설정을 불러오지 못했습니다: Error: fetch down',
    });
    expect(toggleSwitch?.props.disabled).toBe(false);
    expect(toggleSwitch?.props['aria-checked']).toBe(false);

    h.invoke.mockResolvedValueOnce({ ok: true, enabled: true });
    toggleSwitch?.props.onClick?.();
    await flush();
    expect(h.invoke).toHaveBeenLastCalledWith('debug:capture_overlay', { enabled: true });
    expect(h.status).toMatchObject({ failed: false });
    expect(findSwitch(render())?.props['aria-checked']).toBe(true);
  });

  it('reports error envelopes from initial fetch without disabling the toggle', async () => {
    h.invoke.mockResolvedValueOnce({ ok: false, error: '조회 실패' });
    render();
    runEffects();
    await flush();

    const toggleSwitch = findSwitch(render());
    expect(h.status).toMatchObject({ failed: true, message: '조회 실패' });
    expect(toggleSwitch?.props.disabled).toBe(false);
  });

  it('accepts valid debug snapshot values and ignores malformed ones', async () => {
    runEffects();
    await flush();
    render({ debug: { captureOverlay: true } });
    runEffects();
    await flush();
    expect(findSwitch(render({ debug: { captureOverlay: true } }))?.props['aria-checked']).toBe(true);

    h.slots = [];
    h.cursor = 0;
    h.effects = [];
    render({ debug: { captureOverlay: 'yes' } });
    runEffects();
    await flush();
    expect(findSwitch(render({ debug: { captureOverlay: 'yes' } }))?.props['aria-checked']).toBe(false);
  });
});
