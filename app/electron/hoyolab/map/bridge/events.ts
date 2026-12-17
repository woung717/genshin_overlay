// HoYoLAB 페이지 브리지: 전역 입력/해시/리사이즈 이벤트와 초기 훅 설치.
export const BRIDGE_EVENTS_SCRIPT = String.raw`  const isCollapseButtonTarget = (target) => {
    try {
      return Boolean(target && typeof target.closest === 'function' && target.closest('#genshin-overlay-map-collapse'));
    } catch (e) { return false; }
  };
  const onPointerDown = (event) => {
    if (isCollapseButtonTarget(event && event.target)) return;
    lastUserInputAt = Date.now();
    // 핀/언핀 버튼을 누르기 직전(이벤트 캡처 단계)에 구독을 보장한다.
    ensurePinWatchSoon();
    ensurePopupHookSoon();
    pause();
    // 창이 숨겨진 동안 크기가 바뀌어 resize 이벤트를 놓쳤을 수 있다.
    // 사용자가 패널을 건드리는 시점에 한 번 더 현재 폭으로 맞춘다.
    applyPanelScale();
    if (Date.now() - lastFilterEnsureAt >= 300) {
      lastFilterEnsureAt = Date.now();
      if (!ensureFilterPanelHook()) startFilterPanelObserver();
    }
  };
  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('click', (event) => {
    if (isCollapseButtonTarget(event && event.target)) return;
    lastUserInputAt = Date.now();
    ensurePinWatchSoon();
    ensurePopupHookSoon();
    if (Date.now() - lastFilterEnsureAt >= 300) {
      lastFilterEnsureAt = Date.now();
      if (!ensureFilterPanelHook()) startFilterPanelObserver();
    }
  }, true);
  document.addEventListener('wheel', pause, { capture: true, passive: true });
  installPanelScaleStyle();
  applyPanelScale();
  try { window.addEventListener('resize', applyPanelScale, { passive: true }); } catch (e) {}
  try {
    window.addEventListener('hashchange', () => {
      hookedFilterPanel = null;
      lastEmittedFilterSignature = null;
      lastFilterEnsureAt = 0;
      if (!ensureFilterPanelHook()) startFilterPanelObserver();
    });
  } catch (e) {}
  ensurePinWatch();
  if (!ensureFilterPanelHook()) startFilterPanelObserver();
  try { document.addEventListener('visibilitychange', applyPanelScale, true); } catch (e) {}
  try {
    if (typeof ResizeObserver === 'function' && document.documentElement) {
      new ResizeObserver(applyPanelScale).observe(document.documentElement);
    }
  } catch (e) {}
  applyCollapseState({ collapsed: false, hidden: false });`;
