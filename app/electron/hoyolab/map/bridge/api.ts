// HoYoLAB 페이지 브리지: 페이지가 노출하는 __genshinOverlayHoyolab 메서드 모음.
export const BRIDGE_API_SCRIPT = String.raw`  const applyChangesError = (reason, pageMapId) => ({ ok: false, reason, page_map_id: pageMapId });
  const locateArea = (areaId) => {
    const root = findRoot();
    if (!root) return { error: 'no-root' };
    const component = findAreaComponent(root);
    if (!component) return { error: 'no-area' };
    const list = component.areaList;
    if (!Array.isArray(list)) return { error: 'no-area-list' };
    const area = list.find((item) => item && Number(item.id) === areaId);
    if (!area) return { error: 'unknown-area' };
    return { root, component, area };
  };
  const suppressAreaFitBounds = (map) => {
    const original = map && typeof map.fitBounds === 'function' ? map.fitBounds : null;
    if (map && original) map.fitBounds = function fitBoundsSuppressed() { return map; };
    return original;
  };
  const filterLeafId = (child) => {
    if (!child || typeof child !== 'object') return 0;
    const id = Number(child.id);
    return Number.isSafeInteger(id) && id > 0 ? id : 0;
  };
  const readWantedLabels = (filters) => {
    const wanted = new Map();
    for (const row of Array.isArray(filters) ? filters : []) {
      if (!row || typeof row !== 'object') return null;
      const id = Number(row.label_id);
      if (!Number.isSafeInteger(id) || id <= 0 || typeof row.visible !== 'boolean') return null;
      wanted.set(id, row.visible);
    }
    return wanted.size ? wanted : null;
  };
  const applyLabelSelections = async (component, wanted) => {
    let considered = 0;
    let changed = 0;
    for (const group of component.filteredMarkerTypesData) {
      if (!group || typeof group !== 'object') continue;
      for (const child of Array.isArray(group.children) ? group.children : []) {
        const id = filterLeafId(child);
        if (!id || !wanted.has(id)) continue;
        const desired = wanted.get(id) === true;
        // layerVisible가 아직 없는 종류는 사이트에서 한 번도 켠 적 없는(숨김)
        // 항목이다. 켜기 요청도 toggleLayer로 전달해야 처음으로 마커가 로드된다.
        const current = child.layerVisible === true;
        considered += 1;
        if (current === desired) continue;
        try { await component.toggleLayer(child, desired); changed += 1; } catch (e) {}
      }
    }
    return { considered, changed };
  };
  const parseMarkedChange = (raw) => {
    if (!raw || typeof raw !== 'object') return null;
    const pointId = Number(raw.point_id);
    if (!Number.isSafeInteger(pointId) || pointId <= 0 || typeof raw.marked !== 'boolean') return null;
    const recordId = Number(raw.id);
    const labelId = Number(raw.label_id);
    return {
      point_id: pointId,
      marked: raw.marked,
      ...(Number.isSafeInteger(recordId) && recordId > 0 ? { id: recordId } : {}),
      ...(Number.isSafeInteger(labelId) && labelId > 0 ? { label_id: labelId } : {}),
    };
  };
  const parseMarkedChanges = (changesInput) => {
    if (!Array.isArray(changesInput) || changesInput.length > 5000) return null;
    const changes = [];
    for (const raw of changesInput) {
      const change = parseMarkedChange(raw);
      if (!change) return null;
      changes.push(change);
    }
    return changes;
  };
  const resolveMarkedLabelId = (change, existing, component) => {
    if (change.label_id !== undefined) return change.label_id;
    if (existing && existing.label_id !== undefined) return existing.label_id;
    const markerItem = component && Array.isArray(component.markerList)
      ? component.markerList.find((item) => Number(item && item.id) === change.point_id)
      : null;
    const markerLabel = Number(markerItem && markerItem.label_id);
    return Number.isSafeInteger(markerLabel) && markerLabel > 0 ? markerLabel : undefined;
  };
  const mergeMarkedChange = (byPoint, change, component) => {
    if (!change.marked) { byPoint.delete(change.point_id); return; }
    const existing = byPoint.get(change.point_id);
    const labelId = resolveMarkedLabelId(change, existing, component);
    const recordId = change.id !== undefined ? change.id : (existing && existing.id !== undefined ? existing.id : 1);
    byPoint.set(change.point_id, {
      point_id: change.point_id,
      ...(labelId !== undefined ? { label_id: labelId } : {}),
      id: recordId,
    });
  };
  const markedChangesContext = (root, mapId) => {
    const pageMapId = routeMapId(root);
    if (pageMapId !== null && pageMapId !== mapId) {
      return { error: applyChangesError('map-mismatch', pageMapId) };
    }
    const component = findMarkerComponent(root, mapId);
    const store = (component && component.$store) || root.$store;
    if (!store || typeof store.commit !== 'function' || !Array.isArray(store.state && store.state.markPointList)) {
      return { error: applyChangesError('no-store', pageMapId) };
    }
    return { pageMapId, component, store };
  };
  const commitPinState = (store, next) => {
    suppressPinWatch = true;
    try {
      store.commit('updateMarkPointList', next);
    } finally {
      suppressPinWatch = false;
      pinSnapshot = snapshotPinRecords(store.state && store.state.markPointList);
    }
  };
  const applyMarkedMarkerRows = (markerList, marked) => {
    for (const item of markerList) {
      const marker = item && item.marker;
      if (!marker || typeof marker.setMarkedState !== 'function') continue;
      const pointId = Number(item.id);
      if (marked.has(pointId)) {
        if (!marker.marked) marker.setMarkedState('marked', marked.get(pointId));
      } else if (marker.marked) {
        marker.setMarkedState('default');
      }
    }
  };
  const notifyMarkerCount = (component, root) => {
    if (component && component.ciLayer && typeof component.ciLayer.throttleReset === 'function') {
      component.ciLayer.throttleReset();
    }
    const gemit = (component && component.$gemit) || root.$gemit;
    if (typeof gemit === 'function') gemit('updateMarkerCount');
  };
  const applyMarkedStateToMarkers = (component, root, next) => {
    const marked = new Map();
    for (const row of next) {
      const pointId = Number(row.point_id);
      if (Number.isSafeInteger(pointId) && pointId > 0) marked.set(pointId, Number(row.id) || 1);
    }
    const markerList = component && Array.isArray(component.markerList) ? component.markerList : [];
    applyMarkedMarkerRows(markerList, marked);
    notifyMarkerCount(component, root);
    return markerList.length;
  };
  const canSwitchMapRoute = (root, mapId) => {
    const current = routeMapId(root);
    const router = root.$router;
    return current !== null && current !== mapId && Boolean(router && typeof router.replace === 'function');
  };
  const replaceMapRoute = (root, mapId, x, y) => {
    const router = root.$router;
    const route = router.currentRoute || {};
    try {
      router.replace({ path: '/map/' + mapId, query: Object.assign({}, route.query || {}, { center: y + ',' + x }) });
      return true;
    } catch (e) {
      return false;
    }
  };
  const apiMethods = {
    detail,
    areas() {
      ensurePinWatchSoon();
      const root = findRoot();
      if (!root) return { ok: false, reason: 'no-root' };
      const component = findAreaComponent(root);
      if (!component) return { ok: false, reason: 'no-area' };
      const list = Array.isArray(component.areaList)
        ? component.areaList
        : (root.$store && root.$store.state && Array.isArray(root.$store.state.areaList) ? root.$store.state.areaList : null);
      if (!list) return { ok: false, reason: 'no-area-list' };
      return {
        ok: true,
        current: currentArea(root, component),
        areas: list.map(areaPayload),
      };
    },
    async setArea(areaId) {
      if (!Number.isSafeInteger(areaId) || areaId < 0) return { ok: false, reason: 'invalid-area' };
      ensurePinWatchSoon();
      if (Date.now() < pauseUntil) return { ok: true, paused: true };
      if (popupOpen) return { ok: true, paused: true };
      const located = locateArea(areaId);
      if (located.error) return { ok: false, reason: located.error };
      const { root, component, area } = located;
      const mapId = routeMapId(root);
      if (mapId !== null && Number(area.map_id) !== mapId) {
        return { ok: false, reason: 'map-mismatch', current: currentArea(root, component) };
      }
      const before = currentArea(root, component);
      if (before && before.id === areaId) {
        return { ok: true, changed: false, area: areaPayload(area), current: before };
      }
      // 지역 선택은 사이트가 fitBounds까지 수행한다. 좁은 창에서는 추적 중심/배율이
      // 지역 전체로 튀므로, switchArea가 부르는 fitBounds만 잠시 무력화한다.
      const map = component.map;
      const originalFitBounds = suppressAreaFitBounds(map);
      try {
        if (typeof component.switchArea === 'function') await component.switchArea(area);
        const after = currentArea(root, component);
        return { ok: true, changed: true, area: areaPayload(area), current: after };
      } finally {
        if (map && originalFitBounds) map.fitBounds = originalFitBounds;
      }
    },
    labels() {
      ensurePinWatchSoon();
      const root = findRoot();
      if (!root) return { ok: false, reason: 'no-root', labels: [], groups: [], page_map_id: null };
      const component = findFilterPanelComponent(root);
      if (!component || !Array.isArray(component.filteredMarkerTypesData)) {
        return { ok: false, reason: 'no-filter-panel', labels: [], groups: [], page_map_id: routeMapId(root) };
      }
      ensureFilterPanelHook();
      const snapshot = readFilterLabels(component);
      if (!snapshot) return { ok: false, reason: 'no-labels', labels: [], groups: [], page_map_id: routeMapId(root) };
      return { ok: true, labels: snapshot.labels, groups: snapshot.groups, page_map_id: routeMapId(root) };
    },
    async setLabels(filters) {
      ensurePinWatchSoon();
      const wanted = readWantedLabels(filters);
      if (!wanted) return { ok: false, reason: 'invalid-filters', considered: 0, changed: 0, page_map_id: routeMapId(findRoot()) };
      const root = findRoot();
      if (!root) return { ok: false, reason: 'no-root', considered: 0, changed: 0, page_map_id: null };
      const component = findFilterPanelComponent(root);
      if (!component || !Array.isArray(component.filteredMarkerTypesData) || typeof component.toggleLayer !== 'function') {
        return { ok: false, reason: 'no-filter-panel', considered: 0, changed: 0, page_map_id: routeMapId(root) };
      }
      ensureFilterPanelHook();
      const counts = await applyLabelSelections(component, wanted);
      return { ok: true, considered: counts.considered, changed: counts.changed, page_map_id: routeMapId(root) };
    },
    applyMarkedChanges(mapId, changesInput) {
      if (!Number.isSafeInteger(mapId) || mapId <= 0) return { ok: false, reason: 'invalid-map' };
      const changes = parseMarkedChanges(changesInput);
      if (!changes) return { ok: false, reason: 'invalid-changes' };
      try {
        const root = findRoot();
        if (!root) return applyChangesError('no-root', null);
        const context = markedChangesContext(root, mapId);
        if (context.error) return context.error;
        ensurePinWatch();
        const byPoint = snapshotPinRecords(context.store.state.markPointList);
        for (const change of changes) mergeMarkedChange(byPoint, change, context.component);
        const next = Array.from(byPoint.values());
        commitPinState(context.store, next);
        const markers = applyMarkedStateToMarkers(context.component, root, next);
        return { ok: true, applied: changes.length, markers, page_map_id: context.pageMapId };
      } catch (e) {
        return applyChangesError(String(e).slice(0, 160), routeMapId(findRoot()));
      }
    },
    setCenter(mapId, x, y) {
      if (!Number.isSafeInteger(mapId) || mapId <= 0 || !Number.isFinite(x) || !Number.isFinite(y)) {
        return { ok: false, reason: 'invalid-target' };
      }
      // 추적 tick마다 호출되는 경로라 페이지가 늦게 마운트되어도 구독이 곧 설치된다.
      ensurePinWatchSoon();
      if (Date.now() < pauseUntil) return { ok: true, paused: true };
      // 팝업을 읽는 동안 20Hz 중심 이동이 팝업을 화면 밖으로 밀지 않게 한다.
      if (popupOpen) return { ok: true, paused: true };
      const root = findRoot();
      if (!root) return { ok: false, reason: 'no-root' };
      if (canSwitchMapRoute(root, mapId)) {
        if (!replaceMapRoute(root, mapId, x, y)) return { ok: false, reason: 'router-failed' };
        markerContainer = null;
        return { ok: true, via: 'router', switched: true };
      }
      const component = findMapComponent(root, mapId);
      if (!component || !component.map || typeof component.map.setView !== 'function') {
        return { ok: false, reason: 'no-map' };
      }
      const map = component.map;
      const zoom = typeof map.getZoom === 'function' ? map.getZoom() : undefined;
      map.setView([y, x], Number.isFinite(zoom) ? zoom : undefined, { animate: false });
      return { ok: true, via: 'map' };
    },
    mapInfo() {
      const s = state();
      if (!s) return null;
      return { map_id: s.mapId, has_map: !!s.map };
    },
    setPlayerMarker: playerMarker,
    markerHit,
  };`;
