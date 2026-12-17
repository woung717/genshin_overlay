// HoYoLAB 페이지 브리지: 토스트/일시정지 등 공용 UI 상태.
export const BRIDGE_UI_BASE_SCRIPT = String.raw`  let pauseUntil = 0;
  let markerContainer = null;
  let popupOpen = false;
  let popupHookMap = null;
  let popupHookRetryTimer = 0;
  let popupHookRetryCount = 0;
  let popupAutoPanDisabled = false;
  let imageViewer = null;
  let filterCollapseDone = false;
  // HoYoLAB 데스크톱 필터 패널의 고정 폭(px). 창이 이보다 좁으면 같은 비율로
  // 줄여 항목이 잘리지 않게 하고, 넓을 때는 사이트 원래 크기를 유지한다.
  const PANEL_BASE_WIDTH = 415;
  const pause = () => { pauseUntil = Date.now() + 1200; };
  const toast = (text) => {
    try {
      const id = 'genshin-overlay-hoyolab-toast';
      let el = document.getElementById(id);
      if (!el) {
        el = document.createElement('div');
        el.id = id;
        el.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:2147483647;padding:8px 14px;border-radius:8px;background:rgba(15,18,22,.92);color:#e7f2ee;font:13px system-ui;border:1px solid rgba(125,238,192,.5);pointer-events:none;transition:opacity .2s;';
        (document.body || document.documentElement).appendChild(el);
      }
      el.textContent = text;
      el.style.opacity = '1';
      if (el.__hideTimer) clearTimeout(el.__hideTimer);
      el.__hideTimer = setTimeout(() => { el.style.opacity = '0'; }, 1600);
    } catch (e) {}
  };`;
