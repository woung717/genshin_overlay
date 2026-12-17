// HoYoLAB 관리 창 페이지 어댑터: 표시 선택/포커스/상세/브리지 공존.
import { describe, expect, it, vi } from 'vitest';
import vm from 'node:vm';
import { ADAPTER_CODE, DETAIL_IMAGE_URL, HOYOLAB_MAP_PAGE_URL, HOYOLAB_ORIGIN, install, pageContext } from './hoyolab-manager-fixture';

describe('HoYoLAB 관리 창 페이지 어댑터: 표시 선택과 상세', () => {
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
    vi.useFakeTimers();
    try {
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
    await vi.advanceTimersByTimeAsync(140);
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
    await vi.advanceTimersByTimeAsync(140);
    expect(changedPosts()).toHaveLength(2);
    expect(api.version).toBe(1);
    } finally { vi.useRealTimers(); }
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
      img: DETAIL_IMAGE_URL,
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
