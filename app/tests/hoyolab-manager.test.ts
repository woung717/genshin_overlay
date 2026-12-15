// HoYoLAB 관리 창 페이지 어댑터와 직접 호출 트랜스포트 검증.
// 실제 HoYoLAB/계정 없이 가짜 페이지 컨텍스트에서 계정·읽기·쓰기·표시 선택·상세를 실행한다.
import { describe, expect, it, vi } from 'vitest';
import { buildSync } from 'esbuild';
import vm from 'node:vm';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import {
  HOYOLAB_MANAGER_NOT_READY_MESSAGE,
  createHoyolabManagerTransport,
  managerCallScript,
  validateManagerAccountResponse,
  validateManagerLabelsWriteResponse,
  validateManagerQueryResponse,
  validateManagerWriteResponse,
} from '../electron/hoyolab-manager';

const ROOT = path.resolve(__dirname, '..');

function bundleAdapter(): string {
  const result = buildSync({
    entryPoints: [path.join(ROOT, 'hoyolab-page', 'manager-adapter.ts')],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: ['chrome130'],
    logLevel: 'silent',
  });
  return result.outputFiles[0].text;
}

const ADAPTER_CODE = bundleAdapter();
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 15));

interface ManagerApi {
  version: number;
  account(): Promise<Record<string, unknown>>;
  query(input: unknown): Promise<Record<string, unknown>>;
  write(input: unknown): Promise<Record<string, unknown>>;
  focus(input: unknown): Promise<Record<string, unknown>>;
  labels(): Promise<Record<string, unknown>>;
  labelsWrite(filters: unknown): Promise<Record<string, unknown>>;
  detail(pointId: unknown): Promise<Record<string, unknown>>;
  applyMarkedChanges(input: unknown): Promise<Record<string, unknown>>;
}

function pageContext(options: {
  account?: unknown;
  accountSequence?: unknown[];
  vueRoot?: Record<string, unknown> | null;
  marked?: number[];
} = {}) {
  const listeners: Array<(event: Record<string, unknown>) => void> = [];
  const documentListeners: Array<{ type: string; listener: (event: Record<string, unknown>) => void }> = [];
  const posted: Array<Record<string, unknown>> = [];
  const accountQueue = [...(options.accountSequence ?? [])];
  const marked = new Set<number>(options.marked ?? [101]);
  const windowObject: Record<string, unknown> = {
    top: null,
    postMessage: vi.fn((message: Record<string, unknown>) => { posted.push(message); }),
    addEventListener: vi.fn((type: string, listener: (event: Record<string, unknown>) => void) => {
      if (type === 'hashchange') listeners.push(listener);
    }),
    communityInit: {
      getUserInfo: vi.fn(async () => accountQueue.length
        ? accountQueue.shift()
        : (options.account ?? { user_info: { uid: 12345, nickname: '여행자' } })),
    },
  };
  windowObject.top = windowObject;
  const documentObject = {
    querySelector: vi.fn((selector: string) => selector === '#root' ? options.vueRoot ?? null : null),
    addEventListener: vi.fn((type: string, listener: (event: Record<string, unknown>) => void) => {
      documentListeners.push({ type, listener });
    }),
  };
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes('/v1/map/label/tree')) {
      return { ok: true, json: async () => ({ retcode: 0, data: { tree: [{ id: 1, name: '상자', children: [] }] } }) };
    }
    if (url.includes('/v3/map/point/list')) {
      return { ok: true, json: async () => ({ retcode: 0, data: { point_list: [
        { id: 101, label_id: 1, area_id: 16, x_pos: 10, y_pos: 20, point_group: { group_id: 1, floor_id: 0 } },
        { id: 102, label_id: 1, area_id: 16, x_pos: 999, y_pos: 999, point_group: null },
      ] } }) };
    }
    if (url.includes('/v1/map/point/mark_map_point_list')) {
      return {
        ok: true,
        json: async () => ({
          retcode: 0,
          data: {
            list: [...marked].map((pointId) => ({ point_id: pointId, label_id: 1, id: pointId + 1000 })),
          },
        }),
      };
    }
    if (url.includes('/v1/map/point/info')) {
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
    }
    if (url.includes('/add_mark_map_point') || url.includes('/new_del_mark_map_point')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as { point_id?: number };
      const pointId = Number(body.point_id);
      if (url.includes('/add_mark_map_point')) marked.add(pointId);
      else marked.delete(pointId);
      return { ok: true, json: async () => ({ retcode: 0, data: { id: pointId + 1000 } }) };
    }
    if (url.includes('/v1/user/info')) {
      return { ok: true, json: async () => ({ retcode: -2004, data: null }) };
    }
    return { ok: true, json: async () => ({ retcode: 0, data: {} }) };
  });
  const context = {
    window: windowObject,
    document: documentObject,
    location: { origin: 'https://act.hoyolab.com', href: 'https://act.hoyolab.com/ys/app/interactive-map/index.html' },
    fetch,
    setTimeout,
    clearTimeout,
    AbortController,
    URL,
    console,
  };
  return { context, windowObject, posted, fetch, listeners, documentListeners };
}

function install(ctx: ReturnType<typeof pageContext>): ManagerApi {
  vm.runInNewContext(ADAPTER_CODE, ctx.context, { filename: 'manager-adapter.js' });
  const api = ctx.windowObject.__genshinOverlayHoyolabManager as ManagerApi | undefined;
  if (!api) throw new Error('manager adapter not installed');
  return api;
}

describe('HoYoLAB 관리 창 페이지 어댑터', () => {
  it('계정 SDK를 안정적인 ID로 반환하고 페이지 지도 ID를 함께 돌려준다', async () => {
    const ctx = pageContext({
      vueRoot: { __vue__: {
        $router: { currentRoute: { params: { mapId: '2' }, query: {} }, replace: vi.fn() },
      } },
    });
    const api = install(ctx);
    const result = await api.account();
    expect(result).toMatchObject({
      ok: true, account: '12345', account_name: '여행자', page_map_id: 2,
    });
  });

  it('bbox 조회는 공개 포인트를 공간 필터링하고 표면(floor 0)을 null로 정규화한다', async () => {
    const ctx = pageContext({
      vueRoot: { __vue__: {
        $router: { currentRoute: { params: { mapId: '2' }, query: {} }, replace: vi.fn() },
      } },
    });
    const api = install(ctx);
    const response = await api.query({
      mapId: 2,
      bbox: { x0: 0, y0: 0, x1: 100, y1: 100 },
      labelIds: null,
      includeMarkers: true,
    });
    expect(response).toMatchObject({ ok: true, complete: true, account: '12345', page_map_id: 2 });
    expect(response.markers).toEqual([
      { point_id: 101, label_id: 1, x: 10, y: 20, floor_id: null, area_id: 16 },
    ]);
    expect(response.collected).toEqual([101]);
  });

  it('includeMarkers=false 조회는 공개 포인트 목록을 내려받지 않고 수집 목록만 돌려준다', async () => {
    const ctx = pageContext({});
    const api = install(ctx);
    const response = await api.query({ mapId: 2, bbox: null, labelIds: null, includeMarkers: false });
    expect(response).toMatchObject({ ok: true, markers: [], collected: [101], complete: true, account: '12345' });
    const urls = ctx.fetch.mock.calls.map((call) => String(call[0]));
    expect(urls.some((url) => url.includes('/v3/map/point/list'))).toBe(false);
    expect(urls.some((url) => url.includes('/v1/map/label/tree'))).toBe(false);
  });

  it('쓰기 성공 후 서버 목록을 재조회 검증하고 페이지 마커 아이콘을 즉시 갱신한다', async () => {
    const state: { markPointList: Array<{ point_id: number; label_id?: number; id?: number }> } = {
      markPointList: [{ point_id: 101, label_id: 1, id: 1101 }],
    };
    const markerA = {
      marked: true,
      options: { opacity: 0.3, state: 'default' },
      setMarkedState: vi.fn((kind: string) => { markerA.marked = kind === 'marked'; }),
    };
    const markerB = {
      marked: false,
      options: { opacity: 1, state: 'default' },
      setMarkedState: vi.fn((kind: string) => { markerB.marked = kind === 'marked'; }),
    };
    const commit = vi.fn((type: string, payload: unknown) => {
      if (type === 'updateMarkPointList') state.markPointList = payload as typeof state.markPointList;
    });
    const component = {
      $route: { params: { mapId: '2' } },
      $store: { state, commit },
      markerList: [
        { id: 101, label_id: 1, marker: markerA },
        { id: 102, label_id: 1, marker: markerB },
      ],
      ciLayer: { throttleReset: vi.fn() },
      refreshMarkStatus: vi.fn(),
      $gemit: vi.fn(),
    };
    const ctx = pageContext({ vueRoot: { __vue__: { $children: [component] } } });
    const api = install(ctx);

    const marked = await api.write({ mapId: 2, ops: [{ point_id: 102, action: 'mark' }] });
    expect(marked).toMatchObject({ ok: true, verified: true, page_synced: true });
    expect(state.markPointList.map((row) => row.point_id).sort()).toEqual([101, 102]);
    expect(markerB.setMarkedState).toHaveBeenCalledWith('marked', 1102);
    expect(marked.results).toEqual([
      { point_id: 102, action: 'mark', ok: true, record_id: 1102, label_id: 1 },
    ]);

    const unmarked = await api.write({ mapId: 2, ops: [{ point_id: 101, action: 'unmark' }] });
    expect(unmarked).toMatchObject({ ok: true, verified: true, page_synced: true });
    expect(state.markPointList.map((row) => row.point_id)).toEqual([102]);
    expect(markerA.setMarkedState).toHaveBeenCalledWith('default');
    expect(markerA.marked).toBe(false);
  });

  it('다른 페이지의 핀 변경을 관리 창 페이지 Vuex·마커에 즉시 반영하고 자기 이벤트는 되돌리지 않는다', async () => {
    const state: { markPointList: Array<{ point_id: number; label_id?: number; id?: number }> } = {
      markPointList: [{ point_id: 101, label_id: 1, id: 1101 }],
    };
    const subscribers: Array<(mutation: { type?: string }, s: typeof state) => void> = [];
    const store = {
      state,
      subscribe: vi.fn((fn: (mutation: { type?: string }, s: typeof state) => void) => { subscribers.push(fn); }),
      commit: vi.fn((type: string, payload: unknown) => {
        if (type !== 'updateMarkPointList') return;
        state.markPointList = payload as typeof state.markPointList;
        for (const fn of subscribers) fn({ type }, state);
      }),
    };
    const markerA = { marked: true, setMarkedState: vi.fn((kind: string) => { markerA.marked = kind === 'marked'; }) };
    const markerB = { marked: false, setMarkedState: vi.fn((kind: string) => { markerB.marked = kind === 'marked'; }) };
    const component = {
      currentMapId: 2,
      $route: { params: { mapId: '2' } },
      $store: store,
      markerList: [
        { id: 101, label_id: 1, marker: markerA },
        { id: 102, label_id: 1, marker: markerB },
      ],
      ciLayer: { throttleReset: vi.fn() },
      refreshMarkStatus: vi.fn(),
      $gemit: vi.fn(),
    };
    const ctx = pageContext({ vueRoot: { __vue__: {
      $router: { currentRoute: { params: { mapId: '2' }, query: {} }, replace: vi.fn() },
      $store: store,
      $children: [component],
    } } });
    const api = install(ctx);
    const result = await api.applyMarkedChanges({
      mapId: 2,
      changes: [
        { point_id: 101, marked: false },
        { point_id: 102, marked: true, id: 1102, label_id: 1 },
      ],
    });
    expect(result).toMatchObject({ ok: true, applied: 2, markers: 2, page_map_id: 2 });
    expect(state.markPointList).toEqual([{ point_id: 102, label_id: 1, id: 1102 }]);
    expect(markerA.setMarkedState).toHaveBeenCalledWith('default');
    expect(markerB.setMarkedState).toHaveBeenCalledWith('marked', 1102);
    expect(ctx.posted.filter((m) => m.type === 'pin_changed')).toHaveLength(0);
  });

  it('관리 창 페이지에서 사용자가 핀/언핀하면 기록 정보와 함께 pin_changed를 보낸다', async () => {
    const state: { markPointList: Array<{ point_id: number; label_id?: number; id?: number }> } = {
      markPointList: [{ point_id: 101, label_id: 1, id: 1101 }],
    };
    const subscribers: Array<(mutation: { type?: string }, s: typeof state) => void> = [];
    const store = {
      state,
      subscribe: vi.fn((fn: (mutation: { type?: string }, s: typeof state) => void) => { subscribers.push(fn); }),
      commit: vi.fn((type: string, payload: unknown) => {
        if (type !== 'updateMarkPointList') return;
        state.markPointList = payload as typeof state.markPointList;
        for (const fn of subscribers) fn({ type }, state);
      }),
    };
    const closePopup = vi.fn();
    const component = {
      currentMapId: 2,
      $route: { params: { mapId: '2' } },
      $store: store,
      map: { setView: vi.fn(), getZoom: () => -3, closePopup },
      markerList: [],
    };
    const ctx = pageContext({ vueRoot: { __vue__: {
      $router: { currentRoute: { params: { mapId: '2' }, query: {} }, replace: vi.fn() },
      $store: store,
      $children: [component],
    } } });
    const api = install(ctx);
    // 페이지 초기 로딩(사용자 입력 없음)의 전체 목록 커밋은 전파하지 않는다.
    store.commit('updateMarkPointList', [{ point_id: 101, label_id: 1, id: 1101 }, { point_id: 102, label_id: 2, id: 1102 }]);
    expect(ctx.posted.filter((m) => m.type === 'pin_changed')).toHaveLength(0);
    expect(closePopup).not.toHaveBeenCalled();
    // 사용자 클릭 직후의 실제 핀 변경만 알리고 열려 있던 말풍선을 닫는다.
    for (const entry of ctx.documentListeners) if (entry.type === 'pointerdown') entry.listener({});
    store.commit('updateMarkPointList', [{ point_id: 101, label_id: 1, id: 1101 }, { point_id: 102, label_id: 2, id: 1102 }, { point_id: 103, label_id: 3, id: 1103 }]);
    const pins = ctx.posted.filter((m) => m.type === 'pin_changed');
    expect(pins).toHaveLength(1);
    expect(pins[0]).toMatchObject({
      __genshinOverlayHoyolab: true, type: 'pin_changed', map_id: 2,
      point_id: 103, marked: true, label_id: 3, record_id: 1103,
    });
    expect(closePopup).toHaveBeenCalledTimes(1);
    store.commit('updateMarkPointList', [{ point_id: 101, label_id: 1, id: 1101 }]);
    const removed = ctx.posted.filter((m) => m.type === 'pin_changed')[1];
    expect(removed).toMatchObject({ type: 'pin_changed', point_id: 102, marked: false });
    expect(closePopup).toHaveBeenCalledTimes(2);
    expect(api.version).toBe(1);
  });

  it('다른 지도를 보는 관리 창 페이지는 핀 변경 적용을 거부한다', async () => {
    const state = { markPointList: [] as Array<{ point_id: number }> };
    const component = {
      currentMapId: 7,
      $route: { params: { mapId: '7' } },
      $store: { state, commit: vi.fn() },
      markerList: [],
      refreshMarkStatus: vi.fn(),
    };
    const ctx = pageContext({ vueRoot: { __vue__: {
      $router: { currentRoute: { params: { mapId: '7' }, query: {} }, replace: vi.fn() },
      $children: [component],
    } } });
    const api = install(ctx);
    const result = await api.applyMarkedChanges({ mapId: 2, changes: [{ point_id: 101, marked: true }] });
    expect(result).toMatchObject({ ok: false, page_map_id: 7 });
    expect(String(result.reason)).toContain('map-mismatch');
    expect(component.$store.commit).not.toHaveBeenCalled();
  });

  it('같은 포인트의 mark/unmark가 함께 있어도 마지막 의도만 서버에 보낸다', async () => {
    const marker = { marked: false, setMarkedState: vi.fn(), options: {} };
    const component = {
      currentMapId: 2,
      $route: { params: { mapId: '2' } },
      $store: { state: { markPointList: [] as unknown[] }, commit: vi.fn() },
      markerList: [{ id: 102, label_id: 1, marker }],
      ciLayer: { throttleReset: vi.fn() },
      refreshMarkStatus: vi.fn(),
      $gemit: vi.fn(),
    };
    const ctx = pageContext({ vueRoot: { __vue__: { $children: [component] } } });
    const api = install(ctx);
    const result = await api.write({
      mapId: 2,
      ops: [{ point_id: 102, action: 'mark' }, { point_id: 102, action: 'unmark' }],
    });
    const writeUrls = ctx.fetch.mock.calls.map((call) => String(call[0]));
    expect(writeUrls.filter((url) => url.includes('/add_mark_map_point'))).toHaveLength(0);
    expect(writeUrls.filter((url) => url.includes('/new_del_mark_map_point'))).toHaveLength(1);
    expect(result).toMatchObject({
      ok: true, verified: true, page_synced: true,
      results: [{ point_id: 102, action: 'unmark', ok: true }],
    });
  });

  it('계정을 확인하지 못하면 원격 쓰기를 보내지 않는다', async () => {
    const ctx = pageContext({ account: {} });
    const api = install(ctx);
    const result = await api.write({ mapId: 2, ops: [{ point_id: 101, action: 'mark' }] });
    expect(result).toMatchObject({ ok: false, verified: false, account: null });
    const urls = ctx.fetch.mock.calls.map((call) => String(call[0]));
    expect(urls.some((url) => url.includes('/add_mark_map_point') || url.includes('/new_del_mark_map_point'))).toBe(false);
  });

  it('다른 지도를 보고 있으면 페이지 아이콘 상태를 건드리지 않는다', async () => {
    const marker = { marked: false, setMarkedState: vi.fn(), options: {} };
    const component = {
      $route: { params: { mapId: '7' } },
      $store: { state: { markPointList: [] as unknown[] }, commit: vi.fn() },
      markerList: [{ id: 102, label_id: 1, marker }],
      ciLayer: { throttleReset: vi.fn() },
      refreshMarkStatus: vi.fn(),
      $gemit: vi.fn(),
    };
    const ctx = pageContext({ vueRoot: { __vue__: { $children: [component] } } });
    const api = install(ctx);
    const result = await api.write({ mapId: 2, ops: [{ point_id: 102, action: 'mark' }] });
    expect(component.$store.commit).not.toHaveBeenCalled();
    expect(marker.setMarkedState).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: true, verified: true, page_synced: false });
  });

  it('표시 선택 읽기/적용은 filterPanel의 leaf 상태와 그룹 AND를 사용한다', async () => {
    const toggleLayer = vi.fn(async (node: { layerVisible?: boolean }, visible: boolean) => { node.layerVisible = visible; });
    const panel = {
      filteredMarkerTypesData: [
        { id: 3, name: '전사', children: [
          { id: 31, name: '상자', parent_id: 3, point_count: 5, layerVisible: true },
          { id: 32, name: '신상', parent_id: 3, point_count: 2, layerVisible: false },
          { id: 33, name: '별풍선', parent_id: 3, point_count: 9, layerVisible: true },
        ] },
      ],
      toggleLayer,
    };
    const ctx = pageContext({ vueRoot: { __vue__: {
      $router: { currentRoute: { params: { mapId: '2' }, query: {} }, replace: vi.fn() },
      $children: [panel],
    } } });
    const api = install(ctx);
    const read = await api.labels();
    expect(read).toMatchObject({ ok: true, page_map_id: 2 });
    expect(read.labels).toEqual([
      { label_id: 31, visible: true, name: '상자' },
      { label_id: 32, visible: false, name: '신상' },
      { label_id: 33, visible: true, name: '별풍선' },
    ]);
    expect(read.groups).toEqual([{ label_id: 3, visible: false, name: '전사' }]);

    const write = await api.labelsWrite([
      { label_id: 31, visible: false },
      { label_id: 32, visible: true },
      { label_id: 99, visible: false },
    ]);
    expect(write).toMatchObject({ ok: true, considered: 2, changed: 2 });
    expect(toggleLayer).toHaveBeenCalledTimes(2);
    expect(panel.filteredMarkerTypesData[0]!.children[2]!.layerVisible).toBe(true);
  });

  it('표시 선택 변경 훅은 설치 시 베이스라인을 보내고 실제 토글 후 변경만 다시 보낸다', async () => {
    const toggleLayer = vi.fn(async (node: { layerVisible?: boolean }, visible: boolean) => { node.layerVisible = visible; });
    const panel = {
      filteredMarkerTypesData: [
        { id: 3, name: '전사', children: [
          { id: 31, name: '상자', parent_id: 3, layerVisible: true },
          { id: 32, name: '신상', parent_id: 3, layerVisible: false },
        ] },
      ],
      toggleLayer,
    };
    const ctx = pageContext({ vueRoot: { __vue__: {
      $router: { currentRoute: { params: { mapId: '2' }, query: {} }, replace: vi.fn() },
      $children: [panel],
    } } });
    const api = install(ctx);
    const changedPosts = () => ctx.posted.filter((m) => m.type === 'labels_changed') as Array<Record<string, unknown>>;
    expect(changedPosts()).toHaveLength(1);
    expect(changedPosts()[0]).toMatchObject({
      __genshinOverlayHoyolab: true,
      type: 'labels_changed', baseline: true, page_map_id: 2,
      labels: [
        { label_id: 31, visible: true, name: '상자' },
        { label_id: 32, visible: false, name: '신상' },
      ],
    });

    await panel.toggleLayer(panel.filteredMarkerTypesData[0]!.children[0]!, false);
    await new Promise((resolve) => setTimeout(resolve, 140));
    expect(changedPosts()).toHaveLength(2);
    expect(changedPosts()[1]).toMatchObject({
      type: 'labels_changed',
      labels: [
        { label_id: 31, visible: false, name: '상자' },
        { label_id: 32, visible: false, name: '신상' },
      ],
    });
    expect(changedPosts()[1]!.baseline).toBeUndefined();

    // 같은 값으로 다시 토글하면 서명이 같아 이벤트를 보내지 않는다.
    await panel.toggleLayer(panel.filteredMarkerTypesData[0]!.children[0]!, false);
    await new Promise((resolve) => setTimeout(resolve, 140));
    expect(changedPosts()).toHaveLength(2);
    expect(api.version).toBe(1);
  });

  it('표시 항목 패널이 없으면 이유를 담은 오류 응답을 돌려준다', async () => {
    const ctx = pageContext({});
    const api = install(ctx);
    const read = await api.labels();
    expect(read).toMatchObject({ ok: false, labels: [], groups: [] });
    expect(String(read.error)).toContain('마커 종류 패널');
    const write = await api.labelsWrite([{ label_id: 31, visible: false }]);
    expect(write).toMatchObject({ ok: false, considered: 0, changed: 0 });
  });

  it('게임 위치 focus 요청을 currentMapId가 일치하는 Leaflet 지도로 보낸다', async () => {
    const outerSetView = vi.fn();
    const innerSetView = vi.fn();
    const outerMap = { setView: outerSetView, getZoom: () => -1 };
    const innerMap = { setView: innerSetView, getZoom: () => -2.5 };
    const ctx = pageContext({ vueRoot: { __vue__: {
      $router: { currentRoute: { params: { mapId: '2' }, query: {} }, replace: vi.fn() },
      $children: [
        { $options: { name: 'MhyGameGis' }, map: outerMap, $children: [{ currentMapId: 2, map: innerMap }] },
      ],
    } } });
    const api = install(ctx);
    const result = await api.focus({ mapId: 2, x: 123.5, y: -456.25 });
    expect(result).toMatchObject({ ok: true, via: 'map' });
    expect(innerSetView).toHaveBeenCalledWith([-456.25, 123.5], -2.5, { animate: true });
    expect(outerSetView).not.toHaveBeenCalled();
  });

  it('마커 상세를 공개 상세 API에서 읽고 실패는 오류 응답으로 돌려준다', async () => {
    const ctx = pageContext({});
    const api = install(ctx);
    const detail = await api.detail(4482);
    expect(detail).toMatchObject({
      ok: true, point_id: 4482, label_id: 79,
      content: '바위 슬라임 처치시 평범한 보물상자 획득',
      img: 'https://upload-static.hoyoverse.com/wiki-ys-map/example.png',
      last_update_time: '2026-12-09 12:00:00',
    });
    const missing = await api.detail(404);
    expect(missing).toMatchObject({ ok: false, point_id: 404, img: null });
    expect(String(missing.error)).toContain('HoYoLAB');
  });

  it('이미 주입된 어댑터가 있으면 중복 설치하지 않는다', () => {
    const ctx = pageContext({});
    const first = install(ctx);
    vm.runInNewContext(ADAPTER_CODE, ctx.context, { filename: 'manager-adapter.js' });
    expect(ctx.windowObject.__genshinOverlayHoyolabManager).toBe(first);
  });

  it('같은 페이지에 지도 브리지가 있으면 어댑터는 중복 훅 없이 핀 갱신 중 브리지 이벤트를 억제한다', async () => {
    const state = { markPointList: [] as Array<{ point_id: number; label_id?: number; id?: number }> };
    const suppressSeen: unknown[] = [];
    const component = {
      currentMapId: 2,
      $route: { params: { mapId: '2' } },
      $store: {
        state,
        commit: vi.fn((type: string, payload: typeof state.markPointList) => {
          if (type !== 'updateMarkPointList') return;
          suppressSeen.push((ctx.windowObject as Record<string, unknown>).__genshinOverlaySuppressPinWatch);
          state.markPointList = payload;
        }),
      },
      markerList: [],
      ciLayer: { throttleReset: vi.fn() },
      refreshMarkStatus: vi.fn(),
      $gemit: vi.fn(),
    };
    const ctx = pageContext({ vueRoot: { __vue__: { $children: [component] } } });
    (ctx.windowObject as Record<string, unknown>).__genshinOverlayHoyolab = { version: 21 };
    const api = install(ctx);
    const result = await api.applyMarkedChanges({ mapId: 2, changes: [{ point_id: 101, marked: true, id: 1101, label_id: 1 }] });
    expect(result).toMatchObject({ ok: true, applied: 1 });
    expect(suppressSeen).toEqual([true]);
    expect((ctx.windowObject as Record<string, unknown>).__genshinOverlaySuppressPinWatch).not.toBe(true);
    expect(ctx.documentListeners).toHaveLength(0);
  });
});

describe('HoYoLAB 관리 창 직접 호출 트랜스포트', () => {
  it('준비되지 않았으면 executeJavaScript를 호출하지 않고 안내 오류를 돌려준다', async () => {
    const execute = vi.fn();
    const transport = createHoyolabManagerTransport({ isReady: () => false, execute });
    const account = await transport.account();
    expect(account).toMatchObject({ ok: false, error: HOYOLAB_MANAGER_NOT_READY_MESSAGE });
    expect(execute).not.toHaveBeenCalled();
    const query = await transport.query({ mapId: 2, bbox: null, labelIds: null, includeMarkers: false });
    expect(query).toMatchObject({ ok: false, markers: [], collected: [], complete: false, account: null });
  });

  it('페이지 응답을 검증·정규화해 HoYoSync 응답으로 돌려준다', async () => {
    const execute = vi.fn(async (script: string) => {
      if (script.includes('.account(')) {
        return { ok: true, account: '123', account_name: '여행자', page_map_id: 2 };
      }
      if (script.includes('.query(')) {
        return {
          ok: true,
          markers: [{ point_id: 1, label_id: 2, x: 3, y: 4, floor_id: 0, area_id: 5 }],
          collected: [1], complete: true, account: '123', account_name: '여행자', page_map_id: 2,
        };
      }
      if (script.includes('.labelsWrite(')) {
        return { ok: true, considered: 2, changed: 1, page_map_id: 2 };
      }
      return null;
    });
    const transport = createHoyolabManagerTransport({ isReady: () => true, execute });
    await expect(transport.account()).resolves.toMatchObject({ ok: true, account: '123', page_map_id: 2 });
    const query = await transport.query({ mapId: 2, bbox: { x0: 0, y0: 0, x1: 1, y1: 1 }, labelIds: [2], includeMarkers: true });
    expect(query.markers?.[0]).toMatchObject({ point_id: 1, floor_id: null });
    const write = await transport.labelsWrite([{ label_id: 1, visible: false }]);
    expect(write).toMatchObject({ ok: true, considered: 2, changed: 1 });
    const queryScript = execute.mock.calls.map((call) => String(call[0])).find((script) => script.includes('.query('));
    expect(queryScript).toContain('__genshinOverlayHoyolabManager');
    expect(queryScript).toContain('"labelIds":[2]');
  });

  it('잘못된 페이지 응답 형식은 명시적 오류로 바꾼다', async () => {
    const transport = createHoyolabManagerTransport({
      isReady: () => true,
      execute: async () => ({ ok: true, account: 123 }),
    });
    const account = await transport.account();
    expect(account).toMatchObject({ ok: false, error: 'HoYoLAB 관리 창 응답 형식 오류' });
  });

  it('호출 스크립트는 정해진 메서드만 실행한다', () => {
    expect(managerCallScript('detail', 4482)).toContain('a.detail(...[4482])');
    expect(managerCallScript('write', { mapId: 2, ops: [] })).toContain('a.write(...[{"mapId":2');
  });

  it('응답 검증기는 비정상 행/필드를 거부한다', () => {
    expect(validateManagerAccountResponse({ ok: true, account: '1' })).toMatchObject({ ok: true, account: '1' });
    expect(validateManagerAccountResponse({ ok: true, account: 1 })).toBeNull();
    expect(validateManagerQueryResponse({ ok: true, markers: [{ point_id: 1 }], collected: [], complete: true })).toBeNull();
    expect(validateManagerWriteResponse({ ok: true, verified: true, results: [{ point_id: 1, action: 'mark', ok: true }] }))
      .toMatchObject({ ok: true, verified: true });
    expect(validateManagerWriteResponse({
      ok: true, verified: true,
      results: [{ point_id: 1, action: 'mark', ok: true, record_id: 11, label_id: 46 }],
    })).toMatchObject({
      ok: true,
      results: [{ point_id: 1, action: 'mark', ok: true, record_id: 11, label_id: 46 }],
    });
    expect(validateManagerWriteResponse({
      ok: true, verified: true,
      results: [{ point_id: 1, action: 'mark', ok: true, record_id: 0 }],
    })).toBeNull();
    expect(validateManagerWriteResponse({ ok: true, verified: true, results: [{ point_id: 1, action: 'bad', ok: true }] })).toBeNull();
    expect(validateManagerLabelsWriteResponse({ ok: true, considered: -1, changed: 0 })).toBeNull();
  });
});

describe('관리 창 전환 회귀 검사', () => {
  const main = readFileSync(path.join(ROOT, 'electron', 'main.ts'), 'utf8');
  const preload = readFileSync(path.join(ROOT, 'electron', 'preload.ts'), 'utf8');

  it('관리 창과 오버레이 지도 창은 하나의 HoYoLAB 페이지를 공유하되 셸 모양은 각각 일반 창/프레임 없는 패널로 연다', () => {
    expect(main).toContain("title: 'HoYoLAB 지도'");
    expect(main).toContain("title: 'HoYoLAB 관리'");
    expect(main).not.toContain('hoyolabManagerWin');
    expect(main).not.toContain('createHoyolabManagerWindow');
    expect(main).toContain('new WebContentsView');
    expect(main).toContain('new BaseWindow');
    expect(main).toContain('hoyolabManagerShell');
    expect(main).toContain('attachHoyolabViewToShell');
    expect(main).toContain('hoyolabManagerMode');
    expect(main).toContain('hoyolab_manager:open');
    expect(main).toContain('partition: HOYOLAB_MAP_PARTITION');
    expect(main).not.toContain('Native Host');
    expect(main).not.toContain('extension:install');
    expect(main).not.toContain('nmhSocket');
  });

  it('preload IPC allowlist에 관리 창 채널만 추가되고 확장 채널은 없다', () => {
    expect(preload).toContain("'hoyolab_manager:open'");
    expect(preload).not.toContain('extension:install');
    expect(preload).not.toContain('hoyolab_map:extension_account');
  });

  it('마커 표시 필터는 페이지 변경과 앱 필터 변경을 실시간으로 서로 반영한다', () => {
    const mapPreload = readFileSync(path.join(ROOT, 'electron', 'hoyolab-map-preload.ts'), 'utf8');
    expect(main).toContain('collectHoyolabLabelFilterChanges');
    expect(main).toContain('persistHoyolabPageFilterChanges');
    expect(main).toContain('syncAppLabelFiltersToHoyolab');
    expect(main).toContain('hoyolabFilterSyncState.resetValues');
    expect(mapPreload).toContain('groups');
  });

  it('관리 창 호출 준비 판정은 하위 리소스 로딩에 흔들리지 않고, 상세 말풍선은 열린 HoYoLAB 페이지 상태에 맞게 안내한다', () => {
    expect(main).not.toContain('!hoyolabManagerWin.webContents.isLoading()');
    expect(main).toContain("on('did-start-navigation'");
    expect(main).not.toContain("on('did-start-loading'");
    expect(main).toContain('hoyolabManagerNavigationSeq');
    expect(main).toContain('hoyolabManagerDetailUnavailableMessage');
    expect(main).toContain('관리 창이 이미 열려 있는데');
    expect(main).toContain('waitForHoyolabManagerReady(win, 4000)');
    expect(main).toContain('마커 상세 조회 실패');
  });

  it('Windows 전체 화면 게임 위에서 공유 HoYoLAB 뷰가 그려지도록 가림 계산을 끄고 흰 기본 배경을 없앤다', () => {
    const switchIndex = main.indexOf('windowsOverlayChromiumFlags()');
    expect(switchIndex).toBeGreaterThanOrEqual(0);
    expect(switchIndex).toBeLessThan(main.indexOf('app.whenReady()'));
    expect(main).toContain('app.commandLine.appendSwitch(flag.name, flag.value)');
    expect(main).toContain('view.setBackgroundColor(HOYOLAB_VIEW_BACKGROUND)');
    expect(main).toContain("const HOYOLAB_VIEW_BACKGROUND = '#0f1216'");
  });

  it('관리 창을 열지 않아도 숨김 로딩된 지도 창 페이지에서 마커 상세를 읽는다', () => {
    const mapBridge = readFileSync(path.join(ROOT, 'electron', 'hoyolab-map.ts'), 'utf8');
    expect(main).toContain('fetchHoyolabDetailFromMapWindow');
    expect(main).toContain('hoyolabMapDetailPreparing');
    expect(main).toContain('validateManagerDetailResponse');
    expect(mapBridge).toContain('version: 21');
    expect(mapBridge).toContain('const detail = async');
    expect(mapBridge).toContain("'/v1/map/point/info?app_sn='");
  });

  it('오버레이 지도 창 위쪽 접기 버튼이 메인 IPC와 셸 높이/저장/추적을 조율한다', () => {
    const mapBridge = readFileSync(path.join(ROOT, 'electron', 'hoyolab-map.ts'), 'utf8');
    const mapPreload = readFileSync(path.join(ROOT, 'electron', 'hoyolab-map-preload.ts'), 'utf8');
    expect(mapBridge).toContain('HOYOLAB_MAP_COLLAPSED_BUTTON_HEIGHT = 44');
    expect(mapBridge).toContain('HOYOLAB_MAP_COLLAPSED_MARGIN = 14');
    expect(mapBridge).toContain('HOYOLAB_MAP_COLLAPSED_HEIGHT = HOYOLAB_MAP_COLLAPSED_BUTTON_HEIGHT + HOYOLAB_MAP_COLLAPSED_MARGIN * 2');
    expect(mapBridge).toContain('HOYOLAB_MAP_COLLAPSED_WIDTH = 18');
    expect(mapBridge).toContain('genshin-overlay-map-collapse');
    expect(mapBridge).toContain('top:50%;left:0;transform:translateY(-50%)');
    expect(mapBridge).toContain('width:18px;height:44px;padding:0');
    expect(mapBridge).toContain('collapsed ? \'▶\' : \'◀\'');
    expect(mapBridge).toContain('top:14px!important;transform:none!important;');
    expect(mapBridge).toContain('border-left:0!important;border-right:1px solid rgba(125,238,192,.45)!important;border-radius:0 7px 7px 0!important;');
    expect(mapBridge).toContain("type: 'collapse_toggle'");
    expect(mapBridge).toContain("data.type === 'collapse_state'");
    expect(mapBridge).toContain('const collapsed = collapseState.collapsed && !collapseState.hidden');
    expect(mapBridge).toContain('collapsed ? \'▶\' : \'◀\'');
    expect(mapBridge).toContain('html.genshin-overlay-map-collapsed body>*:not(#genshin-overlay-map-collapse){visibility:hidden!important;opacity:0!important');
    expect(mapBridge).toContain('html.genshin-overlay-map-collapsed body{visibility:hidden!important;}');
    expect(mapBridge).toContain('html.genshin-overlay-map-collapsed>body>#genshin-overlay-map-collapse');
    expect(mapBridge).toContain("root.classList.add('genshin-overlay-map-collapsed')");
    expect(mapPreload).toContain("ipcRenderer.send('hoyolab_map:collapse_toggle')");
    expect(mapPreload).toContain("ipcRenderer.on('hoyolab_map:collapse_state'");
    expect(main).toContain("ipcMain.on('hoyolab_map:collapse_toggle'");
    expect(main).toContain('setHoyolabMapCollapsed');
    expect(main).toContain('hoyolabMapCollapsed');
    expect(main).toContain('hoyolabMapExpandedBounds');
    expect(main).toContain('HOYOLAB_MAP_COLLAPSED_HEIGHT');
    expect(main).toContain('HOYOLAB_MAP_COLLAPSED_WIDTH');
    expect(main).toContain('win.setMinimumSize(HOYOLAB_MAP_COLLAPSED_WIDTH, HOYOLAB_MAP_COLLAPSED_HEIGHT)');
    expect(main).toContain('win.setMinimumSize(320, 240)');
    expect(main).toContain('shell === hoyolabMapWin && hoyolabMapCollapsed && hoyolabMapExpandedBounds');
    expect(main).toContain("wc.send('hoyolab_map:collapse_state'");
    expect(main).toContain('hidden: hoyolabManagerMode');
    expect(main).toContain('transparent: true');
    expect(main).toContain('applyHoyolabCollapseVisuals');
    expect(main).toContain("view.setBackgroundColor(hidePage ? '#00000000' : HOYOLAB_VIEW_BACKGROUND)");
    expect(main).toContain("win.setBackgroundColor(hidePage ? '#00000000' : HOYOLAB_VIEW_BACKGROUND)");
    expect(main).toContain('if (hoyolabMapCollapsed) return;');
    expect(main).toContain('hoyolabMapExpandedBounds! : current');
    expect(main).toContain('height: HOYOLAB_MAP_COLLAPSED_HEIGHT');
    expect(main).toContain('width: HOYOLAB_MAP_COLLAPSED_WIDTH');
    expect(main).toContain('expanded.y + Math.round((expanded.height - HOYOLAB_MAP_COLLAPSED_HEIGHT) / 2)');
    expect(main).toContain('y: target.y - offset');
    expect(main).toContain('if (hoyolabMapCollapsed) setHoyolabMapCollapsed(false, false)');
    expect(main).toContain("version === 21");
  });

  it('같은 페이지의 지도 브리지와 관리 어댑터가 핀/필터 이벤트 훅을 중복 설치하지 않는다', () => {
    const mapBridge = readFileSync(path.join(ROOT, 'electron', 'hoyolab-map.ts'), 'utf8');
    const adapter = readFileSync(path.join(ROOT, 'hoyolab-page', 'manager-adapter.ts'), 'utf8');
    expect(mapBridge).toContain('__genshinOverlaySuppressPinWatch');
    expect(adapter).toContain('mapBridgePresent');
    expect(adapter).toContain('__genshinOverlayHoyolabManager');
  });

  it('앱 마커 핀/언핀 변경은 같은 지도 창에 실시간으로 반영된다', () => {
    const mapPreload = readFileSync(path.join(ROOT, 'electron', 'hoyolab-map-preload.ts'), 'utf8');
    expect(main).toContain('applyMarkedChanges');
    expect(main).toContain('normalizeHoyolabMarkedChanges');
    expect(main).toContain('handleHoyolabPinChanged');
    expect(mapPreload).toContain('record_id');
    expect(readFileSync(path.join(ROOT, 'hoyolab-page', 'manager-adapter.ts'), 'utf8')).toContain('applyMarkedChanges');
  });

  it('지도 페이지에서 직접 핀/언핀하면 앱 즐겨찾기가 아니라 수집 상태를 즉시 갱신한다', () => {
    const start = main.indexOf('function handleHoyolabPinChanged');
    const end = main.indexOf('function hoyolabMapSuppressesMinimapMarkers', start);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const handler = main.slice(start, end);
    expect(handler).toContain('persist.getCollected(mapId).has(pointId) === marked');
    expect(handler).toContain('persist.applyCollected(');
    expect(handler).toContain("persist.pushUndo({ kind: 'collected'");
    expect(handler).toContain('persist.supersedePendingOps');
    expect(handler).not.toContain('applyFavorites');
    expect(handler).not.toContain('getFavorites');
    expect(handler).toContain('pushMarkers()');
  });

  it('HoYoLAB 지도 창은 시작 시 숨김 상태로 미리 로딩하고 열기를 누르면 보여 준다', () => {
    expect(main).toContain('시작 시 지도 창 숨김 상태로 미리 로딩');
    expect(main).toContain('hoyolabMapExplicitlyOpen = false');
    expect(main).toContain('shouldShowHoyolabMapWindow');
    const control = readFileSync(path.join(ROOT, 'src', 'control', 'ControlApp.tsx'), 'utf8');
    expect(control).toContain('지도창 열기');
    expect(control).toContain("hoyolab_map:toggle");
  });

  it('게임 창이 최소화되면 HoYoLAB 오버레이 지도도 즉시 숨기고 복귀 시 표시 규칙을 다시 적용한다', () => {
    expect(main).toContain('let gameWindowMinimized = false');
    expect(main).toContain('nextGameWindowMinimized(msg, {');
    expect(main).toContain("if (gameWindowMinimized !== wasGameMinimized)");
    expect(main).toContain('syncHoyolabMapVisibility();');
    // 표시 규칙을 계산하는 두 경로 모두 최소화 상태를 넘긴다.
    const guardedCalls = main.match(/shouldShowHoyolabMapWindow\(\{[\s\S]*?gameMinimized: gameWindowMinimized,[\s\S]*?\}\)/g) ?? [];
    expect(guardedCalls.length).toBeGreaterThanOrEqual(2);
  });

  it('앱 시작 시 로그인되어 있지 않으면 오른쪽 아래 토스트로 안내하고 관리 창 열기 버튼을 제공한다', () => {
    const control = readFileSync(path.join(ROOT, 'src', 'control', 'ControlApp.tsx'), 'utf8');
    expect(control).toContain('data-login-toast');
    expect(control).toContain('HoYoLAB 연동하려면 로그인이 필요해요.');
    expect(control).toContain("'hoyolab_manager:open'");
    expect(control).toContain('관리 창 열기');
    expect(control).toContain('right: 20');
    expect(control).toContain('bottom: 20');
  });
});
