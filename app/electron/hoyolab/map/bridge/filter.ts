// HoYoLAB 페이지 브리지: 마커 종류 표시 선택 변경 이벤트 훅.
export const BRIDGE_FILTER_SCRIPT = String.raw`  // 표시 선택 변경 이벤트 훅: 패널의 토글 메서드를 감싸 변경이 있을 때만 메인에 알린다.
  // $watch deep은 쓰지 않는다. leaf 노드의 group2(Leaflet 마커 배열)까지 traverse하면
  // Vue 스케줄러가 멈춰 팝업 렌더링이 끊길 수 있다(브라우저 팝업에서 실제로 관찰됨).
  // 훅 설치 직후 베이스라인을 한 번 보내고 이후에는 실제 변경(서명 변화)만 보낸다.
  let hookedFilterPanel = null;
  let lastEmittedFilterSignature = null;
  let lastFilterEnsureAt = 0;
  let filterEmitTimer = null;
  let filterPanelObserver = null;
  const emitFilterLabelsChanged = () => {
    let root = null;
    let snapshot = null;
    try {
      root = findRoot();
      snapshot = root ? readFilterLabels(findFilterPanelComponent(root)) : null;
    } catch (e) { return false; }
    if (!root || !snapshot) return false;
    const signature = snapshot.labels.map((row) => row.label_id + ':' + (row.visible ? 1 : 0)).join(',');
    if (signature === lastEmittedFilterSignature) return true;
    const payload = { type: 'labels_changed', labels: snapshot.labels, groups: snapshot.groups, page_map_id: routeMapId(root) };
    if (lastEmittedFilterSignature === null) payload.baseline = true;
    lastEmittedFilterSignature = signature;
    post(payload);
    return true;
  };
  const scheduleEmitFilterLabelsChanged = () => {
    if (filterEmitTimer !== null) clearTimeout(filterEmitTimer);
    filterEmitTimer = setTimeout(() => { filterEmitTimer = null; emitFilterLabelsChanged(); }, 80);
  };
  const stopFilterPanelObserver = () => {
    if (!filterPanelObserver) return;
    try { filterPanelObserver.disconnect(); } catch (e) {}
    filterPanelObserver = null;
  };
  // 패널이 아직 없을 때 DOM 등장을 지켜본다. 설치에 성공하면 관찰을 멈춘다.
  const startFilterPanelObserver = () => {
    if (filterPanelObserver || typeof MutationObserver !== 'function') return;
    try {
      filterPanelObserver = new MutationObserver(() => {
        try {
          if (!document.querySelector('.filter-panel')) return;
        } catch (e) { return; }
        if (ensureFilterPanelHook()) stopFilterPanelObserver();
      });
      filterPanelObserver.observe(document.documentElement, { childList: true, subtree: true });
    } catch (e) { filterPanelObserver = null; }
  };
  const wrapFilterToggleMethods = (panel) => {
    const wrap = (name) => {
      const original = panel[name];
      if (typeof original !== 'function') return;
      panel[name] = async function wrappedToggle() {
        const result = await original.apply(panel, arguments);
        scheduleEmitFilterLabelsChanged();
        return result;
      };
    };
    wrap('toggleLayer');
    wrap('toggleLayerById');
    wrap('toggleLayerWithoutChangingQuery');
  };
  const hookedPanelStillMounted = () => {
    if (!hookedFilterPanel) return false;
    try {
      const el = document.querySelector('.filter-panel');
      return Boolean(el && el.__vue__ === hookedFilterPanel);
    } catch (e) { return false; }
  };
  const installFilterPanelHook = (component) => {
    hookedFilterPanel = component;
    lastEmittedFilterSignature = null;
    lastFilterEnsureAt = Date.now();
    wrapFilterToggleMethods(component);
    emitFilterLabelsChanged();
    stopFilterPanelObserver();
    return true;
  };
  const ensureFilterPanelHook = () => {
    // 설치/이벤트 경로에서 호출되므로 예외를 밖으로 내보내지 않는다(브리지 설치 중단 방지).
    try {
      if (hookedPanelStillMounted()) {
        stopFilterPanelObserver();
        return true;
      }
      const root = findRoot();
      if (!root) return false;
      const component = findFilterPanelComponent(root);
      if (!component) return false;
      if (hookedFilterPanel === component) {
        stopFilterPanelObserver();
        return true;
      }
      return installFilterPanelHook(component);
    } catch (e) { return false; }
  };`;
