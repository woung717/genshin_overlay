// MapCalibrationSection 동작 테스트: 액션 실패만 체크박스를 되돌리고, 새로고침 실패는 별도 안내만 남긴다.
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

import MapCalibrationSection from '../../../src/control/MapCalibrationSection';

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

function nodeText(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join('');
  if (!node || typeof node !== 'object') return '';
  return nodeText((node as { props?: { children?: unknown } }).props?.children);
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

describe('MapCalibrationSection', () => {
  it('reverts the optimistic toggle only when the action invoke fails', async () => {
    const tree = MapCalibrationSection({ state: null, onRefresh: async () => undefined });
    const toggleSwitch = findSwitch(tree);
    h.invoke.mockResolvedValueOnce({ ok: false, error: 'denied' });
    toggleSwitch?.props.onClick?.();
    await flush();
    expect(h.invoke).toHaveBeenCalledWith('map_calibration:settings', { enabled: true });
    expect(h.slots[0]).toBe(false);
    expect(h.status).toMatchObject({ failed: true, message: 'denied' });
  });

  it('keeps the committed toggle when the action succeeds but post-action refresh fails', async () => {
    const onRefresh = vi.fn(async () => { throw new Error('refresh down'); });
    const tree = MapCalibrationSection({ state: null, onRefresh });
    const toggleSwitch = findSwitch(tree);
    toggleSwitch?.props.onClick?.();
    await flush();
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(h.slots[0]).toBe(true);
    expect(h.status).toMatchObject({ failed: true, message: '상태를 새로 고치지 못했습니다: Error: refresh down' });
  });
});

describe('MapCalibrationSection snapshot validation', () => {
  it('renders safely and uses defaults for malformed calibration snapshot data', () => {
    const tree = MapCalibrationSection({
      state: {
        calibration: {
          enabled: 'yes', pairs: 'many', maps: 'bad', current: 'oops',
          lastIcons: { at: 1, count: 1, kinds: null }, lastReject: 42,
        },
      },
      onRefresh: async () => undefined,
    });
    expect(findSwitch(tree)?.props.disabled).toBe(true);
    const rendered = nodeText(tree);
    expect(rendered).toContain('캐시 초기화 (0개)');
    expect(rendered).not.toContain('캐싱된 데이터');
    expect(rendered).not.toContain('지도에서 학습했습니다');
    expect(rendered).not.toContain('아직 이 지도에 적용된 맞춤이 없습니다');
    expect(rendered).not.toContain('아직 찾은 지도 아이콘이 없습니다');
    expect(rendered).not.toContain('마지막으로 안 쓴 이유');
  });

  it('applies a valid calibration snapshot through the typed parser', () => {
    const state = {
      calibration: {
        enabled: true, pairs: 4,
        maps: [{ mapId: 2, floorId: null, pairs: 4, updatedAt: 100 }],
        current: null, lastIcons: null, lastReject: null,
      },
    };
    h.cursor = 0;
    MapCalibrationSection({ state, onRefresh: async () => undefined });
    const effects = h.effects;
    h.effects = [];
    for (const effect of effects) effect();
    h.cursor = 0;
    const tree = MapCalibrationSection({ state, onRefresh: async () => undefined });
    expect(findSwitch(tree)?.props['aria-checked']).toBe(true);
    expect(nodeText(tree)).toContain('캐시 초기화 (4개)');
  });
});
