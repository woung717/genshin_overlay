// HoYoLAB 지도 브리지: message 섹션.
export const BRIDGE_MESSAGE_SCRIPT = String.raw`  window.addEventListener('message', (event) => {
    if (!event || event.origin !== location.origin || event.source !== window) return;
    const data = event.data || {};
    if (data.__genshinOverlayHoyolab !== true) return;
    if (data.type === 'collapse_state') applyCollapseState(data);
    if (data.type === 'marker_state') toast(data.error === 'not_found' ? '앱 마커를 찾지 못했습니다' : (data.favorite ? '즐겨찾기 추가' : '즐겨찾기 해제'));
  });`;
