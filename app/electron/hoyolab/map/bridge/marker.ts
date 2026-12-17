// HoYoLAB 페이지 브리지: 플레이어 마커 표시, 마커 히트 판정, 팝업 이미지 뷰어 이벤트.
export const BRIDGE_MARKER_SCRIPT = String.raw`  const SVG_NS = 'http://www.w3.org/2000/svg';
  const createSvgElement = (tag, attributes) => {
    const node = typeof document.createElementNS === 'function'
      ? document.createElementNS(SVG_NS, tag)
      : document.createElement(tag);
    for (const name of Object.keys(attributes)) node.setAttribute(name, attributes[name]);
    return node;
  };
  const buildPlayerMarkerSvg = () => {
    const svg = createSvgElement('svg', {
      width: '38',
      height: '38',
      viewBox: '-19 -19 38 38',
      'aria-hidden': 'true',
      style: 'display:block;overflow:visible',
    });
    svg.appendChild(createSvgElement('circle', {
      cx: '0', cy: '0', r: '13', fill: 'rgba(10,18,16,.82)', stroke: '#7deec0', 'stroke-width': '2',
    }));
    svg.appendChild(createSvgElement('path', {
      'data-arrow': '', d: 'M0,-11 L6,7 L0,3 L-6,7 Z', fill: '#7deec0',
    }));
    svg.appendChild(createSvgElement('circle', {
      cx: '0', cy: '0', r: '2.2', fill: '#0b1210',
    }));
    return svg;
  };
  const hidePlayerMarker = (el) => {
    if (el) el.style.display = 'none';
  };
  const ensurePlayerMarkerElement = () => {
    const id = 'genshin-overlay-player-marker';
    let el = document.getElementById(id);
    if (el) return el;
    el = document.createElement('div');
    el.id = id;
    // 0×0 요소에 translate(-50%,-50%)를 걸면 변환량이 0이라 SVG가 중심에서
    // 오른쪽 아래로 밀린다. 컨테이너를 SVG와 같은 크기로 두어 정확히 중심에 놓는다.
    el.style.cssText = 'position:fixed;left:0;top:0;width:38px;height:38px;pointer-events:none;z-index:2147483646;transform:translate(-50%,-50%);filter:drop-shadow(0 0 6px rgba(125,238,192,.85));display:none;';
    el.appendChild(buildPlayerMarkerSvg());
    (document.body || document.documentElement).appendChild(el);
    return el;
  };
  const resolveMarkerContainer = () => {
    if (markerContainer && markerContainer.isConnected !== false) return markerContainer;
    const s = state();
    const map = s && s.map;
    markerContainer = map && typeof map.getContainer === 'function' ? map.getContainer() : null;
    return markerContainer;
  };
  const positionPlayerMarker = (el, target, heading) => {
    const box = target.getBoundingClientRect();
    const width = Number(target.clientWidth) || Number(box.width) || 0;
    const height = Number(target.clientHeight) || Number(box.height) || 0;
    if (width <= 0 || height <= 0) {
      markerContainer = null;
      hidePlayerMarker(el);
      return false;
    }
    el.style.left = (Number(box.left) + width / 2) + 'px';
    el.style.top = (Number(box.top) + height / 2) + 'px';
    el.style.display = 'block';
    const arrow = el.querySelector ? el.querySelector('[data-arrow]') : null;
    const degrees = Number.isFinite(Number(heading)) ? Number(heading) : 0;
    if (arrow && typeof arrow.setAttribute === 'function') {
      arrow.setAttribute('transform', 'rotate(' + degrees.toFixed(1) + ')');
    }
    return true;
  };
  const playerMarker = (heading, visible) => {
    try {
      let el = document.getElementById('genshin-overlay-player-marker');
      if (visible === false) {
        hidePlayerMarker(el);
        ensurePopupHookSoon();
        return { ok: true, hidden: true };
      }
      if (Date.now() < pauseUntil) {
        hidePlayerMarker(el);
        return { ok: true, paused: true };
      }
      const target = resolveMarkerContainer();
      if (!target || typeof target.getBoundingClientRect !== 'function') {
        hidePlayerMarker(el);
        return { ok: false, reason: 'no-map' };
      }
      el = el || ensurePlayerMarkerElement();
      if (!positionPlayerMarker(el, target, heading)) return { ok: false, reason: 'no-map' };
      return { ok: true };
    } catch (e) {
      return { ok: false, reason: String(e) };
    }
  };
  const markerScreenPoint = (map, item) => {
    const marker = item && item.marker;
    if (!marker || typeof marker.getLatLng !== 'function') return null;
    let ll = null;
    try { ll = marker.getLatLng(); } catch (e) {}
    if (!ll) return null;
    let p = null;
    try { p = map.latLngToContainerPoint(ll); } catch (e) {}
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
    return p;
  };
  const findNearestMarker = (map, list, px, py) => {
    let best = null;
    let bestD = 22 * 22;
    for (const item of list) {
      const p = markerScreenPoint(map, item);
      if (!p) continue;
      const dx = p.x - px;
      const dy = p.y - py;
      const d = dx * dx + dy * dy;
      if (d < bestD) { bestD = d; best = item; }
    }
    return best;
  };
  const pointInsideMapContainer = (container, px, py) => {
    const width = Number(container.clientWidth) || 0;
    const height = Number(container.clientHeight) || 0;
    if (px < 0 || py < 0) return false;
    if (width > 0 && px > width) return false;
    if (height > 0 && py > height) return false;
    return true;
  };
  const markerHit = (clientX, clientY) => {
    const s = state();
    if (!s || !s.map || !s.markerComponent) return null;
    const map = s.map;
    const container = typeof map.getContainer === 'function' ? map.getContainer() : null;
    if (!container || typeof map.latLngToContainerPoint !== 'function') return null;
    const rect = typeof container.getBoundingClientRect === 'function' ? container.getBoundingClientRect() : { left: 0, top: 0 };
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    if (!pointInsideMapContainer(container, px, py)) return null;
    const list = Array.isArray(s.markerComponent.markerList) ? s.markerComponent.markerList : [];
    const best = findNearestMarker(map, list, px, py);
    if (!best) return null;
    const pointId = Number(best.id);
    if (!Number.isSafeInteger(pointId) || pointId <= 0) return null;
    return { map_id: s.mapId, point_id: pointId };
  };
  document.addEventListener('contextmenu', (event) => {
    const hit = markerHit(event.clientX, event.clientY);
    if (!hit) return;
    event.preventDefault();
    event.stopPropagation();
    post(Object.assign({ type: 'marker_context' }, hit));
  }, true);
  document.addEventListener('click', (event) => {
    const target = event.target;
    if (!target || !target.closest) return;
    if (imageViewer && imageViewer.contains(target)) return;
    const img = target.closest('.map-popup__img');
    if (!img) return;
    const large = img.getAttribute('large');
    const src = large || img.currentSrc || img.src;
    if (!src) return;
    event.preventDefault();
    event.stopPropagation();
    if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
    showImageViewer(src);
  }, true);`;
