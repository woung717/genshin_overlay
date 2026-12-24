// ProfilesSection 프로필 목록 액션 실패(예외/오류 봉투)와 생성/저장/불러오기 동작 검증.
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

function findControl(node: unknown, prop: string, value: string): { props: Record<string, (...args: any[]) => void> & Record<string, unknown> } | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findControl(child, prop, value);
      if (found) return found;
    }
    return null;
  }
  if (!node || typeof node !== 'object') return null;
  const element = node as { type?: unknown; props?: Record<string, unknown> };
  if (element.type && element.props && element.props[prop] === value) return element as never;
  return findControl(element.props?.children, prop, value);
}

beforeEach(() => {
  h.slots = [];
  h.cursor = 0;
  h.invoke.mockReset();
  h.invoke.mockResolvedValue({ ok: true });
});

describe('section action error handling', () => {
  it('ProfilesSection catches rejected invoke and exposes failed status', async () => {
    h.slots[0] = '새 프로필';
    const tree = renderElement(() => ProfilesSection());
    const create = findButton(tree, '프로필 생성');
    expect(create?.props.onClick).toBeTypeOf('function');
    h.invoke.mockRejectedValueOnce(new Error('boom'));
    create?.props.onClick?.();
    await flush();
    expect(h.invoke).toHaveBeenCalledWith('profiles:create', { name: '새 프로필' });
    expect(h.slots[1]).toBe('실패: Error: boom');
    expect(h.slots[2]).toBe(true);

    h.invoke.mockResolvedValueOnce({ ok: false, reason: 'denied' });
    create?.props.onClick?.();
    await flush();
    expect(h.slots[1]).toBe('denied');
    expect(h.slots[2]).toBe(true);

    h.invoke.mockResolvedValueOnce({ ok: true });
    create?.props.onClick?.();
    await flush();
    expect(h.slots[1]).toBe('새 프로필을 만들었습니다.');
    expect(h.slots[2]).toBe(false);
    expect(findButton(renderElement(() => ProfilesSection()), '마지막 변경 되돌리기')).toBeNull();
  });

  it('lists profiles with save/load actions and exposes backup/import failures', async () => {
    h.profile = { id: 'p1', name: '기본', kind: 'local', account_id: null };
    h.profiles = [
      { id: 'p1', name: '기본', kind: 'local', account_id: null },
      { id: 'p2', name: '다른 프로필', kind: 'local', account_id: null },
    ];
    try {
      const tree = renderElement(() => ProfilesSection());
      const load = findButton(tree, '선택');
      expect(load?.props.onClick).toBeTypeOf('function');
      load?.props.onClick?.();
      await flush();
      expect(h.invoke).toHaveBeenCalledWith('profiles:switch', { id: 'p2' });
      expect(h.slots[1]).toBe('프로필을 불러왔습니다.');

      const save = findButton(tree, '내보내기');
      save?.props.onClick?.();
      await flush();
      expect(h.invoke).toHaveBeenCalledWith('profiles:export_file', { id: 'p1' });
      expect(h.slots[1]).toBe('프로필을 파일로 저장했습니다.');

      const confirm = vi.fn(() => true);
      vi.stubGlobal('window', { confirm });
      const remove = findButton(tree, '삭제');
      expect(remove?.props.onClick).toBeTypeOf('function');
      remove?.props.onClick?.();
      await flush();
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(h.invoke).toHaveBeenCalledWith('profiles:delete', { id: 'p2' });
      expect(h.slots[1]).toBe('프로필을 삭제했습니다.');
      confirm.mockReturnValueOnce(false);
      h.invoke.mockClear();
      remove?.props.onClick?.();
      await flush();
      expect(h.invoke).not.toHaveBeenCalledWith('profiles:delete', expect.anything());
      vi.unstubAllGlobals();

      const backup = findButton(tree, '전체 백업');
      expect(backup?.props.onClick).toBeTypeOf('function');
      h.invoke.mockRejectedValueOnce(new Error('disk full'));
      backup?.props.onClick?.();
      await flush();
      expect(h.invoke).toHaveBeenCalledWith('profiles:backup', undefined);
      expect(h.slots[1]).toBe('실패: Error: disk full');
      expect(h.slots[2]).toBe(true);

      h.invoke.mockResolvedValueOnce({ ok: true });
      backup?.props.onClick?.();
      await flush();
      expect(h.slots[1]).toBe('전체 기록을 백업했습니다.');
      expect(h.slots[2]).toBe(false);

      const importFile = findButton(tree, '파일에서 불러오기');
      h.invoke.mockResolvedValueOnce({ ok: true, profile_id: 'p3' });
      importFile?.props.onClick?.();
      await flush();
      expect(h.invoke).toHaveBeenCalledWith('profiles:import_file', undefined);
      expect(h.slots[1]).toContain('새 프로필로 불러왔습니다');
    } finally {
      h.profiles = [];
    }
  });

  it('renames a profile from the pencil modal', async () => {
    h.profile = { id: 'p1', name: '기본', kind: 'local', account_id: null };
    h.profiles = [
      { id: 'p1', name: '기본', kind: 'local', account_id: null },
      { id: 'p2', name: '다른 프로필', kind: 'local', account_id: null },
    ];
    try {
      const tree = renderElement(() => ProfilesSection());
      expect(findButton(tree, '이름 바꾸기')).toBeNull();
      const pencil = findControl(tree, 'aria-label', '다른 프로필 이름 바꾸기');
      expect(pencil?.props.onClick).toBeTypeOf('function');
      pencil?.props.onClick?.({});
      expect(h.slots[3]).toEqual({ id: 'p2', name: '다른 프로필' });

      const modalTree = renderElement(() => ProfilesSection());
      const input = findControl(modalTree, 'aria-label', '새 프로필 이름');
      expect(input?.props.onChange).toBeTypeOf('function');
      input?.props.onChange?.({ target: { value: '바뀐 이름' } });
      const updatedTree = renderElement(() => ProfilesSection());
      const save = findButton(updatedTree, '저장');
      h.invoke.mockResolvedValueOnce({ ok: true });
      save?.props.onClick?.();
      await flush();
      expect(h.invoke).toHaveBeenCalledWith('profiles:rename', { id: 'p2', name: '바뀐 이름' });
      expect(h.slots[3]).toBeNull();
      expect(h.slots[1]).toBe('프로필 이름을 바꿨습니다.');
      expect(h.slots[2]).toBe(false);
    } finally {
      h.profiles = [];
    }
  });
});
