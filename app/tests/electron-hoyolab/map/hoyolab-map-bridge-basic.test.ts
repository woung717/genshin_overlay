// HoYoLAB 페이지 브리지: 중심 이동/접기 버튼/마커 히트/핀 훅.
import { describe, expect, it, vi } from 'vitest';
import { HOYOLAB_MAP_COLLAPSED_HEIGHT, HOYOLAB_MAP_COLLAPSED_WIDTH } from '../../../electron/hoyolab/hoyolab-map';
import { HOYOLAB_ORIGIN } from './hoyolab-map-test-constants';
import { dispatchPointerDown, installFakePage } from './hoyolab-map-bridge-fixture';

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
    if (!button) throw new Error('collapse button missing');
    const style = button.style as Record<string, unknown>;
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
    expect(button.textContent).toBe('◀');
    expect(style.display).toBe('flex');
    const collapseStyle = fakeDocument.getElementById('genshin-overlay-map-collapse-style') as Record<string, unknown> | null;
    expect(collapseStyle).toBeTruthy();
    if (!collapseStyle) throw new Error('collapse style missing');
    const collapseCss = String(collapseStyle.textContent);
    expect(collapseCss).toContain('html.genshin-overlay-map-collapsed body{visibility:hidden!important;}');
    expect(collapseCss).toContain('body>*:not(#genshin-overlay-map-collapse){visibility:hidden!important;opacity:0!important');
    expect(collapseCss).toContain('#genshin-overlay-map-collapse{visibility:visible!important;opacity:1!important');
    expect(collapseCss).toContain('top:14px!important;transform:none!important;');
    expect(collapseCss).toContain('border-left:0!important;border-right:1px solid rgba(125,238,192,.45)!important;border-radius:0 7px 7px 0!important;');

    const click = elementListeners(button).find((row) => row.type === 'click');
    expect(click).toBeTruthy();
    if (!click) throw new Error('collapse click listener missing');
    const clickEvent = { preventDefault: vi.fn(), stopPropagation: vi.fn(), stopImmediatePropagation: vi.fn() };
    click.fn(clickEvent);
    expect(clickEvent.preventDefault).toHaveBeenCalled();
    expect(posts).toContainEqual({ __genshinOverlayHoyolab: true, type: 'collapse_toggle' });

    const message = listeners.find((row) => row.type === 'message');
    expect(message).toBeTruthy();
    if (!message) throw new Error('message listener missing');
    const dispatch = (data: Record<string, unknown>) => message.fn({
      origin: HOYOLAB_ORIGIN,
      source: fakeWindow,
      data: { __genshinOverlayHoyolab: true, ...data },
    });
    dispatch({ type: 'collapse_state', collapsed: true, hidden: false });
    expect(button.textContent).toBe('▶');
    expect(button.title).toBe('지도 창 펼치기');
    expect(style.display).toBe('flex');
    expect(fakeDocument.documentElement.classList.contains('genshin-overlay-map-collapsed')).toBe(true);
    // 관리 모드(hidden)에서는 접힘 스타일을 적용하지 않아 페이지 전체가 정상 표시된다.
    dispatch({ type: 'collapse_state', collapsed: true, hidden: true });
    expect(button.textContent).toBe('◀');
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
    if (!context) throw new Error('contextmenu listener missing');
    const event = { clientX: 400, clientY: 300, preventDefault: vi.fn(), stopPropagation: vi.fn() };
    context.fn(event);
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
    dispatchPointerDown(listeners);
    pinStore.commit('updateMarkPointList', [{ point_id: 101 }, { point_id: 102 }, { point_id: 103 }, { point_id: 104 }]);
    expect(pins()).toEqual([{ __genshinOverlayHoyolab: true, type: 'pin_changed', map_id: 2, point_id: 104, marked: true }]);
    dispatchPointerDown(listeners);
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
    dispatchPointerDown(listeners);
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
    dispatchPointerDown(listeners);
    pinStore.commit('updateMarkPointList', [{ point_id: 101 }, { point_id: 102, label_id: 46, id: 9002 }]);
    expect(pins()).toHaveLength(1);
    expect(pins()[0]).toMatchObject({ map_id: 2, point_id: 102, marked: true });
  });

  it('지도 창에서 사용자가 마커를 핀/언핀하면 마커 투명도를 먼저 반영하고 말풍선을 닫는다', () => {
    const { pinStore, listeners, closePopup, marker2, marker2State, window: fakeWindow } = installFakePage({ mapId: 2, withPinStore: true });
    expect(closePopup).not.toHaveBeenCalled();
    dispatchPointerDown(listeners);
    pinStore.commit('updateMarkPointList', [{ point_id: 101 }, { point_id: 102, label_id: 46, id: 9002 }]);
    // 팝업은 닫히기 전에 Leaflet 마커가 marked 상태(투명)로 바뀌어야 한다.
    expect(marker2.setMarkedState).toHaveBeenCalledWith('marked', 9002);
    expect(marker2State.marked).toBe(true);
    // 팝업이 열려 selected 상태면 setMarkedState만으로는 투명도가 바뀌지 않으므로 직접 반영한다.
    expect(marker2.setOpacity).toHaveBeenCalledWith(0.3);
    expect(closePopup).toHaveBeenCalledTimes(1);
    dispatchPointerDown(listeners);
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
    dispatchPointerDown(listeners);
    pinStore.commit('updateMarkPointList', [
      { point_id: 101 },
      { point_id: 102, label_id: 46, id: 9002 },
    ]);
    const added = posts.find((p) => (p as { type?: string }).type === 'pin_changed' && (p as { marked?: boolean }).marked === true);
    expect(added).toMatchObject({ point_id: 102, marked: true, label_id: 46, record_id: 9002 });
  });

  it('같은 페이지의 관리 어댑터가 핀 상태를 갱신할 때는 pin_changed를 되돌려 보내지 않는다', () => {
    const { window, posts, pinStore, listeners } = installFakePage({ mapId: 2, withPinStore: true });
    dispatchPointerDown(listeners);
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

});
