// HoYoLAB 페이지 브리지: 표시 선택 필터/늦은 마운트/팝업/상세.
import { describe, expect, it, vi } from 'vitest';
import { DETAIL_IMAGE_URL } from './hoyolab-map-test-constants';
import { dispatchPointerDown, filterLeaf, installFakePage } from './hoyolab-map-bridge-fixture';

describe('HoYoLAB 페이지 브리지 스크립트: 필터와 팝업', () => {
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
    expect(filterLeaf(panel, 0, 0).layerVisible).toBe(false);
    expect(filterLeaf(panel, 0, 1).layerVisible).toBe(true);
    expect(filterLeaf(panel, 0, 2).layerVisible).toBe(true);
    expect(filterLeaf(panel, 1, 0).layerVisible).toBe(true);

    const invalid = await bridge.setLabels([{ label_id: -1, visible: true }]);
    expect(invalid).toMatchObject({ ok: false, reason: 'invalid-filters' });
    expect(toggleLayer).toHaveBeenCalledTimes(3);
  });

  it('표시 선택 변경 훅: 설치 시 베이스라인을 보내고 toggle 후 변경만 다시 보낸다', async () => {
    vi.useFakeTimers();
    try {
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

      await panel.toggleLayer(filterLeaf(panel, 0, 0), false);
      await vi.advanceTimersByTimeAsync(160);
      expect(changed()).toHaveLength(2);
      expect(changed()[1]).toMatchObject({
        labels: [
          { label_id: 31, visible: false, name: '상자' },
          { label_id: 32, visible: false, name: '신상' },
          { label_id: 81, visible: true, name: '월드 퀘스트' },
        ],
      });
      expect(changed()[1]?.baseline).toBeUndefined();

      await panel.toggleLayer(filterLeaf(panel, 0, 0), false);
      await vi.advanceTimersByTimeAsync(160);
      expect(changed()).toHaveLength(2);
    } finally { vi.useRealTimers(); }
  });

  it('표시 선택 변경 훅: $watch deep은 쓰지 않고 토글 래핑으로 감지한다', async () => {
    vi.useFakeTimers();
    try {
      const { panel, posts, watchCallbacks } = installFakePage({ mapId: 2, withFilterPanel: true, withWatch: true });
      expect(watchCallbacks).toHaveLength(0);

      await panel.toggleLayer(filterLeaf(panel, 0, 1), true);
      await vi.advanceTimersByTimeAsync(160);
      const changed = posts.filter((p) => (p as { type?: string }).type === 'labels_changed') as Array<Record<string, unknown>>;
      expect(changed).toHaveLength(2);
      expect(changed[1]).toMatchObject({
        labels: [
          { label_id: 31, visible: true, name: '상자' },
          { label_id: 32, visible: true, name: '신상' },
          { label_id: 81, visible: true, name: '월드 퀘스트' },
        ],
      });
    } finally { vi.useRealTimers(); }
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
    vi.useFakeTimers();
    try {
      const { mapHandlers, fireMap, mountRoot } = installFakePage({ mapId: 2, rootInitiallyMissing: true });
      expect(mapHandlers.popupopen).toBeUndefined();
      mountRoot();
      // 지도 컴포넌트가 브리지 설치 뒤에 나타나도 재시도로 팝업 훅이 설치된다.
      await vi.advanceTimersByTimeAsync(560);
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
      await vi.advanceTimersByTimeAsync(70);
      expect(classSet.has('genshin-overlay-map-popup')).toBe(false);
      contentReady = true;
      await vi.advanceTimersByTimeAsync(90);
      expect(classSet.has('genshin-overlay-map-popup')).toBe(true);
      expect(style.display).toBe('block');
      expect(popup.options.autoPan).toBe(false);
      expect(popup.update).toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it('드래그/휠 직후에는 잠시 중심 이동을 멈춘다', () => {
    const { bridge, listeners } = installFakePage({ mapId: 2 });
    const down = listeners.find((l) => l.type === 'pointerdown');
    expect(down).toBeTruthy();
    if (!down) throw new Error('pointerdown listener missing');
    down.fn({});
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
              img: DETAIL_IMAGE_URL,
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
      img: DETAIL_IMAGE_URL,
      last_update_time: '2026-12-09 12:00:00',
    });
    await bridge.detail(4482);
    expect(fetch).toHaveBeenCalledTimes(1);
    const missing = await bridge.detail(404);
    expect(missing).toMatchObject({ ok: false, point_id: 404, img: null });
    expect(String(missing.error)).toContain('HoYoLAB');
  });
});
