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

function collectCheckboxes(node: unknown, out: unknown[] = []): unknown[] {
  if (Array.isArray(node)) {
    for (const child of node) collectCheckboxes(child, out);
    return out;
  }
  if (!node || typeof node !== 'object') return out;
  const element = node as { type?: unknown; props?: { type?: unknown; children?: unknown } };
  if (typeof element.type === 'function') return collectCheckboxes((element.type as (props: unknown) => unknown)(element.props), out);
  if (element.type === 'input' && element.props?.type === 'checkbox') out.push(element);
  return collectCheckboxes(element.props?.children, out);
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

  it('expands regions by default but keeps item groups collapsed until clicked', () => {
    const previous = h.labels;
    h.labels = [
      { label_id: 1, name: '워프 지점', parent_id: 0, regions: [] },
      { label_id: 2, name: '일곱신상', parent_id: 1, regions: [{ map_id: 2, area_id: 1, name: '몬드' }] },
    ];
    try {
      const tree = LabelSearchSection();
      // 국가(지역) + 항목 그룹 체크박스만 보이고 개별 마커 체크박스는 접혀 있어야 한다.
      expect(collectCheckboxes(tree)).toHaveLength(2);
      const serialized = JSON.stringify(tree);
      expect(serialized).toContain('"aria-expanded":true');
      expect(serialized).toContain('"aria-expanded":false');
      expect(serialized).toContain('워프 지점');
      expect(serialized).not.toContain('일곱신상');
    } finally {
      h.labels = previous;
    }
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
