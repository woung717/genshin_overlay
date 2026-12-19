// 오버레이 마우스 수신 상태와 입력 정책/이벤트 방송.
import { screen } from 'electron';
import { log } from '../../data/db';
import { clickChordLabel, isMinimapClickChord, matchesClickChord } from '../../input/click-chord';
import { shouldReceiveMouse } from '../../input/input-policy';
import { planHoverMove } from '../../input/hover-move';
import { broadcast } from './broadcast';
import { minimapCursorOverMarker, isMinimapInputMode } from '../minimap/minimap-runtime-state';
import { panelPreferences } from '../panel/panel-preferences';
import { anyMarkerHitAtPoint } from '../../map/marker-geometry';
import { S } from '../../main-state';

function maybeLogHeartbeatWarning(): void {
  // 모니터가 죽었거나 Windows가 출력을 막은 경우를 로그로 남긴다(5초에 한 번).
  if (S.fixtureMode) return;
  const stale = Date.now() - S.lastModifierAt >= S.MODIFIER_HEARTBEAT_LOG_MS;
  if (!stale || Date.now() - S.lastHeartbeatWarningAt < S.MODIFIER_HEARTBEAT_WARN_MS) return;
  S.lastHeartbeatWarningAt = Date.now();
  log(S.db, 'warn', 'input', `수식 키 모니터 heartbeat 없음 (보호=${S.overlayActivationProtection.ok ? '정상' : '실패'}) — ${clickChordLabel(S.overlayChordMask)} 클릭이 통과될 수 있습니다.`);
}

function resolveInputCursor(): { x: number; y: number } | null {
  // fakeCursor(selftest)는 이미 overlay-local 좌표로 관리 — 화면 커서를 대체한다.
  const local = S.fakeCursor ?? (S.fixtureMode ? { x: -S.OFFSCREEN_CURSOR_COORD, y: -S.OFFSCREEN_CURSOR_COORD } : null);
  const cursor = local ?? screen.getCursorScreenPoint();
  const currentOverlay = S.overlay;
  if (!currentOverlay) return null;
  const bounds = currentOverlay.getBounds();
  const x = local ? cursor.x : cursor.x - bounds.x;
  const y = local ? cursor.y : cursor.y - bounds.y;
  S.lastCursorLocal = { x, y };
  return { x, y };
}

function computeOverlayReceiving(healthy: boolean, overTarget: boolean, minimap: boolean): boolean {
  // 클릭 모드: 조합키·모니터 심박과 무관하게 조작 대상 위에서만 수신한다.
  // 빈 공간 클릭은 여전히 게임으로 통과하며, 마커 위 드래그는 renderer가 무시한다.
  // 미니맵 모드는 설정 조합키 외에 Alt 단독(게임 마우스 커서)도 수신 허용한다.
  if (S.clickMode) return S.overlayVisible && overTarget;
  return shouldReceiveMouse({ state: S.modifierState, overTarget, visible: S.overlayVisible, healthy, wasReceiving: S.receiving, chordMask: S.overlayChordMask, minimap });
}

function updateReceivingState(currentOverlay: NonNullable<typeof S.overlay>, next: boolean, healthy: boolean, overTarget: boolean, cursor: { x: number; y: number }): boolean {
  const wasReceiving = S.receiving;
  if (next === S.receiving) return wasReceiving;
  S.receiving = next;
  currentOverlay.setIgnoreMouseEvents(!S.receiving, { forward: true });
  log(S.db, 'info', 'input', `오버레이 클릭 수신=${S.receiving} chord=${S.modifierState & 15} 설정=${S.overlayChordMask} clickMode=${S.clickMode} overTarget=${overTarget} healthy=${healthy} cursor=${Math.round(cursor.x)},${Math.round(cursor.y)} targets=${S.inputTargets.length}`);
  return wasReceiving;
}

function invalidateStaleGestures(healthy: boolean): void {
  // 무효화: heartbeat 공백·오버레이 비표시가 확인되는 즉시 살아 있는 제스처 전체를 무효화해
  // 기존 claim 요청을 거부한다(지도 닫힘·renderer 소실도 각각의 경로에서 무효화한다).
  // 클릭 모드 직접 수용 경로는 트래커를 쓰지 않으므로 영향을 받지 않는다.
  // sweep: pending 기한 만료 폐기와 후행 sample 해석을 주기 처리한다(DOM-first 순서 역전).
  S.gestureTracker.sweep(Date.now());
  if (!healthy && !S.clickMode) S.gestureTracker.invalidate('helper heartbeat 공백');
  else if (!S.overlayVisible) S.gestureTracker.invalidate('오버레이 비표시');
}

export function updateInput(): void {
  if (S.shuttingDown || !isOverlayWindowAlive() || S.overlayTestUntil > Date.now()) return;
  const healthy = S.overlayActivationProtection.ok && Date.now() - S.lastModifierAt < 350;
  maybeLogHeartbeatWarning();
  const cursor = resolveInputCursor();
  const currentOverlay = S.overlay;
  if (!cursor || !currentOverlay) return;
  const overTarget = computeOverTarget();
  const minimap = isMinimapInputMode();
  const next = computeOverlayReceiving(healthy, overTarget, minimap);
  const wasReceiving = updateReceivingState(currentOverlay, next, healthy, overTarget, cursor);
  invalidateStaleGestures(healthy);
  // 수신으로 전환되는 순간에는 커서가 그대로여도 합성 move를 한 번 보낸다.
  // (조합키를 다시 눌렀을 때 이동 없이도 말풍선이 즉시 뜨도록)
  sendOverlayHoverMove(next && !wasReceiving);
  broadcastInputState();
}

export function isOverlayWindowAlive(): boolean {
  return S.overlay !== undefined && !S.overlay.isDestroyed();
}

/** armed/healthy/receiving/조합키가 바뀔 때만 렌더러에 알린다(8ms tick마다 IPC 금지). */
export function broadcastInputState(force = false): void {
  const payload = inputSnapshot();
  const signature = JSON.stringify(payload);
  if (!force && signature === S.lastInputBroadcast) return;
  S.lastInputBroadcast = signature;
  broadcast('overlay:state', payload);
}

// ==================== 입력 정책 ====================

/** 입력 진단 스냅샷(설정 창/로그/overlay:state 공용). */
export interface InputSnapshot {
  armed: boolean;
  clickChord: string;
  clickChordMask: number;
  state: number;
  healthy: boolean;
  receiving: boolean;
  clickMode: boolean;
  mode: 'map' | 'minimap';
  protection: { ok: boolean; error?: string };
  elevation: { self: boolean; game: boolean | null } | null;
}

/** 입력 진단 스냅샷(설정 창/로그/overlay:state 공용). */
export function inputSnapshot(): InputSnapshot {
  const mode = isMinimapInputMode() ? 'minimap' : 'map';
  const healthy = S.overlayActivationProtection.ok && Date.now() - S.lastModifierAt < 350;
  const chordHeld = mode === 'minimap'
    ? isMinimapClickChord(S.modifierState, S.overlayChordMask)
    : matchesClickChord(S.modifierState, S.overlayChordMask);
  return {
    armed: S.overlayVisible && (S.clickMode || (healthy && chordHeld)),
    clickChord: clickChordLabel(S.overlayChordMask),
    clickChordMask: S.overlayChordMask,
    state: S.modifierState & 15,
    healthy,
    receiving: S.receiving,
    clickMode: S.clickMode,
    mode,
    protection: { ...S.overlayActivationProtection },
    elevation: S.inputElevation ? { ...S.inputElevation } : null,
  };
}

/**
 * macOS 비활성 패널은 클릭 수신 중(ignore=false) 네이티브 mousemove를 받지 못할 수 있다.
 * 폴링한 커서 위치를 합성 mousemove로 주입해 클릭 수신 여부와 무관하게 DOM 호버를 유지한다.
 * (포워딩/네이티브 이동이 정상인 환경에서도 같은 위치의 중복 move는 무해하다.)
 */
export function sendOverlayHoverMove(force = false): void {
  if (S.fixtureMode || !S.overlayVisible || !S.overlay || S.overlay.isDestroyed()) return;
  if (S.overlay.webContents.isDestroyed()) return;
  const local = S.lastCursorLocal;
  if (!local) return;
  const plan = planHoverMove(S.lastHoverMove, local.x, local.y, Date.now(), force);
  if (!plan.send) return;
  S.lastHoverMove = plan.state;
  try {
    S.overlay.webContents.sendInputEvent({ type: 'mouseMove', x: plan.state.x, y: plan.state.y });
  } catch {
    // 렌더러가 내려가는 중이면 다음 tick에서 다시 시도한다.
    S.lastHoverMove = null;
  }
}

/** 커서가 현재 지도 모드 마커의 기하 히트박스 위인지(오버레이 로컬 좌표 기준). */
export function cursorOverMapMarker(local: { x: number; y: number }): boolean {
  const markers = S.currentMarkers;
  if (!markers || markers.length === 0) return false;
  return anyMarkerHitAtPoint(markers, {
    minimap: false,
    markerSize: panelPreferences().markerSize,
    zoomScale: S.markerZoomScale,
  }, local);
}

/** 커서가 현재 등록된 조작 대상(패널/툴팁 DOM rect 또는 표시 마커) 위인지(오버레이 로컬 좌표 기준). */
export function computeOverTarget(): boolean {
  const local = S.lastCursorLocal;
  if (!local) return false;
  // 미니맵은 로스터 전체가 매 프레임 이동하므로 renderer가 publish한 rect 대신
  // 현재 로스터+shift로 직접 히트 테스트한다(IPC/React 갱신 지연 영향 없음).
  if (isMinimapInputMode()) return minimapCursorOverMarker(local);
  // 지도 모드도 마커 DOM 히트 rect 없이 현재 표시 목록+공용 기하로 직접 판정한다.
  // S.inputTargets에는 패널/툴팁 등 실제 DOM 조작 대상만 들어 있다.
  if (S.inputTargets.some((t) => local.x >= t.x && local.y >= t.y && local.x < t.x + t.width && local.y < t.y + t.height)) return true;
  return cursorOverMapMarker(local);
}
