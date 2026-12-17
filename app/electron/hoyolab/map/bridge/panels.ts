// HoYoLAB 페이지 브리지: 팝업/패널 스타일 주입과 패널 배율, 이미지 뷰어.
export const BRIDGE_PANELS_SCRIPT = String.raw`  const installPopupStyle = () => {
    try {
      if (document.getElementById('genshin-overlay-map-popup-style')) return;
      const style = document.createElement('style');
      style.id = 'genshin-overlay-map-popup-style';
      style.textContent = ''
        + '.genshin-overlay-map-popup{max-width:calc(100vw - 8px)!important;}'
        + '.genshin-overlay-map-popup .leaflet-popup-content-wrapper{max-height:calc(100vh - 20px);overflow:hidden;}'
        + '.genshin-overlay-map-popup .leaflet-popup-content{max-width:calc(100vw - 36px)!important;max-height:calc(100vh - 64px);overflow-y:auto;overflow-x:hidden;margin:8px 6px!important;}'
        + '.genshin-overlay-map-popup .map-popup{width:min(310px,calc(100vw - 52px))!important;font-size:12px!important;padding:8px 10px!important;}'
        + '.genshin-overlay-map-popup .map-popup h4{font-size:14px;line-height:18px;}'
        + '.genshin-overlay-map-popup .map-popup__desc{font-size:12px;line-height:17px;}'
        + '.genshin-overlay-map-popup .map-popup__content{height:auto!important;max-height:28vh;overflow-y:auto;}'
        + '.genshin-overlay-map-popup .map-popup__img{max-width:100%!important;max-height:140px!important;width:auto!important;height:auto!important;display:block;margin:0 auto;cursor:zoom-in;}'
        + '.genshin-overlay-map-popup .map-popup__desc{white-space:pre-wrap;}'
        + '.genshin-overlay-map-popup .leaflet-popup-close-button{display:block!important;}'
        + '#genshin-overlay-image-viewer{position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;background:rgba(6,8,10,.9);cursor:zoom-out;}'
        + '#genshin-overlay-image-viewer img{max-width:96vw;max-height:92vh;width:auto;height:auto;object-fit:contain;box-shadow:0 8px 32px rgba(0,0,0,.6);}'
        + '#genshin-overlay-image-viewer button{position:absolute;top:8px;right:10px;width:32px;height:32px;border:1px solid rgba(125,238,192,.6);border-radius:16px;background:rgba(15,18,22,.85);color:#e7f2ee;font:20px/30px system-ui;cursor:pointer;}';
      (document.head || document.documentElement).appendChild(style);
    } catch (e) {}
  };
  const installPanelScaleStyle = () => {
    try {
      if (document.getElementById('genshin-overlay-map-layout-style')) return;
      const style = document.createElement('style');
      style.id = 'genshin-overlay-map-layout-style';
      // zoom은 레이아웃과 클릭 좌표를 함께 축소하므로 패널 안의 항목/스크롤이
      // 그대로 동작한다. 높이는 역수로 늘려 축소 후에도 창 높이를 채운다.
      // 펼친 패널의 접기 탭은 사이트 기본값(오른쪽 바깥)이면 좁은 창에서
      // 화면 밖으로 나가므로, 펼친 동안만 패널 안쪽으로 옮긴다. 접힌 상태의
      // 좁은 탭은 원래 위치가 창 안에 들어오므로 건드리지 않는다.
      style.textContent = ''
        + ':root{--genshin-overlay-panel-scale:1;--genshin-overlay-panel-inverse:1;}'
        + '.filter-panel{zoom:var(--genshin-overlay-panel-scale)!important;height:calc(100vh * var(--genshin-overlay-panel-inverse))!important;}'
        + '.filter-panel:not(.filter-panel--hidden) .filter-panel__fold{right:0!important;z-index:2!important;}';
      (document.head || document.documentElement).appendChild(style);
    } catch (e) {}
  };
  let lastPanelViewportWidth = 0;
  const applyPanelScale = () => {
    try {
      const raw = Number(window.innerWidth);
      const width = Number.isFinite(raw) && raw > 0 ? raw : 432;
      if (width === lastPanelViewportWidth) return;
      lastPanelViewportWidth = width;
      const ratio = Math.max(0.6, Math.min(1, width / PANEL_BASE_WIDTH));
      const root = document.documentElement;
      if (!root || !root.style || typeof root.style.setProperty !== 'function') return;
      // rAF는 숨겨진 지도 창에서 스로틀링되어 크기 변경을 놓칠 수 있다. resize
      // 이벤트는 브라우저가 이미 합쳐서 보내므로 CSS 변수 두 개는 바로 쓴다.
      root.style.setProperty('--genshin-overlay-panel-scale', String(ratio));
      root.style.setProperty('--genshin-overlay-panel-inverse', String(1 / ratio));
    } catch (e) {}
  };
  const closeImageViewer = () => {
    if (imageViewer && imageViewer.parentNode) imageViewer.parentNode.removeChild(imageViewer);
    imageViewer = null;
  };
  const showImageViewer = (src) => {
    if (!src) return;
    closeImageViewer();
    const viewer = document.createElement('div');
    viewer.id = 'genshin-overlay-image-viewer';
    const img = document.createElement('img');
    img.alt = '';
    img.src = src;
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = '×';
    close.setAttribute('aria-label', '닫기');
    viewer.appendChild(img);
    viewer.appendChild(close);
    viewer.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.target === viewer || event.target === close) closeImageViewer();
    }, true);
    document.addEventListener('keydown', function onKey(event) {
      if (event.key === 'Escape') {
        closeImageViewer();
        document.removeEventListener('keydown', onKey, true);
      }
    }, true);
    (document.body || document.documentElement).appendChild(viewer);
    imageViewer = viewer;
  };`;
