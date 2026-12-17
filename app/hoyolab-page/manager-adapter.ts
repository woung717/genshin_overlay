// HoYoLAB 관리 창의 MAIN world에 주입되는 페이지 어댑터.
// 앱이 executeJavaScript로 직접 메서드를 호출하며, 로그인 세션으로 상태 읽기/쓰기를 수행한다.
// 쿠키·토큰은 이 페이지 컨텍스트 안에만 존재하고 앱으로 내보내지 않는다.
//
// 인증 경계(research/LIVE_PIN_AND_MAPPING.md §3, §4):
//   - 공개 문서화 API가 없으므로 사용자의 로그인된 페이지 fetch(credentials: include) 경로를 사용.
//   - 쓰기는 페이지가 확인한 계정이 있을 때만 허용하고, 서버 재조회로 검증한다.
//   - 지도 좌표는 공개 point/list를 메모리 캐시한 뒤 현재 bbox로 필터링한다.
import { HOYOLAB_ORIGIN, configureRuntime, markUserInput } from './core';
import { account, focus, query, write } from './actions';
import { detail } from './data';
import {
  ensureFilterPanelHook,
  labels,
  labelsWrite,
  maybeEnsureFilterPanelHook,
  resetFilterPanelHook,
  startFilterPanelObserver,
} from './filter-sync';
import { applyMarkedChanges, ensurePinWatch } from './pin-sync';

function installManagerAdapter(): void {
  const existing = (window as unknown as Record<string, unknown>).__genshinOverlayHoyolabManager as { version?: unknown } | undefined;
  if (existing && existing.version === 1) return;
  // 같은 창에 지도 브리지(__genshinOverlayHoyolab)가 먼저 설치되어 있으면
  // 핀/필터 패널 이벤트 훅과 페이지 이벤트 전송은 브리지 하나만 담당한다.
  const mapBridgePresent = Boolean((window as unknown as Record<string, unknown>).__genshinOverlayHoyolab);
  configureRuntime({ mapBridgePresent });

  const api = { version: 1, account, query, write, focus, labels, labelsWrite, detail, applyMarkedChanges };
  (window as unknown as Record<string, unknown>).__genshinOverlayHoyolabManager = api;
  if (!mapBridgePresent) {
    ensurePinWatch();

    // 표시 선택 변경 훅 설치: 설치 시점에 바로 찾고, 이후에는 지도 전환
    // (hashchange)과 사용자 조작(pointerdown/click) 때만 다시 확인한다.
    // 아직 패널이 없으면 MutationObserver로 등장을 지켜보다 설치한다(주기 탐색 없음).
    if (!ensureFilterPanelHook()) startFilterPanelObserver();
    try {
      window.addEventListener('hashchange', () => {
        resetFilterPanelHook();
        if (!ensureFilterPanelHook()) startFilterPanelObserver();
      });
    } catch { /* 해시 리스너가 없어도 클릭으로 발견한다 */ }
    if (typeof document.addEventListener === 'function') {
      const ensureOnInteraction = (): void => {
        markUserInput();
        maybeEnsureFilterPanelHook();
      };
      document.addEventListener('pointerdown', ensureOnInteraction, true);
      document.addEventListener('click', ensureOnInteraction, true);
    }
  }
}

if (window.top === window && location.origin === HOYOLAB_ORIGIN) {
  installManagerAdapter();
}
