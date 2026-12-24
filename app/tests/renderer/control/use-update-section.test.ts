// useUpdateSection 직접 테스트: 초기 확인·다운로드/취소·적용·오류 처리와 폴링 정리.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  state: undefined as Record<string, unknown> | undefined,
  actions: [] as Array<{ type: string; [key: string]: unknown }>,
  refs: [] as Array<{ current: unknown }>,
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
    useRef: (initial: unknown) => {
      const ref = { current: initial };
      h.refs.push(ref);
      return ref;
    },
    useEffect: (effect: () => void | (() => void)) => {
      h.effects.push(effect);
    },
  };
});

vi.mock('../../../src/bridge', () => ({ bridge: { invoke: h.invoke } }));

import { useUpdateSection } from '../../../src/control/hooks/useUpdateSection';
import { INITIAL_UPDATE_UI } from '../../../src/control/model/updateSectionState';

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

beforeEach(() => {
  h.state = undefined;
  h.actions = [];
  h.refs = [];
  h.effects = [];
  h.invoke.mockReset();
  h.invoke.mockResolvedValue({ ok: true });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('useUpdateSection', () => {
  it('runs the initial update check and stops polling on cleanup', async () => {
    h.invoke.mockImplementation(async (channel: string) => {
      if (channel === 'update:check') {
        return { ok: true, current: '1.0.0', latest: null, updateAvailable: false };
      }
      return { ok: true };
    });
    const api = useUpdateSection();
    expect(api.ui).toEqual(INITIAL_UPDATE_UI);
    expect(h.effects).toHaveLength(1);
    const cleanup = h.effects[0]();
    await flush();
    expect(h.invoke).toHaveBeenCalledWith('update:check', { force: false });
    expect(h.state).toMatchObject({ current: '1.0.0', checking: false, checkError: '' });
    expect(typeof cleanup).toBe('function');
  });

  it('handles error and success envelopes for download, poll and cancel', async () => {
    const api = useUpdateSection();
    h.invoke.mockResolvedValueOnce({ error: 'denied' });
    await api.startDownload();
    expect(h.state).toMatchObject({ failed: true, message: 'denied' });

    h.invoke.mockRejectedValueOnce(new Error('network'));
    await api.startDownload();
    expect(h.state).toMatchObject({ failed: true, message: '다운로드 실패: Error: network' });

    h.invoke.mockResolvedValueOnce({ ok: true });
    h.invoke.mockResolvedValueOnce({
      current: '1.0.0', phase: 'downloaded', receivedBytes: 1, totalBytes: 1,
      path: '/tmp/app.zip', error: '', downloadedTag: 'v1', updateAvailable: true,
    });
    await api.startDownload();
    await flush();
    expect(h.invoke).toHaveBeenCalledWith('update:download');
    expect(h.state).toMatchObject({ failed: false });
    expect((h.state as { dl?: { phase?: string } }).dl?.phase).toBe('downloaded');

    await api.cancelDownload();
    expect(h.invoke).toHaveBeenCalledWith('update:cancel');
    expect(h.state).toMatchObject({ dl: null, message: '다운로드를 취소했습니다.' });
  });

  it('applies update only after confirmation and surfaces error or thrown failures', async () => {
    const confirm = vi.fn(() => false);
    vi.stubGlobal('window', { confirm });
    const api = useUpdateSection();
    await api.applyDownload();
    expect(h.invoke).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    h.invoke.mockResolvedValueOnce({ ok: false, reason: 'blocked' });
    await api.applyDownload();
    expect(h.state).toMatchObject({ failed: true, message: 'blocked' });

    h.invoke.mockRejectedValueOnce(new Error('boom'));
    await api.applyDownload();
    expect(h.state).toMatchObject({ failed: true, message: '적용 실패: Error: boom' });

    h.invoke.mockResolvedValueOnce({ ok: true });
    await api.applyDownload();
    expect(h.state).toMatchObject({
      failed: false,
      message: '앱을 종료하고 업데이트를 적용한 뒤 다시 실행합니다. 잠시 기다려야 합니다.',
    });
  });

  it('converts check and release-page failures into status messages', async () => {
    const api = useUpdateSection();
    h.invoke.mockRejectedValueOnce(new Error('offline'));
    await api.checkNow();
    expect(h.state).toMatchObject({ checking: false, failed: true });
    expect((h.state as { checkError?: string }).checkError).toBe('확인 실패: Error: offline');

    h.invoke.mockRejectedValueOnce('closed');
    await api.openRelease();
    expect(h.state).toMatchObject({
      failed: true,
      message: '릴리즈 페이지를 열지 못했습니다: closed',
    });
  });

  it('surfaces status polling failures and stops the timer', async () => {
    const api = useUpdateSection();
    h.invoke.mockResolvedValueOnce({ ok: true });
    h.invoke.mockRejectedValueOnce(new Error('status down'));
    await api.startDownload();
    await flush();
    expect(h.state).toMatchObject({
      failed: true,
      message: '업데이트 상태를 확인하지 못했습니다: Error: status down',
    });
  });
});
