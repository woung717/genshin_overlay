// 오버레이 창 표시/숨김/최상단 제어.
import { sendOverlayHoverMove, updateInput } from './overlay-input';
import { minimapDataActive } from '../minimap/minimap-runtime-state';
import { S } from '../../main-state';

export function showOverlay(): void {
  // 단축키로 사용자가 숨긴 동안에는 엔진·지도 이벤트가 자동으로 다시 표시하지 않는다.
  if (S.overlayUserHidden) return;
  if (!S.startRequested) return;
  if (S.mapOpen) {
    if (!S.gameWindowReady) return;
  } else if (!minimapDataActive()) return;
  S.overlayVisible = true;
  raiseOverlay();
  if (S.overlay && !S.overlay.isDestroyed()) S.overlay.showInactive();
  updateInput();
  sendOverlayHoverMove(true);
}

// ==================== 표시 상태 ====================

/** Windows는 전체화면 전환 뒤 topmost 밴드를 잃을 수 있어 활성화 없이 다시 올린다. */
export function raiseOverlay(): void {
  if (process.platform !== 'win32' || !S.overlay || S.overlay.isDestroyed()) return;
  S.overlay.setAlwaysOnTop(true, 'screen-saver');
  S.overlay.moveTop();
}

export function hideOverlay(): void {
  if (S.overlayTestUntil>Date.now() && !S.shuttingDown) return;
  S.overlayVisible = false;
  // 숨김 전환: 대기 중인 claim 요청을 모두 거부 가능하게 한다(숨김 후 지연 이벤트 방지).
  S.gestureTracker.invalidate('오버레이 숨김');
  S.lastHoverMove = null;
  if (S.overlay && !S.overlay.isDestroyed()) S.overlay.hide();
  updateInput();
}

