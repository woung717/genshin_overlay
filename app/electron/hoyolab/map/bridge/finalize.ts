// HoYoLAB 지도 브리지: finalize 섹션.
export const BRIDGE_FINALIZE_SCRIPT = String.raw`  window[KEY] = Object.assign({ version: 21 }, apiMethods);
  // 설치 직후 팝업 pan 방지/필터 접기 훅을 먼저 걸어 첫 클릭부터 적용되게 한다.
  try { state(); } catch (e) {}
  ensurePopupHookSoon();
  ensurePinWatchSoon();
  return true;`;
