// ProfilesSection/ImportExportSection 액션 실패(예외/오류 봉투)가 상태 메시지와 alert로 surfaced되는지 검증.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  slots: [] as unknown[],
  cursor: 0,
  invoke: vi.fn(async (_channel: string, _payload?: unknown): Promise<unknown> => ({ ok: true })),
  profile: { id: 'p1', name: '기본', kind: 'local', account_id: null },
  profiles: [] as unknown[],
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
  useApp: (selector: (state: { profile: typeof h.profile; profiles: unknown[] }) => unknown) =>
    selector({ profile: h.profile, profiles: h.profiles }),
}));

import ProfilesSection from '../../../src/control/ProfilesSection';
import ImportExportSection from '../../../src/control/ImportExportSection';

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

function renderElement(render: () => unknown): unknown {
  h.cursor = 0;
  return render();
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
  h.invoke.mockReset();
  h.invoke.mockResolvedValue({ ok: true });
});

describe('section action error handling', () => {
  it('ProfilesSection catches rejected invoke and exposes failed status', async () => {
    const tree = renderElement(() => ProfilesSection());
    const undo = findButton(tree, '마지막 변경 되돌리기');
    expect(undo?.props.onClick).toBeTypeOf('function');
    h.invoke.mockRejectedValueOnce(new Error('boom'));
    undo?.props.onClick?.();
    await flush();
    expect(h.invoke).toHaveBeenCalledWith('undo', undefined);
    expect(h.slots[1]).toBe('실패: Error: boom');
    expect(h.slots[2]).toBe(true);

    h.invoke.mockResolvedValueOnce({ ok: false, reason: 'denied' });
    undo?.props.onClick?.();
    await flush();
    expect(h.slots[1]).toBe('denied');
    expect(h.slots[2]).toBe(true);

    h.invoke.mockResolvedValueOnce({ ok: true });
    undo?.props.onClick?.();
    await flush();
    expect(h.slots[1]).toBe('완료');
    expect(h.slots[2]).toBe(false);
  });

  it('ImportExportSection catches rejected invoke and exposes failed status', async () => {
    const tree = renderElement(() => ImportExportSection());
    const backup = findButton(tree, '전체 기록 백업하기');
    expect(backup?.props.onClick).toBeTypeOf('function');
    h.invoke.mockRejectedValueOnce(new Error('disk full'));
    backup?.props.onClick?.();
    await flush();
    expect(h.invoke).toHaveBeenCalledWith('profiles:backup');
    expect(h.slots[0]).toBe('실패: Error: disk full');
    expect(h.slots[1]).toBe(true);

    h.invoke.mockResolvedValueOnce({ ok: true });
    backup?.props.onClick?.();
    await flush();
    expect(h.slots[0]).toBe('저장했어요.');
    expect(h.slots[1]).toBe(false);
  });
});
