import { describe, expect, it, vi } from 'vitest';
import {
  HOYOLAB_MAP_COLLAPSED_HEIGHT,
  HOYOLAB_MAP_COLLAPSED_WIDTH,
  HOYOLAB_MAP_DEFAULT_OPACITY,
  HOYOLAB_MAP_URL,
  buildHoyolabPageBridgeScript,
  defaultHoyolabMapBounds,
  findWholeMapArea,
  hoyolabMapTarget,
  isAllowedHoyolabAuthUrl,
  isAllowedHoyolabUrl,
  nextMinimapHeading,
  placeHoyolabMapWindow,
  sanitizeHoyolabMapOpacity,
  sanitizeHoyolabMapBounds,
  shouldCenterHoyolabMap,
  shouldShowHoyolabMapWindow,
  shrinkLegacyHoyolabMapBounds,
} from '../electron/hoyolab-map';

describe('지도 전체 지역 고정', () => {
  const areas = [
    { id: 0, name: '티바트', map_id: 2, l_x: 0, l_y: 0, r_x: 100, r_y: 100 },
    { id: 16, name: '스네즈나야', map_id: 2, l_x: 10, l_y: 10, r_x: 40, r_y: 40 },
    { id: 1, name: '연하궁 외곽', map_id: 7, l_x: 0, l_y: 0, r_x: 50, r_y: 50 },
  ];
  it('해당 지도의 id=0(전체) 지역만 고른다', () => {
    expect(findWholeMapArea(areas, 2)?.name).toBe('티바트');
    expect(findWholeMapArea(areas, 2)?.id).toBe(0);
  });
  it('전체 지역이 없는 지도에서는 null을 돌려 페이지 기본 선택을 둔다', () => {
    expect(findWholeMapArea(areas, 7)).toBeNull();
    expect(findWholeMapArea(areas, 34)).toBeNull();
    expect(findWholeMapArea([], 2)).toBeNull();
  });
  it('잘못된 지도 id는 null이다', () => {
    expect(findWholeMapArea(areas, 0)).toBeNull();
    expect(findWholeMapArea(areas, -1)).toBeNull();
    expect(findWholeMapArea(areas, Number.NaN)).toBeNull();
  });
});

describe('HoYoLAB 지도 창 표시 규칙', () => {
  const base = {
    enabled: true,
    captureStarted: false,
    explicitOpen: false,
    mapOpen: false,
    preview: false,
    gameMinimized: false,
  };
  it('앱 시작 시 설정만 켜져 있고 열기를 누르지 않았으면 숨긴다', () => {
    expect(shouldShowHoyolabMapWindow(base)).toBe(false);
    expect(shouldShowHoyolabMapWindow({ ...base, enabled: false })).toBe(false);
  });
  it('지도창 열기를 누르면 캡처 전에도 보여 준다', () => {
    expect(shouldShowHoyolabMapWindow({ ...base, explicitOpen: true })).toBe(true);
  });
  it('캡처 시작·미리보기·큰 지도·비활성 규칙을 지킨다', () => {
    expect(shouldShowHoyolabMapWindow({ ...base, captureStarted: true })).toBe(true);
    expect(shouldShowHoyolabMapWindow({ ...base, preview: true })).toBe(true);
    expect(shouldShowHoyolabMapWindow({ ...base, captureStarted: true, mapOpen: true })).toBe(false);
    expect(shouldShowHoyolabMapWindow({ ...base, explicitOpen: true, mapOpen: true })).toBe(false);
    expect(shouldShowHoyolabMapWindow({ ...base, preview: true, enabled: false })).toBe(true);
  });
  it('게임 창이 최소화되면 캡처·열기·크기 미리보기 중이어도 지도 창을 숨긴다', () => {
    expect(shouldShowHoyolabMapWindow({ ...base, captureStarted: true, gameMinimized: true })).toBe(false);
    expect(shouldShowHoyolabMapWindow({ ...base, explicitOpen: true, gameMinimized: true })).toBe(false);
    expect(shouldShowHoyolabMapWindow({ ...base, preview: true, gameMinimized: true })).toBe(false);
    expect(shouldShowHoyolabMapWindow({ ...base, captureStarted: true, gameMinimized: false })).toBe(true);
  });
});

describe('HoYoLAB 지도 창 좌표/스로틀', () => {
  it('미니맵 플레이어 atlas 좌표를 HoYoLAB 원격 좌표로 바꾼다', () => {
    expect(hoyolabMapTarget({ mapId: 2, mode: 'minimap', player: { x: 13000, y: 9000 }, captureWidth: 1920, captureHeight: 1080 }))
      .toEqual({ mapId: 2, x: 1793, y: 1589 });
  });

  it('큰 지도에서는 플레이어 마커를 우선하고 없으면 화면 중심을 쓴다', () => {
    const affine: [number, number, number, number, number, number] = [0.5, 0, 9820, 0, 0.5, 4410];
    expect(hoyolabMapTarget({ mapId: 2, mode: 'map', affine, playerCapture: { x: 960, y: 540 }, captureWidth: 1920, captureHeight: 1080 }))
      .toEqual({ mapId: 2, x: -3607, y: -7051 });
    expect(hoyolabMapTarget({ mapId: 2, mode: 'map', affine, playerCapture: null, captureWidth: 1920, captureHeight: 1080 }))
      .toEqual({ mapId: 2, x: -3607, y: -7051 });
  });

  it('지원하지 않는 지도/잘못된 좌표는 null', () => {
    expect(hoyolabMapTarget({ mapId: 999, mode: 'minimap', player: { x: 1, y: 2 }, captureWidth: 100, captureHeight: 100 })).toBeNull();
    expect(hoyolabMapTarget({ mapId: 2, mode: 'minimap', player: { x: Number.NaN, y: 2 }, captureWidth: 100, captureHeight: 100 })).toBeNull();
    expect(hoyolabMapTarget({ mapId: 2, mode: 'map', affine: null, captureWidth: 100, captureHeight: 100 })).toBeNull();
  });

  it('실제 이동/지도 변경/keepalive에만 중심을 보낸다', () => {
    const prev = { mapId: 2, x: 100, y: 100, at: 1000 };
    // 명시적 스로틀(200ms/6px)에서 작은 떨림은 무시한다.
    expect(shouldCenterHoyolabMap(prev, { mapId: 2, x: 101, y: 101 }, 1200, 200, 6, 1000)).toBe(false);
    expect(shouldCenterHoyolabMap(prev, { mapId: 2, x: 110, y: 100 }, 1200, 200, 6, 1000)).toBe(true);
    expect(shouldCenterHoyolabMap(prev, { mapId: 7, x: 100, y: 100 }, 1200, 200, 6, 1000)).toBe(true);
    expect(shouldCenterHoyolabMap(prev, { mapId: 2, x: 100, y: 100 }, 2100, 200, 6, 1000)).toBe(true);
  });

  it('기본 스로틀은 20Hz/1px로 미니맵 이동을 즉시 따라간다', () => {
    const prev = { mapId: 2, x: 100, y: 100, at: 1000 };
    // 30ms 이내의 잦은 갱신은 합친다.
    expect(shouldCenterHoyolabMap(prev, { mapId: 2, x: 110, y: 100 }, 1029)).toBe(false);
    // 30ms가 지나면 1px만 움직여도 지도를 다시 맞춘다.
    expect(shouldCenterHoyolabMap(prev, { mapId: 2, x: 101, y: 100 }, 1030)).toBe(true);
  });

  it('미니맵 이동 벡터로 캐릭터 방향을 계산하고 정지 시 null을 돌려준다', () => {
    // 플레이어는 지형 이동의 반대 방향으로 움직인다. 화면 기준 위=0°, 시계 방향.
    expect(nextMinimapHeading(null, -1, 0)?.heading).toBeCloseTo(90, 5);   // 오른쪽
    expect(nextMinimapHeading(null, 0, 1)?.heading).toBeCloseTo(0, 5);     // 위
    expect(nextMinimapHeading(null, 0, -1)?.heading).toBeCloseTo(180, 5);  // 아래
    expect(nextMinimapHeading(null, 1, 0)?.heading).toBeCloseTo(270, 5);   // 왼쪽
    expect(nextMinimapHeading(null, 0.01, -0.02)).toBeNull();
    // 같은 방향은 유지되고, 반대로 꺾으면 새 방향으로 바로 전환한다.
    const right = nextMinimapHeading(null, -1, 0)!;
    expect(nextMinimapHeading(right.vector, -1, 0)?.heading).toBeCloseTo(90, 5);
    expect(nextMinimapHeading(right.vector, 1, 0)?.heading).toBeCloseTo(270, 5);
  });

  it('저장된 창 위치가 화면 밖이면 기본값으로 되돌린다', () => {
    const fallback = { x: 900, y: 80, width: 480, height: 640 };
    const area = { x: 0, y: 0, width: 1440, height: 900 };
    expect(sanitizeHoyolabMapBounds({ x: 100, y: 100, width: 500, height: 500 }, [area], fallback))
      .toEqual({ x: 100, y: 100, width: 500, height: 500 });
    expect(sanitizeHoyolabMapBounds({ x: 5000, y: 5000, width: 500, height: 500 }, [area], fallback)).toEqual(fallback);
    expect(sanitizeHoyolabMapBounds({ x: 10, y: 10, width: 10, height: 10 }, [area], fallback)).toEqual(fallback);
  });

  it('기본 위치는 화면 왼쪽에 완전히 붙고 크기는 한 단계 더 줄어든다', () => {
    const b = defaultHoyolabMapBounds({ x: 0, y: 0, width: 1440, height: 900 });
    expect(b).toEqual({ x: 0, y: 150, width: 432, height: 600 });
    expect(shrinkLegacyHoyolabMapBounds({ x: 10, y: 10, width: 520, height: 720 }))
      .toEqual({ x: 10, y: 10, width: 432, height: 600 });
    expect(shrinkLegacyHoyolabMapBounds({ x: 10, y: 10, width: 468, height: 648 }))
      .toEqual({ x: 10, y: 10, width: 432, height: 600 });
    // 사용자가 직접 맞춘 다른 크기는 유지한다.
    expect(shrinkLegacyHoyolabMapBounds({ x: 10, y: 10, width: 600, height: 700 }))
      .toEqual({ x: 10, y: 10, width: 600, height: 700 });
  });

  it('지도 창 불투명도는 기본 80%이고 30~100%로 제한한다', () => {
    expect(HOYOLAB_MAP_DEFAULT_OPACITY).toBe(0.8);
    expect(sanitizeHoyolabMapOpacity(undefined)).toBe(0.8);
    expect(sanitizeHoyolabMapOpacity(0.55)).toBe(0.55);
    expect(sanitizeHoyolabMapOpacity(0.1)).toBe(0.3);
    expect(sanitizeHoyolabMapOpacity(1.5)).toBe(1);
    expect(sanitizeHoyolabMapOpacity(Number.NaN)).toBe(0.8);
  });

  it('HoYoLAB/호요버스/미호요 HTTPS만 허용한다', () => {
    expect(isAllowedHoyolabUrl(HOYOLAB_MAP_URL)).toBe(true);
    expect(isAllowedHoyolabUrl('https://account.hoyoverse.com/login')).toBe(true);
    expect(isAllowedHoyolabUrl('https://example.com')).toBe(false);
    expect(isAllowedHoyolabUrl('http://act.hoyolab.com')).toBe(false);
    expect(isAllowedHoyolabUrl('javascript:alert(1)')).toBe(false);
    expect(isAllowedHoyolabAuthUrl('https://accounts.google.com/o/oauth2/auth')).toBe(true);
    expect(isAllowedHoyolabAuthUrl('https://appleid.apple.com/auth/authorize')).toBe(true);
    expect(isAllowedHoyolabAuthUrl('https://example.com')).toBe(false);
  });

  it('큰 지도가 열리면 게임 지도 영역 중앙에 둔다', () => {
    const placed = placeHoyolabMapWindow({
      game: { x: 100, y: 50, width: 1280, height: 720 },
      mapOpen: true,
      size: { width: 520, height: 400 },
      workArea: { x: 0, y: 0, width: 1920, height: 1080 },
    });
    expect(placed).toEqual({ x: 480, y: 210, width: 520, height: 400 });
  });

  it('월드에서는 게임 화면 왼쪽 가장자리에 완전히 붙인다', () => {
    const placed = placeHoyolabMapWindow({
      game: { x: 100, y: 50, width: 1280, height: 720 },
      mapOpen: false,
      size: { width: 432, height: 600 },
      workArea: { x: 0, y: 0, width: 1920, height: 1080 },
    });
    expect(placed).toEqual({ x: 100, y: 110, width: 432, height: 600 });
  });

  it('게임 창이 움직이면 왼쪽 가장자리 위치도 즉시 갱신한다', () => {
    const base = {
      mapOpen: false,
      size: { width: 432, height: 600 },
      workArea: { x: 0, y: 0, width: 1920, height: 1080 },
    };
    const first = placeHoyolabMapWindow({ ...base, game: { x: 100, y: 50, width: 1280, height: 720 } });
    const moved = placeHoyolabMapWindow({ ...base, game: { x: 300, y: 100, width: 1280, height: 720 } });
    expect(first).toEqual({ x: 100, y: 110, width: 432, height: 600 });
    expect(moved).toEqual({ x: 300, y: 160, width: 432, height: 600 });
  });

  it('게임 영역이 너무 작으면 위치를 계산하지 않는다', () => {
    expect(placeHoyolabMapWindow({ game: { x: 0, y: 0, width: 0, height: 0 }, mapOpen: false, size: { width: 500, height: 500 } })).toBeNull();
  });

});

interface FakeListener { type: string; fn: (event: Record<string, unknown>) => void }

function installFakePage(options: { mapId?: number; paused?: boolean; withFilterPanel?: boolean; withWatch?: boolean; throwingChild?: boolean; withPinStore?: boolean; rootInitiallyMissing?: boolean; fetch?: (url: string, init?: RequestInit) => Promise<unknown> } = {}) {
  const listeners: FakeListener[] = [];
  const posts: unknown[] = [];
  const setView = vi.fn();
  const closePopup = vi.fn();
  const replace = vi.fn();
  const toggleLayer = vi.fn(async (node: { layerVisible?: boolean }, visible?: boolean) => {
    node.layerVisible = visible ?? !node.layerVisible;
  });
  const panel = {
    filteredMarkerTypesData: [
      { id: 3, name: '전사', children: [
        { id: 31, name: '상자', parent_id: 3, point_count: 5, layerVisible: true },
        { id: 32, name: '신상', parent_id: 3, point_count: 2, layerVisible: false },
        { id: 33, name: '미로드', parent_id: 3, point_count: 1 },
      ] },
      { id: 8, name: '월드', children: [
        { id: 81, name: '월드 퀘스트', parent_id: 8, point_count: 7, layerVisible: true },
      ] },
    ],
    toggleLayer,
  };
  const watchCallbacks: Array<() => void> = [];
  if (options.withWatch) {
    (panel as unknown as Record<string, unknown>).$watch = vi.fn((_expression: string, callback: () => void) => {
      watchCallbacks.push(callback);
    });
  }
  const router = { currentRoute: { params: { mapId: String(options.mapId ?? 2) }, query: { shown_types: '' } }, replace };
  const markerState = { marked: false };
  const marker = {
    getLatLng: () => ({ lat: 300, lng: 400 }),
    options: { state: 'selected', opacity: 1 },
    get marked() { return markerState.marked; },
    setMarkedState: vi.fn((kind: string) => { markerState.marked = kind === 'marked'; }),
    setOpacity: vi.fn((value: number) => { marker.options.opacity = value; }),
  };
  const marker2State = { marked: false };
  const marker2 = {
    getLatLng: () => ({ lat: 0, lng: 0 }),
    options: { state: 'selected', opacity: 1 },
    get marked() { return marker2State.marked; },
    setMarkedState: vi.fn((kind: string) => { marker2State.marked = kind === 'marked'; }),
    setOpacity: vi.fn((value: number) => { marker2.options.opacity = value; }),
  };
  const mapHandlers: Record<string, Array<(event: Record<string, unknown>) => void>> = {};
  const component = {
    currentMapId: options.mapId ?? 2,
    map: {
      setView,
      closePopup,
      getZoom: () => -3,
      on: (type: string, fn: (event: Record<string, unknown>) => void) => {
        (mapHandlers[type] ??= []).push(fn);
        return component.map;
      },
      fire: (type: string, event: Record<string, unknown>) => {
        for (const fn of mapHandlers[type] ?? []) fn(event);
        return component.map;
      },
      getContainer: () => ({
        getBoundingClientRect: () => ({ left: 0, top: 0 }),
        clientWidth: 800,
        clientHeight: 600,
      }),
      latLngToContainerPoint: (ll: { lat: number; lng: number }) => ({ x: ll.lng, y: ll.lat }),
    },
    markerList: [{ id: 101, label_id: 1, marker }, { id: 102, label_id: 1, marker: marker2 }],
  };
  const throwingChild: Record<string, unknown> = {};
  if (options.throwingChild) {
    Object.defineProperty(throwingChild, '$children', { get() { throw new Error('사이클 getter 오류'); } });
  }
  const pinSubscribers: Array<(mutation: { type: string }, state: unknown) => void> = [];
  const pinStore = {
    state: { markPointList: [{ point_id: 101 }] as Array<{ point_id: number }> },
    getters: { markedMarkerOpacity: 0.3 },
    subscribe: vi.fn((fn: (mutation: { type: string }, state: unknown) => void) => {
      pinSubscribers.push(fn);
      return () => undefined;
    }),
    commit: (type: string, payload: Array<{ point_id: number }>) => {
      pinStore.state.markPointList = payload;
      for (const fn of pinSubscribers) fn({ type }, pinStore.state);
    },
  };
  const root = {
    $router: router,
    $children: [
      component,
      ...(options.throwingChild ? [throwingChild] : []),
      ...(options.withFilterPanel ? [panel] : []),
    ],
    $store: options.withPinStore ? pinStore : {},
  };
  const rootRef: { current: Record<string, unknown> | null } = { current: options.rootInitiallyMissing ? null : root };
  const elementsById = new Map<string, Record<string, unknown>>();
  const elementListeners = new WeakMap<Record<string, unknown>, Array<{ type: string; fn: (event: Record<string, unknown>) => void }>>();
  const appendChild = (parent: { children?: unknown[] }, child: unknown) => {
    if (parent.children) parent.children.push(child);
    const row = child as Record<string, unknown> | null;
    if (row && typeof row.id === 'string' && row.id) elementsById.set(row.id, row);
    return child;
  };
  const makeElement = (tag: string) => {
    const row: Record<string, unknown> = {
      tagName: tag.toUpperCase(),
      style: {},
      attributes: {} as Record<string, string>,
      children: [] as unknown[],
      isConnected: true,
      setAttribute(name: string, value: unknown) {
        (row.attributes as Record<string, string>)[name] = String(value);
      },
      getAttribute(name: string) {
        return (row.attributes as Record<string, string>)[name] ?? null;
      },
      addEventListener(type: string, fn: (event: Record<string, unknown>) => void) {
        const list = elementListeners.get(row) || [];
        list.push({ type, fn });
        elementListeners.set(row, list);
      },
      appendChild: (child: unknown) => appendChild(row as { children?: unknown[] }, child),
      querySelector: () => null,
      contains: () => false,
    };
    return row;
  };
  const classList = () => {
    const values = new Set<string>();
    return {
      add: (name: string) => { values.add(name); },
      remove: (name: string) => { values.delete(name); },
      contains: (name: string) => values.has(name),
    };
  };
  const fakeDocument = {
    querySelector: (selector: string) => selector === '#root' && rootRef.current ? { __vue__: rootRef.current } : null,
    addEventListener: (type: string, fn: (event: Record<string, unknown>) => void) => { listeners.push({ type, fn }); },
    getElementById: (id: string) => elementsById.get(id) ?? null,
    createElement: makeElement,
    body: { appendChild: (child: unknown) => appendChild({}, child), classList: classList() },
    head: { appendChild: (child: unknown) => appendChild({}, child) },
    documentElement: { appendChild: (child: unknown) => appendChild({}, child), classList: classList() },
  };
  const fakeWindow: Record<string, unknown> = {
    addEventListener: (type: string, fn: (event: Record<string, unknown>) => void) => { listeners.push({ type, fn }); },
    postMessage: (payload: unknown) => { posts.push(payload); },
    ...(options.fetch ? { fetch: options.fetch } : {}),
  };
  const fakeLocation = { origin: 'https://act.hoyolab.com' };
  const run = new Function('window', 'document', 'location', buildHoyolabPageBridgeScript());
  run(fakeWindow, fakeDocument, fakeLocation);
  const bridge = (fakeWindow as { __genshinOverlayHoyolab?: Record<string, (...args: unknown[]) => unknown> }).__genshinOverlayHoyolab;
  if (!bridge) throw new Error('bridge not installed');
  return {
    bridge, listeners, posts, setView, closePopup, replace, router, panel, toggleLayer, watchCallbacks, pinStore,
    marker, markerState, marker2, marker2State, window: fakeWindow, document: fakeDocument,
    mapHandlers,
    fireMap: (type: string, event: Record<string, unknown>) => {
      for (const fn of mapHandlers[type] ?? []) fn(event);
    },
    elementListeners: (el: Record<string, unknown>) => elementListeners.get(el) || [],
    mountRoot: () => { rootRef.current = root; },
  };
}

describe('HoYoLAB 페이지 브리지 스크립트', () => {
  it('같은 지도면 Leaflet setView를 애니메이션 없이 호출한다', () => {
    const { bridge, setView } = installFakePage({ mapId: 2 });
    expect(bridge.setCenter(2, 100, 200)).toEqual({ ok: true, via: 'map' });
    expect(setView).toHaveBeenCalledWith([200, 100], -3, { animate: false });
  });

  it('다른 지도면 라우터로 전환하고 center 쿼리를 남긴다', () => {
    const { bridge, replace } = installFakePage({ mapId: 2 });
    expect(bridge.setCenter(7, 100, 200)).toEqual({ ok: true, via: 'router', switched: true });
    expect(replace).toHaveBeenCalledWith({ path: '/map/7', query: { shown_types: '', center: '200,100' } });
  });

  it('위쪽에 반투명 접기/펼치기 버튼을 주입하고 클릭 시 collapse_toggle을 보내며 상태에 따라 모양/표시를 바꾼다', () => {
    expect(HOYOLAB_MAP_COLLAPSED_HEIGHT).toBe(72);
    expect(HOYOLAB_MAP_COLLAPSED_WIDTH).toBe(18);
    const { bridge, listeners, posts, document: fakeDocument, window: fakeWindow, elementListeners } = installFakePage({ mapId: 2 });
    expect((bridge as { version?: unknown }).version).toBe(21);
    const button = fakeDocument.getElementById('genshin-overlay-map-collapse') as Record<string, unknown> | null;
    expect(button).toBeTruthy();
    const style = button!.style as Record<string, unknown>;
    expect(String(style.cssText)).toContain('position:fixed');
    expect(String(style.cssText)).toContain('top:50%');
    expect(String(style.cssText)).toContain('left:0');
    expect(String(style.cssText)).toContain('transform:translateY(-50%)');
    expect(String(style.cssText)).not.toContain('left:50%');
    expect(String(style.cssText)).toContain('border-radius:0 7px 7px 0');
    expect(String(style.cssText)).toContain('width:18px');
    expect(String(style.cssText)).toContain('height:44px');
    expect(String(style.cssText)).toContain('display:flex');
    expect(String(style.cssText)).toContain('rgba(15,18,22,.5)');
    expect(button!.textContent).toBe('◀');
    expect(style.display).toBe('flex');
    const collapseStyle = fakeDocument.getElementById('genshin-overlay-map-collapse-style') as Record<string, unknown> | null;
    expect(collapseStyle).toBeTruthy();
    expect(String(collapseStyle!.textContent)).toContain('html.genshin-overlay-map-collapsed body{visibility:hidden!important;}');
    expect(String(collapseStyle!.textContent)).toContain('body>*:not(#genshin-overlay-map-collapse){visibility:hidden!important;opacity:0!important');
    expect(String(collapseStyle!.textContent)).toContain('#genshin-overlay-map-collapse{visibility:visible!important;opacity:1!important');
    expect(String(collapseStyle!.textContent)).toContain('top:14px!important;transform:none!important;');
    expect(String(collapseStyle!.textContent)).toContain('border-left:0!important;border-right:1px solid rgba(125,238,192,.45)!important;border-radius:0 7px 7px 0!important;');

    const click = elementListeners(button!).find((row) => row.type === 'click');
    expect(click).toBeTruthy();
    const clickEvent = { preventDefault: vi.fn(), stopPropagation: vi.fn(), stopImmediatePropagation: vi.fn() };
    click!.fn(clickEvent);
    expect(clickEvent.preventDefault).toHaveBeenCalled();
    expect(posts).toContainEqual({ __genshinOverlayHoyolab: true, type: 'collapse_toggle' });

    const message = listeners.find((row) => row.type === 'message');
    expect(message).toBeTruthy();
    const dispatch = (data: Record<string, unknown>) => message!.fn({
      origin: 'https://act.hoyolab.com',
      source: fakeWindow,
      data: { __genshinOverlayHoyolab: true, ...data },
    });
    dispatch({ type: 'collapse_state', collapsed: true, hidden: false });
    expect(button!.textContent).toBe('▶');
    expect(button!.title).toBe('지도 창 펼치기');
    expect(style.display).toBe('flex');
    expect(fakeDocument.documentElement.classList.contains('genshin-overlay-map-collapsed')).toBe(true);
    // 관리 모드(hidden)에서는 접힘 스타일을 적용하지 않아 페이지 전체가 정상 표시된다.
    dispatch({ type: 'collapse_state', collapsed: true, hidden: true });
    expect(button!.textContent).toBe('◀');
    expect(style.display).toBe('none');
    expect(fakeDocument.documentElement.classList.contains('genshin-overlay-map-collapsed')).toBe(false);
    dispatch({ type: 'collapse_state', collapsed: false, hidden: false });
    expect(style.display).toBe('flex');
    expect(fakeDocument.documentElement.classList.contains('genshin-overlay-map-collapsed')).toBe(false);
  });

  it('지도 컨테이너 중앙에 캐릭터 위치/방향 마커를 표시하고 숨긴다', () => {
    const { bridge } = installFakePage({ mapId: 2 });
    expect(bridge.setPlayerMarker(90, true)).toEqual({ ok: true });
    expect(bridge.setPlayerMarker(90, false)).toEqual({ ok: true, hidden: true });
  });

  it('우클릭 좌표에서 가장 가까운 마커 point_id를 찾아 전달한다', () => {
    const { bridge, listeners, posts } = installFakePage({ mapId: 2 });
    expect(bridge.markerHit(400, 300)).toEqual({ map_id: 2, point_id: 101 });
    const context = listeners.find((l) => l.type === 'contextmenu');
    expect(context).toBeTruthy();
    const event = { clientX: 400, clientY: 300, preventDefault: vi.fn(), stopPropagation: vi.fn() };
    context!.fn(event);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(posts).toContainEqual({ __genshinOverlayHoyolab: true, type: 'marker_context', map_id: 2, point_id: 101 });
  });

  it('핀 변경 훅: 베이스라인은 보내지 않고 markPointList 추가/제거만 pin_changed로 보낸다', () => {
    const { posts, pinStore, listeners } = installFakePage({ mapId: 2, withPinStore: true });
    const pins = () => posts.filter((p) => (p as { type?: string }).type === 'pin_changed') as Array<Record<string, unknown>>;
    expect(pins()).toHaveLength(0);
    // 사용자 조작 없이 전체 목록이 들어오는 초기 로딩 커밋은 전파하지 않는다.
    pinStore.commit('updateMarkPointList', [{ point_id: 101 }, { point_id: 102 }, { point_id: 103 }]);
    expect(pins()).toHaveLength(0);
    listeners.find((l) => l.type === 'pointerdown')!.fn({});
    pinStore.commit('updateMarkPointList', [{ point_id: 101 }, { point_id: 102 }, { point_id: 103 }, { point_id: 104 }]);
    expect(pins()).toEqual([{ __genshinOverlayHoyolab: true, type: 'pin_changed', map_id: 2, point_id: 104, marked: true }]);
    listeners.find((l) => l.type === 'pointerdown')!.fn({});
    pinStore.commit('updateMarkPointList', [{ point_id: 101 }, { point_id: 102 }]);
    expect(pins().at(-1)).toMatchObject({ point_id: 104, marked: false });
    pinStore.commit('unrelatedMutation', [{ point_id: 999 }]);
    expect(pins()).toHaveLength(3);
  });

  it('페이지 Vue가 브리지 설치 뒤 늦게 마운트되어도 setCenter 추적 tick에서 구독을 설치한다', () => {
    const { bridge, pinStore, posts, listeners, mountRoot } = installFakePage({
      mapId: 2, withPinStore: true, rootInitiallyMissing: true,
    });
    const pins = () => posts.filter((p) => (p as { type?: string }).type === 'pin_changed') as Array<Record<string, unknown>>;
    expect(pins()).toHaveLength(0);
    // 사용자 입력 시각만 먼저 기록하고(설치 시점이라 루트 없음), 페이지가 마운트된 뒤
    // 추적 tick이 호출하는 setCenter 경로에서 구독이 설치되는지 확인한다.
    listeners.find((l) => l.type === 'pointerdown')!.fn({});
    expect(pins()).toHaveLength(0);
    mountRoot();
    bridge.setCenter(2, 100, 200);
    pinStore.commit('updateMarkPointList', [{ point_id: 101 }, { point_id: 102, label_id: 46, id: 9002 }]);
    expect(pins()).toHaveLength(1);
    expect(pins()[0]).toMatchObject({ map_id: 2, point_id: 102, marked: true });
  });

  it('페이지 Vue가 늦게 마운트되어도 핀 버튼 pointerdown 시점에 구독을 설치한다', () => {
    const { pinStore, posts, listeners, mountRoot } = installFakePage({
      mapId: 2, withPinStore: true, rootInitiallyMissing: true,
    });
    const pins = () => posts.filter((p) => (p as { type?: string }).type === 'pin_changed') as Array<Record<string, unknown>>;
    mountRoot();
    // 캡처 단계의 pointerdown이 사이트 클릭 핸들러보다 먼저 구독을 설치한다.
    listeners.find((l) => l.type === 'pointerdown')!.fn({});
    pinStore.commit('updateMarkPointList', [{ point_id: 101 }, { point_id: 102, label_id: 46, id: 9002 }]);
    expect(pins()).toHaveLength(1);
    expect(pins()[0]).toMatchObject({ map_id: 2, point_id: 102, marked: true });
  });

  it('지도 창에서 사용자가 마커를 핀/언핀하면 마커 투명도를 먼저 반영하고 말풍선을 닫는다', () => {
    const { pinStore, listeners, closePopup, marker2, marker2State, window: fakeWindow } = installFakePage({ mapId: 2, withPinStore: true });
    expect(closePopup).not.toHaveBeenCalled();
    listeners.find((l) => l.type === 'pointerdown')!.fn({});
    pinStore.commit('updateMarkPointList', [{ point_id: 101 }, { point_id: 102, label_id: 46, id: 9002 }]);
    // 팝업은 닫히기 전에 Leaflet 마커가 marked 상태(투명)로 바뀌어야 한다.
    expect(marker2.setMarkedState).toHaveBeenCalledWith('marked', 9002);
    expect(marker2State.marked).toBe(true);
    // 팝업이 열려 selected 상태면 setMarkedState만으로는 투명도가 바뀌지 않으므로 직접 반영한다.
    expect(marker2.setOpacity).toHaveBeenCalledWith(0.3);
    expect(closePopup).toHaveBeenCalledTimes(1);
    listeners.find((l) => l.type === 'pointerdown')!.fn({});
    pinStore.commit('updateMarkPointList', [{ point_id: 101 }]);
    expect(marker2.setMarkedState).toHaveBeenCalledWith('default');
    expect(marker2State.marked).toBe(false);
    expect(marker2.setOpacity).toHaveBeenCalledWith(1);
    expect(closePopup).toHaveBeenCalledTimes(2);
    // 변경이 없는 커밋이나 앱이 적용한(억제된) 변경은 말풍선을 닫지 않는다.
    pinStore.commit('updateMarkPointList', [{ point_id: 101 }]);
    expect(closePopup).toHaveBeenCalledTimes(2);
    (fakeWindow as Record<string, unknown>).__genshinOverlaySuppressPinWatch = true;
    pinStore.commit('updateMarkPointList', [{ point_id: 101 }, { point_id: 103 }]);
    expect(closePopup).toHaveBeenCalledTimes(2);
  });

  it('핀 변경 훅: 추가된 표시 기록의 label_id/record_id도 함께 보낸다', () => {
    const { posts, pinStore, listeners } = installFakePage({ mapId: 2, withPinStore: true });
    listeners.find((l) => l.type === 'pointerdown')!.fn({});
    pinStore.commit('updateMarkPointList', [
      { point_id: 101 },
      { point_id: 102, label_id: 46, id: 9002 },
    ]);
    const added = posts.find((p) => (p as { type?: string }).type === 'pin_changed' && (p as { marked?: boolean }).marked === true);
    expect(added).toMatchObject({ point_id: 102, marked: true, label_id: 46, record_id: 9002 });
  });

  it('같은 페이지의 관리 어댑터가 핀 상태를 갱신할 때는 pin_changed를 되돌려 보내지 않는다', () => {
    const { window, posts, pinStore, listeners } = installFakePage({ mapId: 2, withPinStore: true });
    listeners.find((l) => l.type === 'pointerdown')!.fn({});
    (window as Record<string, unknown>).__genshinOverlaySuppressPinWatch = true;
    pinStore.commit('updateMarkPointList', [{ point_id: 101 }, { point_id: 102, label_id: 1, id: 1102 }]);
    const pins = () => posts.filter((p) => (p as { type?: string }).type === 'pin_changed');
    expect(pins()).toHaveLength(0);
    (window as Record<string, unknown>).__genshinOverlaySuppressPinWatch = false;
    pinStore.commit('updateMarkPointList', [{ point_id: 101 }, { point_id: 102, label_id: 1, id: 1102 }, { point_id: 103 }]);
    expect(pins()).toHaveLength(1);
    expect(pins()[0]).toMatchObject({ point_id: 103, marked: true });
  });

  it('다른 페이지에서 온 핀 변경을 Vuex와 Leaflet 마커에 즉시 반영하고 자기 pin_changed는 보내지 않는다', () => {
    const { bridge, pinStore, posts, marker, markerState, marker2, marker2State } = installFakePage({ mapId: 2, withPinStore: true });
    markerState.marked = true;
    const result = bridge.applyMarkedChanges(2, [
      { point_id: 101, marked: false },
      { point_id: 102, marked: true, id: 1102, label_id: 46 },
    ]);
    expect(result).toMatchObject({ ok: true, applied: 2, markers: 2, page_map_id: 2 });
    expect(pinStore.state.markPointList).toEqual([{ point_id: 102, label_id: 46, id: 1102 }]);
    expect(marker.setMarkedState).toHaveBeenCalledWith('default');
    expect(marker2.setMarkedState).toHaveBeenCalledWith('marked', 1102);
    expect(markerState.marked).toBe(false);
    expect(marker2State.marked).toBe(true);
    const pins = posts.filter((p) => (p as { type?: string }).type === 'pin_changed');
    expect(pins).toHaveLength(0);
  });

  it('다른 지도를 보는 지도 창 페이지는 핀 변경을 거부하고 잘못된 형식도 막는다', () => {
    const { bridge, pinStore } = installFakePage({ mapId: 2, withPinStore: true });
    expect(bridge.applyMarkedChanges(7, [{ point_id: 101, marked: false }]))
      .toMatchObject({ ok: false, reason: 'map-mismatch', page_map_id: 2 });
    expect(bridge.applyMarkedChanges(2, [{ point_id: -1, marked: true }]))
      .toMatchObject({ ok: false, reason: 'invalid-changes' });
    expect(pinStore.state.markPointList).toEqual([{ point_id: 101 }]);
  });

  it('마커 표시 선택 읽기: leaf 상태와 그룹 AND를 돌려준다', () => {
    const { bridge } = installFakePage({ mapId: 2, withFilterPanel: true });
    expect(bridge.labels()).toEqual({
      ok: true,
      labels: [
        { label_id: 31, visible: true, name: '상자' },
        { label_id: 32, visible: false, name: '신상' },
        { label_id: 81, visible: true, name: '월드 퀘스트' },
      ],
      groups: [
        { label_id: 3, visible: false, name: '전사' },
        { label_id: 8, visible: true, name: '월드' },
      ],
      page_map_id: 2,
    });
  });

  it('마커 표시 선택 적용: 다른 값만 토글하고 없는 종류는 무시한다', async () => {
    const { bridge, panel, toggleLayer } = installFakePage({ mapId: 2, withFilterPanel: true });
    const result = await bridge.setLabels([
      { label_id: 31, visible: false },
      { label_id: 32, visible: true },
      { label_id: 81, visible: true },
      { label_id: 99, visible: false },
      { label_id: 33, visible: true },
    ]);
    expect(result).toMatchObject({ ok: true, considered: 4, changed: 3, page_map_id: 2 });
    expect(toggleLayer).toHaveBeenCalledTimes(3);
    expect(panel.filteredMarkerTypesData[0]!.children[0]!.layerVisible).toBe(false);
    expect(panel.filteredMarkerTypesData[0]!.children[1]!.layerVisible).toBe(true);
    expect(panel.filteredMarkerTypesData[0]!.children[2]!.layerVisible).toBe(true);
    expect(panel.filteredMarkerTypesData[1]!.children[0]!.layerVisible).toBe(true);

    const invalid = await bridge.setLabels([{ label_id: -1, visible: true }]);
    expect(invalid).toMatchObject({ ok: false, reason: 'invalid-filters' });
    expect(toggleLayer).toHaveBeenCalledTimes(3);
  });

  it('표시 선택 변경 훅: 설치 시 베이스라인을 보내고 toggle 후 변경만 다시 보낸다', async () => {
    const { panel, posts } = installFakePage({ mapId: 2, withFilterPanel: true });
    const changed = () => posts.filter((p) => (p as { type?: string }).type === 'labels_changed') as Array<Record<string, unknown>>;
    expect(changed()).toHaveLength(1);
    expect(changed()[0]).toMatchObject({
      __genshinOverlayHoyolab: true, type: 'labels_changed', baseline: true, page_map_id: 2,
      labels: [
        { label_id: 31, visible: true, name: '상자' },
        { label_id: 32, visible: false, name: '신상' },
        { label_id: 81, visible: true, name: '월드 퀘스트' },
      ],
    });

    await panel.toggleLayer(panel.filteredMarkerTypesData[0]!.children[0]!, false);
    await new Promise((resolve) => setTimeout(resolve, 160));
    expect(changed()).toHaveLength(2);
    expect(changed()[1]).toMatchObject({
      labels: [
        { label_id: 31, visible: false, name: '상자' },
        { label_id: 32, visible: false, name: '신상' },
        { label_id: 81, visible: true, name: '월드 퀘스트' },
      ],
    });
    expect(changed()[1]!.baseline).toBeUndefined();

    await panel.toggleLayer(panel.filteredMarkerTypesData[0]!.children[0]!, false);
    await new Promise((resolve) => setTimeout(resolve, 160));
    expect(changed()).toHaveLength(2);
  });

  it('표시 선택 변경 훅: $watch deep은 쓰지 않고 토글 래핑으로 감지한다', async () => {
    const { panel, posts, watchCallbacks } = installFakePage({ mapId: 2, withFilterPanel: true, withWatch: true });
    expect(watchCallbacks).toHaveLength(0);

    await panel.toggleLayer(panel.filteredMarkerTypesData[0]!.children[1]!, true);
    await new Promise((resolve) => setTimeout(resolve, 160));
    const changed = posts.filter((p) => (p as { type?: string }).type === 'labels_changed') as Array<Record<string, unknown>>;
    expect(changed).toHaveLength(2);
    expect(changed[1]).toMatchObject({
      labels: [
        { label_id: 31, visible: true, name: '상자' },
        { label_id: 32, visible: true, name: '신상' },
        { label_id: 81, visible: true, name: '월드 퀘스트' },
      ],
    });
  });

  it('표시 선택 훅 탐색이 예외를 던져도 브리지는 설치된다', () => {
    const { bridge, setView } = installFakePage({ mapId: 2, withFilterPanel: true, throwingChild: true });
    expect(bridge.setCenter(2, 100, 200)).toEqual({ ok: true, via: 'map' });
    expect(setView).toHaveBeenCalledWith([200, 100], -3, { animate: false });
  });

  it('필터 패널이 없으면 읽기/적용 모두 실패를 돌려준다', async () => {
    const { bridge } = installFakePage({ mapId: 2 });
    expect(bridge.labels()).toMatchObject({ ok: false, reason: 'no-filter-panel', labels: [] });
    expect(await bridge.setLabels([{ label_id: 31, visible: false }])).toMatchObject({ ok: false, reason: 'no-filter-panel' });
  });

  it('페이지가 늦게 준비되어 플레이어 마커가 숨겨진 상태여도 팝업 훅을 설치하고 늦게 마운트된 내용도 표시한다', async () => {
    const { mapHandlers, fireMap, mountRoot } = installFakePage({ mapId: 2, rootInitiallyMissing: true });
    expect(mapHandlers.popupopen).toBeUndefined();
    mountRoot();
    // 지도 컴포넌트가 브리지 설치 뒤에 나타나도 재시도로 팝업 훅이 설치된다.
    await new Promise((resolve) => setTimeout(resolve, 560));
    expect(mapHandlers.popupopen?.length).toBe(1);
    expect(mapHandlers.popupclose?.length).toBe(1);

    // popupopen 시점에는 사이트가 팝업 내용(.map-popup)을 아직 마운트하지 않았을 수 있다.
    let contentReady = false;
    const classSet = new Set<string>();
    const style: Record<string, unknown> = {
      setProperty(name: string, value: string) { style[name] = value; },
    };
    const container = {
      isConnected: true,
      style,
      classList: {
        add: (name: string) => classSet.add(name),
        contains: (name: string) => classSet.has(name),
      },
      querySelector: (selector: string) => selector === '.map-popup' && contentReady ? { className: 'map-popup' } : null,
      getBoundingClientRect: () => ({ left: 10, top: 10, right: 220, bottom: 110, width: 210, height: 100 }),
    };
    const popup = { options: {} as Record<string, unknown>, _container: container, isOpen: () => true, update: vi.fn() };
    fireMap('popupopen', { popup });
    await new Promise((resolve) => setTimeout(resolve, 70));
    expect(classSet.has('genshin-overlay-map-popup')).toBe(false);
    contentReady = true;
    await new Promise((resolve) => setTimeout(resolve, 90));
    expect(classSet.has('genshin-overlay-map-popup')).toBe(true);
    expect(style.display).toBe('block');
    expect(popup.options.autoPan).toBe(false);
    expect(popup.update).toHaveBeenCalled();
  });

  it('드래그/휠 직후에는 잠시 중심 이동을 멈춘다', () => {
    const { bridge, listeners } = installFakePage({ mapId: 2 });
    const down = listeners.find((l) => l.type === 'pointerdown');
    expect(down).toBeTruthy();
    down!.fn({});
    expect(bridge.setCenter(2, 100, 200)).toEqual({ ok: true, paused: true });
    expect(bridge.setPlayerMarker(0, true)).toEqual({ ok: true, paused: true });
  });

  it('숨김 지도 창 페이지 브리지에서도 마커 상세를 읽고 캐시한다', async () => {
    const fetch = vi.fn(async (url: string) => {
      const pointId = Number(new URL(url).searchParams.get('point_id'));
      if (pointId === 404) return { ok: true, json: async () => ({ retcode: -1, data: null }) };
      return {
        ok: true,
        json: async () => ({
          retcode: 0,
          data: {
            info: {
              id: pointId,
              label_id: 79,
              content: '바위 슬라임 처치시 평범한 보물상자 획득',
              img: 'https://upload-static.hoyoverse.com/wiki-ys-map/example.png',
            },
            last_update_time: '2026-12-09 12:00:00',
          },
        }),
      };
    });
    const { bridge } = installFakePage({ mapId: 2, fetch });
    const detail = await bridge.detail(4482);
    expect(detail).toMatchObject({
      ok: true, point_id: 4482, label_id: 79,
      content: '바위 슬라임 처치시 평범한 보물상자 획득',
      img: 'https://upload-static.hoyoverse.com/wiki-ys-map/example.png',
      last_update_time: '2026-12-09 12:00:00',
    });
    await bridge.detail(4482);
    expect(fetch).toHaveBeenCalledTimes(1);
    const missing = await bridge.detail(404);
    expect(missing).toMatchObject({ ok: false, point_id: 404, img: null });
    expect(String(missing.error)).toContain('HoYoLAB');
  });
});
