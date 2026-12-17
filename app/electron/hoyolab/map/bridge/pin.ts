// HoYoLAB 지도 브리지: pin 섹션.
export const BRIDGE_PIN_SCRIPT = String.raw`  // 사이트 핀/언핀(수집 marked) 변경 훅: Vuex markPointList 커밋을 구독해
  // 추가/제거된 point_id만 메인에 알린다(앱 수집 기록 동기화 및 다른 페이지 반영용).
  // 설치 시점 목록은 베이스라인으로 삼아 보내지 않는다. 앱이 적용한 변경은 suppress로 제외한다.
  let pinWatchStore = null;
  let pinSnapshot = null;
  let suppressPinWatch = false;
  let lastUserInputAt = 0;
  const snapshotPinRecords = (list) => {
    const map = new Map();
    if (Array.isArray(list)) {
      for (const row of list) {
        if (!row || typeof row !== 'object') continue;
        const id = Number(row.point_id);
        if (!Number.isSafeInteger(id) || id <= 0) continue;
        const labelId = Number(row.label_id);
        const recordId = Number(row.id);
        map.set(id, {
          point_id: id,
          ...(Number.isSafeInteger(labelId) && labelId > 0 ? { label_id: labelId } : {}),
          ...(Number.isSafeInteger(recordId) && recordId > 0 ? { id: recordId } : {}),
        });
      }
    }
    return map;
  };
  const applyMarkerRowState = (marker, item, next, markedOpacity) => {
    const pointId = Number(item && item.id);
    const row = next.get(pointId);
    if (row) {
      const recordId = Number(row.id) || 1;
      if (!marker.marked) marker.setMarkedState('marked', recordId);
      // 팝업이 열린 마커는 selected 상태라 setMarkedState가 투명도를 미루므로
      // 팝업을 닫기 전에 직접 반영해 사용자가 즉시 변화를 볼 수 있게 한다.
      if (Number.isFinite(markedOpacity) && typeof marker.setOpacity === 'function') marker.setOpacity(markedOpacity);
    } else if (marker.marked) {
      marker.setMarkedState('default');
      if (typeof marker.setOpacity === 'function') marker.setOpacity(1);
    }
  };
  const markerOpacityValue = (root) => {
    const getters = root && root.$store && root.$store.getters;
    return Number(getters && getters.markedMarkerOpacity);
  };
  const addThrottleLayer = (layers, ciLayer) => {
    if (ciLayer && typeof ciLayer.throttleReset === 'function') layers.add(ciLayer);
  };
  const collectMarkerLayer = (component, marker, layers) => {
    const map = marker._map || (component && component.map);
    if (map) addThrottleLayer(layers, map.ciLayer);
  };
  // 팝업을 닫기 전에 Leaflet 마커의 marked 상태를 직접 반영한다. 사이트의 팝업
  // 컴포넌트는 marked 변경을 watch해서 아이콘 투명도를 바꾸는데, 커밋 직후 팝업을
  // 닫아 버리면 컴포넌트가 파괴되어 watch가 실행되지 않고 마커가 불투명하게 남는다.
  const applyPinMarkerState = (root, next) => {
    try {
      const mapId = routeMapId(root);
      const component = findMarkerComponent(root, mapId === null ? 0 : mapId);
      if (!component || !Array.isArray(component.markerList)) return;
      const markedOpacity = markerOpacityValue(root);
      const layers = new Set();
      for (const item of component.markerList) {
        const marker = item && item.marker;
        if (!marker || typeof marker.setMarkedState !== 'function') continue;
        applyMarkerRowState(marker, item, next, markedOpacity);
        collectMarkerLayer(component, marker, layers);
      }
      addThrottleLayer(layers, component.ciLayer);
      for (const layer of layers) layer.throttleReset();
    } catch (e) {}
  };
  const closeFallbackPopups = (list) => {
    for (const item of list) {
      const marker = item && item.marker;
      if (!marker || typeof marker.closePopup !== 'function') continue;
      try {
        if (typeof marker.isPopupOpen === 'function' && !marker.isPopupOpen()) continue;
        marker.closePopup();
      } catch (e) {}
    }
  };
  const componentMarkerList = (component) => component && Array.isArray(component.markerList) ? component.markerList : [];
  const closeMarkerPopup = (root) => {
    // 핀/언핀 버튼은 마커 말풍선 안에 있다. 사이트가 상태를 갱신하면 말풍선이
    // 지도를 가리키지 않도록 Leaflet 팝업을 닫는다(모바일 팝업도 popupclose에서 정리됨).
    try {
      const mapId = routeMapId(root);
      const component = findMapComponent(root, mapId === null ? 0 : mapId);
      const markerComponent = findMarkerComponent(root, mapId === null ? 0 : mapId);
      const map = (markerComponent && markerComponent.map) || (component && component.map) || null;
      if (map && typeof map.closePopup === 'function') {
        map.closePopup();
        return;
      }
      const list = (markerComponent && Array.isArray(markerComponent.markerList))
        ? markerComponent.markerList
        : componentMarkerList(component);
      closeFallbackPopups(list);
    } catch (e) {}
  };
  const emitPinDiff = (root, next) => {
    if (!pinSnapshot) { pinSnapshot = next; return; }
    const mapId = routeMapId(root);
    if (!Number.isSafeInteger(mapId) || mapId <= 0) { pinSnapshot = next; return; }
    // 초기 지도 로딩/재조회로 전체 목록이 들어오는 커밋은 사용자 핀 변경이 아니다.
    const recentInput = lastUserInputAt > 0 && Date.now() - lastUserInputAt < 15000;
    if (!recentInput) { pinSnapshot = next; return; }
    let changed = false;
    for (const [id, row] of next) {
      if (!pinSnapshot.has(id)) {
        changed = true;
        post({
          type: 'pin_changed', map_id: mapId, point_id: id, marked: true,
          ...(row.label_id ? { label_id: row.label_id } : {}),
          ...(row.id ? { record_id: row.id } : {}),
        });
      }
    }
    for (const id of pinSnapshot.keys()) {
      if (!next.has(id)) {
        changed = true;
        post({ type: 'pin_changed', map_id: mapId, point_id: id, marked: false });
      }
    }
    pinSnapshot = next;
    if (changed) {
      applyPinMarkerState(root, next);
      closeMarkerPopup(root);
    }
  };
  const ensurePinWatch = () => {
    // 필터 훅과 같은 이유로 예외를 밖으로 내보내지 않는다.
    try {
      const root = findRoot();
      if (!root) return false;
      const store = root.$store;
      if (!store || typeof store.subscribe !== 'function') return false;
      if (pinWatchStore === store) return true;
      pinWatchStore = store;
      pinSnapshot = Array.isArray(store.state && store.state.markPointList)
        ? snapshotPinRecords(store.state.markPointList) : null;
      store.subscribe((mutation, state) => {
        try {
          if (!mutation || mutation.type !== 'updateMarkPointList') return;
          const list = state && state.markPointList;
          const next = snapshotPinRecords(list);
          if (suppressPinWatch || window.__genshinOverlaySuppressPinWatch === true) { pinSnapshot = next; return; }
          emitPinDiff(findRoot(), next);
        } catch (e) {}
      });
      return true;
    } catch (e) { return false; }
  };
  // 페이지 번들이 비동기로 Vue를 마운트하면 설치 시점에는 #root.__vue__가 없을 수
  // 있다. 그 상태로 두면 사용자가 핀/언핀을 눌러도 구독이 없어 앱에 전달되지 않으므로,
  // 루트가 나타날 때까지 짧게 재시도한다(약 60초 후에는 상호작용 경로가 다시 시도).
  let pinWatchRetryTimer = 0;
  let pinWatchRetryCount = 0;
  const ensurePinWatchSoon = () => {
    if (ensurePinWatch()) {
      if (pinWatchRetryTimer) { clearTimeout(pinWatchRetryTimer); pinWatchRetryTimer = 0; }
      return true;
    }
    if (pinWatchRetryTimer || pinWatchRetryCount >= 80) return false;
    pinWatchRetryTimer = setTimeout(() => {
      pinWatchRetryTimer = 0;
      pinWatchRetryCount += 1;
      ensurePinWatchSoon();
    }, 750);
    return false;
  };`;
