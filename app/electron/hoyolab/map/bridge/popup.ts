// HoYoLAB 페이지 브리지: Leaflet 팝업 배치 보정, autoPan 비활성화, 첫 표시 필터 패널 접기.
export const BRIDGE_POPUP_SCRIPT = String.raw`  const clampPopup = (container) => {
    try {
      if (!container || container.isConnected === false) return;
      container.style.transform = '';
      const rect = container.getBoundingClientRect();
      const width = window.innerWidth || 432;
      const height = window.innerHeight || 600;
      // 좌우의 지도 도구/필터 UI를 피하고, 세로로만 창 가장자리에 붙인다.
      const marginX = width >= 420 ? 44 : 8;
      const marginY = 8;
      let dx = 0;
      let dy = 0;
      if (rect.left < marginX) dx = marginX - rect.left;
      else if (rect.right > width - marginX) dx = width - marginX - rect.right;
      if (rect.top < marginY) dy = marginY - rect.top;
      else if (rect.bottom > height - marginY) dy = height - marginY - rect.bottom;
      if (dx || dy) container.style.transform = 'translate(' + Math.round(dx) + 'px,' + Math.round(dy) + 'px)';
    } catch (e) {}
  };
  const popupIsClosed = (popup) => typeof popup.isOpen === 'function' && !popup.isOpen();
  const refreshPopupLayout = (popup, container) => {
    try {
      if (container.isConnected === false) return;
      if (popupIsClosed(popup)) return;
      if (typeof popup.update === 'function') popup.update();
      clampPopup(container);
    } catch (e) {}
  };
  const applyPopupContainerLayout = (popup, container) => {
    container.classList.add('genshin-overlay-map-popup');
    container.style.setProperty('display', 'block', 'important');
    if (typeof popup.update === 'function') popup.update();
    clampPopup(container);
    // 상세 정보(이미지/설명)가 비동기로 채워지면 높이가 달라진다. 한 번 더
    // 맞춰 팝업이 창 밖으로 나가지 않게 한다.
    setTimeout(() => refreshPopupLayout(popup, container), 500);
  };
  const adjustPopup = (popup) => {
    if (!popup || !popup.options) return;
    try {
      installPopupStyle();
      popup.options.offset = { x: 0, y: 7 };
      popup.options.minWidth = Math.min(310, Math.max(220, window.innerWidth - 52));
      popup.options.maxWidth = Math.max(240, Math.min(330, window.innerWidth - 44));
      // 지도 중심을 팝업에 맞춰 pan하면 클릭할 때마다 화면이 밀린다.
      // autoPan을 끄고 팝업 요소만 창 안으로 이동시킨다.
      popup.options.autoPan = false;
      popup.options.className = 'genshin-overlay-map-popup';
      // popupopen 리스너가 사이트의 팝업 내용 마운트보다 먼저 실행될 수 있다.
      // 그때 한 번만 확인하고 포기하면 좁은 창에서 사이트 CSS가 Leaflet 팝업을
      // 숨긴 채로 남아 말풍선이 보이지 않는다. 내용이 준비될 때까지 짧게 재시도한다.
      const applyPopupLayout = (attempt) => {
        try {
          if (popupIsClosed(popup)) return;
          const container = popup._container;
          if (container && document.querySelector('.mhy-map-popup-mobile')) return;
          // 좁은 화면에서는 사이트가 Leaflet 팝업을 CSS로 숨기고 모바일 팝업을
          // 따로 띄운다. 모바일 팝업이 있으면 그쪽을 그대로 쓰고, 데스크톱
          // 팝업만 있으면 현재 창 크기에 맞춰 표시한다.
          if (!container || container.isConnected === false || !container.querySelector('.map-popup')) {
            if (attempt < 20) setTimeout(() => applyPopupLayout(attempt + 1), 50);
            return;
          }
          applyPopupContainerLayout(popup, container);
        } catch (e) {}
      };
      setTimeout(() => applyPopupLayout(0), 0);
    } catch (e) {}
  };
  const ensurePopupHook = (map) => {
    if (!map) return false;
    if (popupHookMap === map) return true;
    try {
      map.on('popupopen', (event) => {
        popupOpen = true;
        if (event && event.popup) adjustPopup(event.popup);
      });
      map.on('popupclose', () => { popupOpen = false; });
      popupHookMap = map;
      if (popupHookRetryTimer) {
        clearTimeout(popupHookRetryTimer);
        popupHookRetryTimer = 0;
      }
      return true;
    } catch (e) { return false; }
  };
  const findExistingPopup = (markerComponent) => {
    const list = markerComponent && Array.isArray(markerComponent.markerList) ? markerComponent.markerList : [];
    for (const item of list) {
      const marker = item && item.marker;
      if (!marker || typeof marker.getPopup !== 'function') continue;
      const candidate = marker.getPopup();
      if (candidate) return candidate;
    }
    return null;
  };
  const disableLeafletPrototypeAutoPan = () => {
    const leaflet = window.L;
    const proto = leaflet && leaflet.Popup && leaflet.Popup.prototype;
    if (!proto || typeof proto._adjustPan !== 'function') return false;
    proto._adjustPan = function() {};
    return true;
  };
  const disablePopupAutoPan = (markerComponent) => {
    if (popupAutoPanDisabled) return;
    try {
      const popup = findExistingPopup(markerComponent);
      if (!popup) {
        if (disableLeafletPrototypeAutoPan()) popupAutoPanDisabled = true;
        return;
      }
      const proto = Object.getPrototypeOf(popup);
      if (!proto || typeof proto._adjustPan !== 'function') return;
      // 사이트는 마커 클릭 직전에 autoPan을 true로 다시 켠다. 옵션을 끄는 것만으로는
      // Leaflet이 팝업을 화면에 맞추려고 지도를 pan하므로, pan 단계 자체를 막는다.
      proto._adjustPan = function() {};
      popupAutoPanDisabled = true;
    } catch (e) {}
  };
  let filterCollapseAttempts = 0;
  let filterCollapseRetryPending = false;
  const isCollapsibleFilterPanel = (candidate) => Boolean(candidate)
    && typeof candidate.togglePanel === 'function'
    && typeof candidate.folded === 'boolean';
  const findFilterPanelVmFromRefs = (s) => {
    for (const parent of s ? [s.markerComponent, s.component, s.root] : []) {
      const refs = parent && parent.$refs;
      if (!refs) continue;
      const candidate = refs.filterPanelPC || refs.filterPanel;
      if (isCollapsibleFilterPanel(candidate)) return candidate;
    }
    return null;
  };
  const findFilterPanelVmFromDom = () => {
    for (const el of document.querySelectorAll('.filter-panel')) {
      const candidate = el.__vue__;
      if (!isCollapsibleFilterPanel(candidate)) continue;
      try {
        if (window.getComputedStyle(el).position !== 'fixed') continue;
      } catch (e) {}
      return candidate;
    }
    return null;
  };
  const scheduleFilterCollapseRetry = () => {
    // 브리지가 Vue 마운트 전에 주입되면 패널을 아직 찾지 못한다. 첫 표시
    // 접기는 한 번만 적용해야 하므로, 성공할 때까지 잠깐만 다시 찾는다.
    if (filterCollapseRetryPending || filterCollapseAttempts >= 20) return;
    filterCollapseRetryPending = true;
    filterCollapseAttempts += 1;
    setTimeout(() => {
      filterCollapseRetryPending = false;
      try { collapseFilterPanelOnce({ root: findRoot() }); } catch (e) {}
    }, 500);
  };
  const collapseFilterPanelOnce = (s) => {
    if (filterCollapseDone) return;
    try {
      const vm = findFilterPanelVmFromRefs(s) || findFilterPanelVmFromDom();
      if (!vm) {
        scheduleFilterCollapseRetry();
        return;
      }
      filterCollapseDone = true;
      // 지도 창은 좁아 펼친 필터 패널이 지도 대부분을 가린다. 첫 표시에서만
      // 접어 두고, 이후 사용자가 펼치는 동작은 건드리지 않는다.
      if (!vm.folded) vm.togglePanel('menu');
    } catch (e) {}
  };
  // 브리지가 페이지 마운트 전에 주입되면 설치 시점의 state()가 지도를 찾지 못한다.
  // 미니맵 좌표가 없어 setPlayerMarker(false)만 반복되는 동안에도 팝업 훅은
  // 반드시 설치되어야 하므로(좁은 창에서 사이트 CSS가 Leaflet 팝업을 숨김)
  // 지도 컴포넌트가 준비될 때까지 짧게 재시도한다.
  const ensurePopupHookForCurrentPage = () => {
    try {
      const root = findRoot();
      if (!root) return false;
      const mapId = routeMapId(root);
      const component = findMapComponent(root, mapId === null ? 0 : mapId);
      const markerComponent = findMarkerComponent(root, mapId === null ? 0 : mapId);
      const map = (markerComponent && markerComponent.map) || (component && component.map) || null;
      if (!map) return false;
      const hooked = ensurePopupHook(map);
      disablePopupAutoPan(markerComponent);
      collapseFilterPanelOnce({ root, component, markerComponent });
      return hooked;
    } catch (e) { return false; }
  };
  const ensurePopupHookSoon = () => {
    if (ensurePopupHookForCurrentPage()) return true;
    if (popupHookRetryTimer || popupHookRetryCount >= 120) return false;
    popupHookRetryTimer = setTimeout(() => {
      popupHookRetryTimer = 0;
      popupHookRetryCount += 1;
      ensurePopupHookSoon();
    }, 500);
    return false;
  };`;
