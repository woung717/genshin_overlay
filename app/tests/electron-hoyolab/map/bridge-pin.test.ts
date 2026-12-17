// Direct coverage for the HoYoLAB map bridge pin section.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BRIDGE_PIN_SCRIPT } from '../../../electron/hoyolab/map/bridge/pin';

interface PinApi {
  snapshotPinRecords: (list: unknown) => Map<number, Record<string, unknown>>;
  applyMarkerRowState: (marker: Record<string, unknown>, item: unknown, next: Map<number, Record<string, unknown>>, markedOpacity: number) => void;
  applyPinMarkerState: (root: unknown, next: Map<number, Record<string, unknown>>) => void;
  emitPinDiff: (root: unknown, next: Map<number, Record<string, unknown>>) => void;
  ensurePinWatch: () => boolean;
  ensurePinWatchSoon: () => boolean;
  setSuppress: (value: boolean) => void;
  setLastUserInputAt: (value: number) => void;
  getPinSnapshot: () => Map<number, Record<string, unknown>> | null;
  getRetryCount: () => number;
}

function loadPinScript(stubs: {
  findRoot: () => unknown;
  routeMapId: (root: unknown) => number | null;
  findMarkerComponent: (root: unknown, mapId: number) => unknown;
  findMapComponent: (root: unknown, mapId: number) => unknown;
  post: (value: unknown) => void;
  windowObject: Record<string, unknown>;
}): PinApi {
  return new Function(
    'findRoot',
    'routeMapId',
    'findMarkerComponent',
    'findMapComponent',
    'post',
    'window',
    `${BRIDGE_PIN_SCRIPT}
    return {
      snapshotPinRecords,
      applyMarkerRowState,
      applyPinMarkerState,
      emitPinDiff,
      ensurePinWatch,
      ensurePinWatchSoon,
      setSuppress: (value) => { suppressPinWatch = value; },
      setLastUserInputAt: (value) => { lastUserInputAt = value; },
      getPinSnapshot: () => pinSnapshot,
      getRetryCount: () => pinWatchRetryCount,
    };`,
  )(
    stubs.findRoot,
    stubs.routeMapId,
    stubs.findMarkerComponent,
    stubs.findMapComponent,
    stubs.post,
    stubs.windowObject,
  ) as PinApi;
}

afterEach(() => {
  vi.useRealTimers();
});
describe('BRIDGE_PIN_SCRIPT', () => {
  it('exposes a non-empty readable pin-watch fragment', () => {
    expect(BRIDGE_PIN_SCRIPT.length).toBeGreaterThan(2000);
    expect(BRIDGE_PIN_SCRIPT).toContain('updateMarkPointList');
    expect(BRIDGE_PIN_SCRIPT).toContain('__genshinOverlaySuppressPinWatch');
    expect(BRIDGE_PIN_SCRIPT).toContain('ensurePinWatchSoon');
  });

  it('snapshots valid pin records and ignores malformed rows', () => {
    const api = loadPinScript({
      findRoot: () => null,
      routeMapId: () => null,
      findMarkerComponent: () => null,
      findMapComponent: () => null,
      post: vi.fn(),
      windowObject: {},
    });
    const snapshot = api.snapshotPinRecords([
      null,
      { point_id: '5', label_id: '13', id: '9' },
      { point_id: 0, label_id: 1 },
      { point_id: 1.5 },
      { point_id: 7, label_id: -1, id: 'bad' },
    ]);
    expect([...snapshot.entries()]).toEqual([
      [5, { point_id: 5, label_id: 13, id: 9 }],
      [7, { point_id: 7 }],
    ]);
    expect(api.snapshotPinRecords('nope').size).toBe(0);
  });

  it('updates marker visual state and throttles layers', () => {
    const api = loadPinScript({
      findRoot: () => null,
      routeMapId: () => 2,
      findMarkerComponent: () => null,
      findMapComponent: () => null,
      post: vi.fn(),
      windowObject: {},
    });
    const next = new Map<number, Record<string, unknown>>([[5, { point_id: 5, id: 9 }]]);

    const marked = { marked: false, setMarkedState: vi.fn(), setOpacity: vi.fn() };
    api.applyMarkerRowState(marked, { id: 5 }, next, 0.4);
    expect(marked.setMarkedState).toHaveBeenCalledWith('marked', 9);
    expect(marked.setOpacity).toHaveBeenCalledWith(0.4);

    const unmarked = { marked: true, setMarkedState: vi.fn(), setOpacity: vi.fn() };
    api.applyMarkerRowState(unmarked, { id: 6 }, next, 0.4);
    expect(unmarked.setMarkedState).toHaveBeenCalledWith('default');
    expect(unmarked.setOpacity).toHaveBeenCalledWith(1);

    const mapCiLayer = { throttleReset: vi.fn() };
    const componentCiLayer = { throttleReset: vi.fn() };
    const markerA = { marked: false, setMarkedState: vi.fn(), setOpacity: vi.fn(), _map: { ciLayer: mapCiLayer } };
    const markerB = { marked: true, setMarkedState: vi.fn(), setOpacity: vi.fn() };
    const component = {
      ciLayer: componentCiLayer,
      markerList: [{ id: 5, marker: markerA }, { id: 6, marker: markerB }],
    };
    api.applyPinMarkerState(
      { $store: { getters: { markedMarkerOpacity: 0.35 } } },
      next,
    );
    // findMarkerComponent stub is null, so state application is safely skipped.
    expect(markerA.setMarkedState).not.toHaveBeenCalled();

    const apiWithComponent = loadPinScript({
      findRoot: () => null,
      routeMapId: () => 2,
      findMarkerComponent: () => component,
      findMapComponent: () => null,
      post: vi.fn(),
      windowObject: {},
    });
    apiWithComponent.applyPinMarkerState({ $store: { getters: { markedMarkerOpacity: 0.35 } } }, next);
    expect(markerA.setMarkedState).toHaveBeenCalledWith('marked', 9);
    expect(markerA.setOpacity).toHaveBeenCalledWith(0.35);
    expect(markerB.setMarkedState).toHaveBeenCalledWith('default');
    expect(markerB.setOpacity).toHaveBeenCalledWith(1);
    expect(componentCiLayer.throttleReset).toHaveBeenCalledTimes(1);
    expect(mapCiLayer.throttleReset).toHaveBeenCalledTimes(1);
  });

  it('emits pin diffs only for recent user edits with a valid map id', () => {
    const post = vi.fn();
    const api = loadPinScript({
      findRoot: () => ({}),
      routeMapId: () => 2,
      findMarkerComponent: () => null,
      findMapComponent: () => null,
      post,
      windowObject: {},
    });
    const baseline = new Map<number, Record<string, unknown>>([[5, { point_id: 5 }]]);
    const next = new Map<number, Record<string, unknown>>([
      [10, { point_id: 10, label_id: 13, id: 9 }],
    ]);

    // 첫 스냅샷은 베이스라인으로만 저장한다.
    api.emitPinDiff({}, baseline);
    expect(post).not.toHaveBeenCalled();

    // 최근 사용자 입력이 없으면 전체 목록을 베이스라인으로 갱신한다.
    api.emitPinDiff({}, next);
    expect(post).not.toHaveBeenCalled();
    expect(api.getPinSnapshot()).toBe(next);

    api.setLastUserInputAt(Date.now());
    api.emitPinDiff({}, baseline);
    expect(post).toHaveBeenCalledWith({
      type: 'pin_changed', map_id: 2, point_id: 5, marked: true,
    });
    expect(post).toHaveBeenCalledWith({
      type: 'pin_changed', map_id: 2, point_id: 10, marked: false,
    });

    post.mockClear();
    const invalidMapApi = loadPinScript({
      findRoot: () => ({}),
      routeMapId: () => null,
      findMarkerComponent: () => null,
      findMapComponent: () => null,
      post,
      windowObject: {},
    });
    invalidMapApi.emitPinDiff({}, baseline);
    invalidMapApi.setLastUserInputAt(Date.now());
    invalidMapApi.emitPinDiff({}, next);
    expect(post).not.toHaveBeenCalled();
  });

  it('watches Vuex pin commits, respects suppression, and retries root mount', () => {
    vi.useFakeTimers();
    const post = vi.fn();
    const windowObject: Record<string, unknown> = {};
    let root: { $store?: { state: { markPointList: unknown[] }; subscribe: ReturnType<typeof vi.fn>; callbacks: Array<(m: unknown, s: unknown) => void> } } | null = null;
    const store = {
      state: {
        markPointList: [{ point_id: 5, label_id: 13, id: 9 }],
      },
      callbacks: [] as Array<(mutation: unknown, state: unknown) => void>,
      subscribe: vi.fn(),
    };
    store.subscribe.mockImplementation((callback: (mutation: unknown, state: unknown) => void) => {
      store.callbacks.push(callback);
      return () => undefined;
    });
    const api = loadPinScript({
      findRoot: () => root,
      routeMapId: () => 2,
      findMarkerComponent: () => null,
      findMapComponent: () => null,
      post,
      windowObject,
    });

    expect(api.ensurePinWatch()).toBe(false);
    expect(api.ensurePinWatchSoon()).toBe(false);
    expect(api.getRetryCount()).toBe(0);
    vi.advanceTimersByTime(750);
    expect(api.getRetryCount()).toBe(1);

    root = { $store: store };
    expect(api.ensurePinWatch()).toBe(true);
    expect(api.ensurePinWatch()).toBe(true);
    expect(store.subscribe).toHaveBeenCalledTimes(1);
    expect(api.getPinSnapshot()?.get(5)).toEqual({ point_id: 5, label_id: 13, id: 9 });
    vi.advanceTimersByTime(750);
    expect(api.getRetryCount()).toBe(2);

    api.setLastUserInputAt(Date.now());
    const callback = store.callbacks[0];
    // 다른 mutation은 무시한다.
    callback({ type: 'other' }, { markPointList: [] });
    expect(post).not.toHaveBeenCalled();

    // 페이지가 보낸 앱 적용 변경은 suppress 중 베이스라인만 갱신한다.
    windowObject.__genshinOverlaySuppressPinWatch = true;
    const suppressedList = [{ point_id: 5, label_id: 13, id: 9 }, { point_id: 11 }];
    callback({ type: 'updateMarkPointList' }, { markPointList: suppressedList });
    expect(post).not.toHaveBeenCalled();
    expect(api.getPinSnapshot()?.has(11)).toBe(true);

    // suppress 해제 후 사용자 변경은 메인으로 전송한다.
    windowObject.__genshinOverlaySuppressPinWatch = false;
    callback({ type: 'updateMarkPointList' }, { markPointList: [{ point_id: 5, label_id: 13, id: 9 }] });
    expect(post).toHaveBeenCalledWith({
      type: 'pin_changed', map_id: 2, point_id: 11, marked: false,
    });
  });
});
