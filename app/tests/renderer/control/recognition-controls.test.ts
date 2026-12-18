// RecognitionControls: resolved failure envelopes are surfaced and malformed catalog payloads never crash rendering.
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

import RecognitionControls from '../../../src/control/RecognitionControls';

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

function render(): ReturnType<typeof RecognitionControls> {
  h.cursor = 0;
  return RecognitionControls();
}

function runEffects(): void {
  const pending = h.effects;
  h.effects = [];
  for (const effect of pending) effect();
}

function nodeText(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join('');
  if (!node || typeof node !== 'object') return '';
  return nodeText((node as { props?: { children?: unknown } }).props?.children);
}

function findButton(node: unknown, label: string): { props: { onClick?: () => void } } | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findButton(child, label);
      if (found) return found;
    }
    return null;
  }
  if (!node || typeof node !== 'object') return null;
  const element = node as { type?: unknown; props?: { children?: unknown; onClick?: () => void } };
  if (element.type === 'button' && element.props?.children === label) return element;
  return findButton(element.props?.children, label);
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

describe('RecognitionControls', () => {
  it('surfaces resolved catalog failure envelopes instead of applying them as catalog data', async () => {
    h.invoke.mockResolvedValueOnce({ ok: false, error: '카탈로그 실패' });
    render();
    runEffects();
    await flush();
    expect(h.invoke).toHaveBeenCalledWith('recognition:catalog');
    expect(h.status).toMatchObject({
      failed: true,
      message: '인식 가능한 지도 목록을 불러오지 못했습니다: Error: 카탈로그 실패',
    });
    const tree = render();
    expect(findButton(tree, '적용하기')).not.toBeNull();
  });

  it('rejects malformed catalog payloads without crashing and surfaces layer failure envelopes', async () => {
    h.invoke.mockResolvedValueOnce({ maps: 'not-a-list', floors: [] });
    render();
    runEffects();
    await flush();
    expect(h.status).toMatchObject({
      failed: true,
      message: '인식 가능한 지도 목록을 불러오지 못했습니다: Error: 인식 가능한 지도 목록 응답 형식 오류',
    });
    expect(findButton(render(), '적용하기')).not.toBeNull();

    h.slots = [];
    h.cursor = 0;
    h.status = undefined;
    h.statusActions = [];
    h.effects = [];
    h.invoke.mockResolvedValueOnce({
      maps: [{ id: 2, name: '테이바트' }],
      floors: [{ id: 1, group_id: 0, name: '몬드' }],
    });
    render();
    runEffects();
    await flush();
    expect(nodeText(render())).toContain('테이바트');
    h.invoke.mockResolvedValueOnce({ error: '층 모드 오류' });
    findButton(render(), '적용하기')?.props.onClick?.();
    await flush();
    expect(h.status).toMatchObject({ failed: true, message: '층 모드 오류' });
  });
});
