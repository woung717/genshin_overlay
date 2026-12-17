// HoYoLAB 관리 창 페이지 어댑터: 계정/조회/쓰기/핀 변경.
import { describe, expect, it, vi } from 'vitest';
import vm from 'node:vm';
import { ADAPTER_CODE, DETAIL_IMAGE_URL, install, pageContext } from './hoyolab-manager-fixture';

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
    expect(state.markPointList.map((row) => row.point_id).sort((a, b) => a - b)).toEqual([101, 102]);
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

  it('관리 창 페이지에서 사용자가 핀/언핀하면 기록 정보와 함께 pin_changed를 보낸다', () => {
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

});
