// DiagnosticsSection: resolved failure envelopes are surfaced for load and copy instead of becoming empty logs/success.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  slots: [] as unknown[],
  cursor: 0,
  status: undefined as { busy: boolean; failed: boolean; message: string } | undefined,
  invoke: vi.fn(async (_channel: string, _payload?: unknown): Promise<unknown> => ({ ok: true })),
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
        h.status = reducer(h.status as unknown as Record<string, unknown>, action) as unknown as typeof h.status;
      };
      return [h.status, dispatch];
    },
  };
});

vi.mock('../../../src/bridge', () => ({ bridge: { invoke: h.invoke } }));

import DiagnosticsSection from '../../../src/control/DiagnosticsSection';

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

function render(): ReturnType<typeof DiagnosticsSection> {
  h.cursor = 0;
  return DiagnosticsSection();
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
  h.invoke.mockReset();
  h.invoke.mockResolvedValue({ ok: true });
});

describe('DiagnosticsSection', () => {
  it('reports load failure envelopes and accepts validated log rows on success', async () => {
    h.invoke.mockResolvedValueOnce({ ok: false, reason: 'db locked' });
    findButton(render(), '최근 로그 불러오기')?.props.onClick?.();
    await flush();
    expect(h.invoke).toHaveBeenCalledWith('logs:recent', { limit: 300 });
    expect(h.status).toMatchObject({ failed: true, message: '로그를 불러오지 못했습니다: Error: db locked' });
    expect(h.slots[0]).toBeNull();

    const rows = [{ t: new Date(2024, 0, 2, 3, 4, 5).getTime(), level: 'INFO', scope: 'engine', message: 'ok' }];
    h.invoke.mockResolvedValueOnce({ ok: true, rows });
    findButton(render(), '최근 로그 불러오기')?.props.onClick?.();
    await flush();
    expect(h.slots[0]).toEqual(rows);
    expect(h.status).toMatchObject({ failed: false, message: '' });
    expect(nodeText(render())).toContain('INFO engine ok');
  });

  it('surfaces failure envelopes when copying logs through the fetch path', async () => {
    h.invoke.mockResolvedValueOnce({ error: '로그 읽기 실패' });
    findButton(render(), '클립보드로 복사')?.props.onClick?.();
    await flush();
    expect(h.status).toMatchObject({ failed: true, message: '복사 실패: Error: 로그 읽기 실패' });
  });
});
