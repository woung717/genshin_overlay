// useMinimapSection 직접 테스트: IPC 저장·오류 봉투·슬라이더 디바운스·초기화 동작.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  const initialMinimap = () => ({
    enabled: true, auto: true, dynamicScale: true, placeCache: false, fps: 20, scaleByMap: {},
    calibration: { state: 'idle' as const }, active: false, anchored: false,
    anchor_map_id: null, anchor_floor: null, anchor_source: null, visible: false,
    lost: false, tracking: false, circle: null, scale: 2, dx: 0, dy: 0,
    visible_markers: 0, calibrating: false, pending: false,
  });
  return {
    state: undefined as Record<string, unknown> | undefined,
    actions: [] as Array<{ type: string; [key: string]: unknown }>,
    refs: [] as Array<{ current: unknown }>,
    effects: [] as Array<() => void | (() => void)>,
    invoke: vi.fn(async (_channel: string, _payload?: unknown): Promise<unknown> => ({ ok: true })),
    minimap: initialMinimap(),
    map: { open: true },
    initialMinimap,
  };
});

vi.mock('react', async () => {
  const actual = await vi.importActual<typeof import('react')>('react');
  return {
    ...actual,
    useReducer: (
      reducer: (state: Record<string, unknown>, action: { type: string }) => Record<string, unknown>,
      initialArg: unknown,
      init?: (arg: unknown) => Record<string, unknown>,
    ) => {
      if (h.state === undefined) h.state = init ? init(initialArg) : initialArg as Record<string, unknown>;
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
vi.mock('../../../src/store', () => ({
  useApp: (selector: (state: { minimap: typeof h.minimap; map: typeof h.map }) => unknown) =>
    selector({ minimap: h.minimap, map: h.map }),
}));

import { useMinimapSection } from '../../../src/control/hooks/useMinimapSection';

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

type MinimapState = { enabled: boolean; auto: boolean; placeCache: boolean; scale: number; message: string; failed: boolean };

beforeEach(() => {
  h.state = undefined;
  h.actions = [];
  h.refs = [];
  h.effects = [];
  h.invoke.mockReset();
  h.invoke.mockResolvedValue({ ok: true });
  h.minimap = h.initialMinimap();
  h.map = { open: true };
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('useMinimapSection', () => {
  it('initializes ui from store and saves toggles through IPC envelopes', async () => {
    const api = useMinimapSection();
    expect(api.mapOpen).toBe(true);
    expect(api.ui).toMatchObject({ scale: 2, fps: 20, enabled: true, placeCache: false });

    h.invoke.mockResolvedValueOnce({ error: 'denied' });
    api.toggle('enabled', false);
    expect((h.state as MinimapState).enabled).toBe(false);
    await flush();
    expect(h.invoke).toHaveBeenCalledWith('minimap:settings', { enabled: false });
    expect(h.state).toMatchObject({ failed: true, message: 'denied' });

    h.invoke.mockResolvedValueOnce({ ok: true });
    api.toggle('enabled', true);
    await flush();
    expect(h.state).toMatchObject({ enabled: true, failed: false, message: '미니맵 마커를 켰습니다.' });

    h.invoke.mockResolvedValueOnce({ ok: false, reason: 'place denied' });
    api.toggle('placeCache', true);
    await flush();
    expect(h.state).toMatchObject({ placeCache: true, failed: true, message: 'place denied' });
  });

  it('clamps slider values, ignores non-finite input and debounces save by 180ms', async () => {
    vi.useFakeTimers();
    const api = useMinimapSection();
    h.actions = [];
    api.changeScale(Number.NaN);
    expect(h.actions).toEqual([]);
    expect(h.invoke).not.toHaveBeenCalled();

    api.changeScale(99);
    expect(h.state).toMatchObject({ scale: 8 });
    expect(h.invoke).not.toHaveBeenCalled();
    vi.advanceTimersByTime(180);
    await flush();
    expect(h.invoke).toHaveBeenCalledWith('minimap:settings', { scale: 8 });
    expect(h.state).toMatchObject({ failed: false, message: '미니맵 맞춤을 저장했습니다.' });
  });

  it('clamps minimap fps to 20..60 and debounces save by 180ms', async () => {
    vi.useFakeTimers();
    const api = useMinimapSection();
    h.actions = [];
    api.changeFps(Number.NaN);
    expect(h.actions).toEqual([]);
    expect(h.invoke).not.toHaveBeenCalled();

    api.changeFps(99);
    expect(h.state).toMatchObject({ fps: 60 });
    expect(h.invoke).not.toHaveBeenCalled();
    api.changeFps(5);
    expect(h.state).toMatchObject({ fps: 20 });
    vi.advanceTimersByTime(180);
    await flush();
    expect(h.invoke).toHaveBeenCalledWith('minimap:settings', { fps: 20 });
    expect(h.state).toMatchObject({ failed: false, message: '미니맵 추적 속도를 저장했습니다.' });
  });

  it('handles anchor errors and confirmed place-cache clearing', async () => {
    const confirm = vi.fn();
    vi.stubGlobal('window', { confirm });
    const api = useMinimapSection();

    h.invoke.mockResolvedValueOnce({ ok: false, reason: 'no anchor' });
    await api.anchorNow();
    expect(h.state).toMatchObject({ failed: true, message: 'no anchor' });

    confirm.mockReturnValueOnce(false);
    await api.clearPlaceCache();
    expect(h.invoke).toHaveBeenCalledTimes(1);

    confirm.mockReturnValueOnce(true);
    h.invoke.mockResolvedValueOnce({ ok: false, error: 'cache error' });
    await api.clearPlaceCache();
    expect(h.state).toMatchObject({ failed: true, message: 'cache error' });

    confirm.mockReturnValueOnce(true);
    h.invoke.mockResolvedValueOnce({ ok: true });
    await api.clearPlaceCache();
    expect(h.state).toMatchObject({ failed: false, message: '캐시를 초기화했습니다.' });
  });

  it('registers sync and cleanup effects from store minimap values', () => {
    const api = useMinimapSection();
    const cleanups = h.effects.map((effect) => effect()).filter((value) => typeof value === 'function');
    expect(cleanups).toHaveLength(1);
    expect(api.minimap.scale).toBe(2);
  });
});
