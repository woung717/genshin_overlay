// LabelSearchSection 필터 토글 실패가 조용히 무시되지 않고 상태 메시지로 표시되는지 검증.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  slots: [] as unknown[],
  cursor: 0,
  invoke: vi.fn(async (_channel: string, _payload?: unknown): Promise<unknown> => ({ ok: true })),
  labels: [{ label_id: 1, name: '상자', parent_id: 0, regions: [{ map_id: 2, area_id: 1, name: '몬드' }] }],
  filters: {} as Record<string, boolean>,
  panel: { opacity: 0.9, markerSize: 1, hideCollected: false, regionFilters: {} as Record<string, boolean> },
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
  };
});

vi.mock('../../../src/bridge', () => ({ bridge: { invoke: h.invoke } }));
vi.mock('../../../src/store', () => ({
  useApp: (selector: (state: { labels: typeof h.labels; filters: Record<string, boolean>; panel: typeof h.panel }) => unknown) =>
    selector({ labels: h.labels, filters: h.filters, panel: h.panel }),
}));

import LabelSearchSection from '../../../src/control/LabelSearchSection';

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

function findCheckbox(node: unknown): { props: { onChange?: (e: { target: { checked: boolean } }) => void } } | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findCheckbox(child);
      if (found) return found;
    }
    return null;
  }
  if (!node || typeof node !== 'object') return null;
  const element = node as { type?: unknown; props?: { type?: unknown; children?: unknown; onChange?: (e: { target: { checked: boolean } }) => void } };
  if (typeof element.type === 'function') return findCheckbox((element.type as (props: unknown) => unknown)(element.props));
  if (element.type === 'input' && element.props?.type === 'checkbox') return element;
  return findCheckbox(element.props?.children);
}

beforeEach(() => {
  h.slots = [];
  h.cursor = 0;
  h.invoke.mockReset();
  h.invoke.mockResolvedValue({ ok: true });
});

describe('LabelSearchSection', () => {
  it('surfaces filter toggle rejections without changing local filter state', async () => {
    const tree = LabelSearchSection();
    const checkbox = findCheckbox(tree);
    h.invoke.mockRejectedValueOnce(new Error('ipc down'));
    checkbox?.props.onChange?.({ target: { checked: false } });
    await flush();
    expect(h.invoke).toHaveBeenCalledWith('filters:region', { map_id: 2, area_id: 1, label_ids: [1], enabled: false });
    expect(h.slots[1]).toBe('필터 변경 실패: Error: ipc down');
    expect(h.filters).toEqual({});
  });

  it('surfaces filter toggle error envelopes and clears the error on retry', async () => {
    const tree = LabelSearchSection();
    const checkbox = findCheckbox(tree);
    h.invoke.mockResolvedValueOnce({ ok: false, reason: 'denied' });
    checkbox?.props.onChange?.({ target: { checked: false } });
    await flush();
    expect(h.slots[1]).toBe('denied');

    h.invoke.mockResolvedValueOnce({ ok: true });
    checkbox?.props.onChange?.({ target: { checked: false } });
    await flush();
    expect(h.slots[1]).toBe('');
  });
});
