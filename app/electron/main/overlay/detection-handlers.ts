// 지도 열림/게임 창 상태 감지 처리.
import type { DetectionMessage, GameWindowMessage } from '../../data/protocol/protocol';
import { Exclusion, panelExclusionFromCapture } from '../../map/marker-visibility';
import { log } from '../../data/db';
import { nextGameWindowMinimized, isTransientWindowLoss } from '../../capture/game-window';
import { windowGeometry, isPlausibleGameContent } from '../../capture/window-geometry';
import { screen } from 'electron';
import { rescaleMinimapTrack, rescaleMinimapCircle } from '../../map/minimap/scale';
import { minimapCircleToDip } from '../../map/minimap/pose';
import { clearMinimapCloseVerify, resetMinimapState } from '../minimap/minimap-state-reset';
import { syncHoyolabMapVisibility } from '../hoyolab/window/hoyolab-map-tracking';
import { scheduleHoyolabMapTick } from '../hoyolab/window/hoyolab-manager-window';
import { broadcast } from './broadcast';
import { minimapDataActive, minimapSettings, selectedGameProcessAlive } from '../minimap/minimap-runtime-state';
import { clearCalibrationTracking } from '../runtime/calibration/calibration-apply';
import { clearLocation, handleLocation } from '../runtime/calibration/location-apply';
import { clearBroadcastMarkers, clearMinimapRoster, invalidateMarkerDataCaches, pushMarkers } from '../minimap/minimap-roster-push';
import { clearMinimapAnchor, markMinimapAnchorPending } from '../minimap/minimap-anchor-state';
import { broadcastCountsState } from '../minimap/counts-floor-cache';
import { broadcastMinimapState, logMinimapDiagnostic } from '../minimap/minimap-state-payload';
import { minimapScaleFor } from '../minimap/minimap-pose-projection';
import { hideOverlay, raiseOverlay, showOverlay } from './overlay-visibility';
import { broadcastHoyolabMapState } from '../hoyolab/window/hoyolab-map-state';
import { clearOverlayInputTargets } from './overlay-input-targets';
import { S } from '../../main-state';

type GameGeometry = NonNullable<ReturnType<typeof windowGeometry>>;

function findLargestMask(masks: readonly Exclusion[]): Exclusion | null {
  let biggest: Exclusion | null = null;
  for (const mask of masks) {
    if (!biggest || mask.width * mask.height > biggest.width * biggest.height) biggest = mask;
  }
  return biggest;
}

function updateGamePanelRect(msg: DetectionMessage): boolean {
  const capture = {
    width: S.lastCaptureRaster.width || Math.round(S.gameContent.width * S.gameScale.x),
    height: S.lastCaptureRaster.height || Math.round(S.gameContent.height * S.gameScale.y),
  };
  const masks = msg.masked_regions ?? [];
  const biggest = findLargestMask(masks);
  const panel = S.mapOpen ? panelExclusionFromCapture(biggest, capture, S.gameScale) : null;
  const panelChanged = JSON.stringify(panel) !== JSON.stringify(S.gamePanelRect);
  S.gamePanelRect = panel;
  return panelChanged;
}

function resetForNewBigMapSession(): void {
  // A new big-map session is the only trusted moment to anchor the player.
  // The game opens the map centered on the player, before any pan.
  // Keep the previous anchor/track/circle until this session yields a new
  // location: if the map closes before recognition, the last known pose is
  // still valid because the player cannot walk while the map is open.
  // 미니맵 원까지 지우면, 열림 오탐이나 빠른 재닫힘에서 새 위치를 찾기
  // 전까지 미니맵 마커를 다시 표시할 수 없다.
  markMinimapAnchorPending();
  S.minimapVisible = false;
  S.minimapLost = false;
  S.minimapAutoStatus = minimapSettings().auto ? { state: 'idle' } : { state: 'off' };
  invalidateMarkerDataCaches();
  clearCalibrationTracking();
  clearMinimapRoster();
  clearOverlayInputTargets();
  clearBroadcastMarkers();
  S.mapLocated = false;
  S.latestLocation = null;
  S.lastFloor = null;
  logMinimapDiagnostic('map-open-wait');
}

function beginBigMapSession(resumed: boolean): 'resumed' | 'fresh' {
  clearMinimapCloseVerify();
  // 캡처가 잠시 멈췄다 돌아온 직후에는 엔진의 새 검출을 '새 지도 세션'으로
  // 오인하지 않는다. 보존한 위치·앵커가 있으면 마커를 그대로 두고, 다음
  // 위치 검출로 앵커만 조용히 재검증한다(대기 배너는 유예 동안 숨김).
  const resumeCached = resumed && S.latestLocation !== null && S.mapLocated && S.currentMapId !== null;
  if (resumeCached) {
    markMinimapAnchorPending();
    log(S.db, 'info', 'capture', '게임 창 복귀 · 보존한 지도 위치로 세션 유지(앵커 재검증)');
    return 'resumed';
  }
  resetForNewBigMapSession();
  return 'fresh';
}

function activateMinimapAfterMapClosed(): void {
  // Map just closed: use the preserved circle/anchor immediately; the next
  // engine minimap message rebases the anchor for the fresh session.
  clearOverlayInputTargets();
  S.currentMapId = S.minimapAnchor?.mapId ?? S.currentMapId;
  S.lastFloor = null;
  broadcastCountsState();
  // 마커 로스터보다 먼저 미니맵 스코프(작은 마커)를 알려 큰 마커가 한 프레임
  // 미니맵 좌표에 그려지지 않게 한다.
  broadcastMinimapState();
  showOverlay();
  pushMarkers(false);
}

function clearLocationOnClosedOverlay(): void {
  hideOverlay();
  if (S.mapOpen) return;
  S.mapLocated = false;
  S.latestLocation = null;
  S.lastFloor = null;
  clearMinimapRoster();
  clearOverlayInputTargets();
  clearBroadcastMarkers();
  broadcast('engine:location', { located: false, reason: S.minimapAnchor ? '미니맵 위치 대기' : '지도 닫힘 또는 앵커 없음' });
}

function updateDetectionMapState(msg: DetectionMessage): { wasOpen: boolean; resumed: boolean } | null {
  // 복귀 애니메이션의 임시 프레임으로 지도 열림/닫힘을 바꾸지 않는다.
  if (S.restoreGeometryPending) return null;
  const wasOpen = S.mapOpen;
  if (msg.resumed) armMapResumeGrace();
  const resumed = Boolean(msg.resumed) || Date.now() < S.mapResumeGraceUntil;
  // 최소화·창 소실로 캡처가 멈춘 동안 엔진이 보내는 닫힘/열림 검출은
  // 신뢰하지 않는다. 복귀 첫 검출에서 지도 상태를 다시 결정해야, 큰 지도
  // 화면이 살아 있는데 미니맵 마커로 바뀌는 현상을 막을 수 있다.
  if (!S.gameWindowReady && S.gameWindowSuspended && S.mapOpen) return null;
  S.mapOpen = S.startRequested && msg.map_open;
  syncHoyolabMapVisibility();
  scheduleHoyolabMapTick();
  if (wasOpen && !S.mapOpen) {
    S.minimapMapClosedAt = Date.now();
    // 엔진이 지도 열기 직전 지형과 첫 월드 프레임을 비교하는 동안 마커를
    // 숨긴다. 텔레포트였다면 옛 위치의 마커를 잠깐도 보여 주지 않는다.
    armMinimapCloseVerify();
  }
  return { wasOpen, resumed };
}

function applyDetectionOverlayBranch(panelChanged: boolean, resumeCached: boolean): void {
  if (S.mapOpen && S.gameWindowReady) {
    showOverlay();
    // The detail panel is opaque game UI: keep its markers out of display and
    // hit targets while the engine continues locating the map outside it.
    if ((panelChanged || resumeCached) && S.mapLocated && S.latestLocation) pushMarkers(false);
    return;
  }
  if (!S.mapOpen && minimapDataActive()) activateMinimapAfterMapClosed();
  else clearLocationOnClosedOverlay();
}

export function handleDetection(msg: DetectionMessage): void {
  const state = updateDetectionMapState(msg);
  if (!state) return;
  const panelChanged = updateGamePanelRect(msg);
  const resumeCached = S.mapOpen && !state.wasOpen && beginBigMapSession(state.resumed) === 'resumed';
  broadcast('engine:map', { open: S.mapOpen });
  applyDetectionOverlayBranch(panelChanged, resumeCached);
  broadcastMinimapState();
}

/**
 * 지도가 닫힌 순간의 앵커를 보관하고, 엔진의 지형 비교가 끝날 때까지
 * 미니맵 마커를 숨긴다. 텔레포트 직후 옛 위치의 마커가 먼저 보이지 않게 한다.
 */
export function armMinimapCloseVerify(): void {
  S.minimapCloseVerifyPending = true;
  S.minimapCloseAnchor = S.minimapAnchor ? { ...S.minimapAnchor } : null;
  S.minimapCloseTrack = S.minimapTrack ? { ...S.minimapTrack } : null;
  S.minimapCloseScale = S.minimapAnchor ? minimapScaleFor(S.minimapAnchor.mapId, S.minimapAnchor.floor) : 0;
  if (S.minimapCloseVerifyTimer) clearTimeout(S.minimapCloseVerifyTimer);
  S.minimapCloseVerifyTimer = setTimeout(handleMinimapCloseVerifyTimeout, S.MINIMAP_CLOSE_VERIFY_TIMEOUT_MS);
}

function handleMinimapCloseVerifyTimeout(): void {
  S.minimapCloseVerifyTimer = undefined;
  if (!S.minimapCloseVerifyPending) return;
  // 검증 결과 없이 옛 앵커를 표시하면 텔레포트 후 잘못된 위치가 남는다.
  // 새 앵커(자동 보정/지도 재개방)가 올 때까지 숨긴다.
  S.minimapCloseVerifyPending = false;
  clearMinimapAnchor();
  log(S.db, 'info', 'minimap', '지도 닫힘 지형 확인 시간 초과 · 앵커 폐기');
  broadcastMinimapState();
  if (S.mapOpen) return;
  S.minimapLost = false;
  hideOverlay();
  clearMinimapRoster();
  clearOverlayInputTargets();
  clearBroadcastMarkers();
  broadcast('engine:location', { located: false, reason: '지도 닫힘 위치 확인 실패 · 지도 재개방 필요' });
}

function updateGameWindowMinimized(msg: GameWindowMessage): void {
  S.captureTelemetry.window = { active: msg.active, visible: msg.visible, minimized: msg.minimized, reason: msg.reason };
  // 최소화 상태가 바뀌면 HoYoLAB 오버레이 지도도 즉시 숨기거나 다시 표시한다.
  // (아래 조기 반환 경로에서도 반영되도록 다른 상태 갱신보다 먼저 처리한다.)
  const wasGameMinimized = S.gameWindowMinimized;
  S.gameWindowMinimized = nextGameWindowMinimized(msg, {
    previous: S.gameWindowMinimized,
    processAlive: selectedGameProcessAlive(),
  });
  if (S.gameWindowMinimized !== wasGameMinimized) {
    log(S.db, 'info', 'hoyolab-map', S.gameWindowMinimized
      ? '게임 창 최소화 · HoYoLAB 지도 창 숨김'
      : '게임 창 복귀 · HoYoLAB 지도 표시 규칙 재적용');
    syncHoyolabMapVisibility();
    broadcastHoyolabMapState(true);
  }
}

function broadcastGameWindowState(msg: GameWindowMessage, geo: GameGeometry | null, ok: boolean): void {
  broadcast('game_window', {
    ok,
    rect: geo?.rect ?? null,
    reason: msg.reason,
    minimized: msg.minimized,
    visible: msg.visible,
    active: msg.active,
    title: msg.window_title,
  });
}

function handleImplausibleGeometry(msg: GameWindowMessage, geo: GameGeometry | null): boolean {
  // 최소화 복귀 애니메이션 중에는 macOS가 실제 창 크기가 아닌 111×155 같은
  // 축소된 content rect를 보고한다. 이 프레임을 적용하면 gameScale이 16배로
  // 튀고 미니맵 로스터가 비워져 마커가 깜빡인다. 창이 안정될 때까지 기다린다.
  if (!((S.gameWindowSuspended || Date.now() < S.mapResumeGraceUntil) && S.startRequested && geo && !isPlausibleGameContent(geo.rect))) {
    return false;
  }
  S.gameWindowReady = false;
  S.gameWindowVisible = false;
  S.gameWindowActive = false;
  S.restoreGeometryPending = true;
  hideOverlay();
  if (!S.restoreGeometryWaitLogged) {
    S.restoreGeometryWaitLogged = true;
    log(S.db, 'info', 'capture', `게임 창 복귀 대기 · 일시적 창 크기 ${Math.round(geo.rect.width)}×${Math.round(geo.rect.height)} 무시`);
  }
  broadcastGameWindowState(msg, geo, false);
  return true;
}

function maybeSeedPreviewThumbnail(msg: GameWindowMessage): void {
  if (!(S.previewsEnabled && S.gameWindowReady && msg.preview && msg.preview_at && typeof msg.pid === 'number' && typeof msg.window_id === 'string' && S.selectedWindow && msg.pid === S.selectedWindow.pid && msg.window_id === S.selectedWindow.window_id)) return;
  S.windowThumbnails.seed({ pid: msg.pid, window_id: msg.window_id, image: msg.preview, capturedAt: msg.preview_at, reason: null, backend: '게임 캡처 프레임' });
}

function rescaleMinimapOnRasterChange(previousRaster: { width: number; height: number }, fromWidth: number, toWidth: number): void {
  // 미니맵 앵커는 atlas 좌표라 캡처 폭이 바뀌어도 유효하다. 최소화 복귀 때
  // 캡처 래스터만 달라졌다고 앵커/추적을 버리면 마커가 사라진다.
  const scaledTrack = !S.mapOpen && S.minimapAnchor !== null && S.minimapTrack !== null
    ? rescaleMinimapTrack(S.minimapTrack, fromWidth, toWidth) : null;
  if (!scaledTrack) {
    log(S.db, 'info', 'capture', `캡처 해상도 변경 ${fromWidth}×${previousRaster.height}→${toWidth}×${S.lastCaptureRaster.height} · 미니맵 앵커 초기화`);
    resetMinimapState();
    return;
  }
  S.minimapTrack = scaledTrack;
  if (S.minimapCircleCapture) {
    const circle = rescaleMinimapCircle(S.minimapCircleCapture, fromWidth, toWidth);
    if (circle) {
      S.minimapCircleCapture = circle;
      S.minimapCircleDip = minimapCircleToDip(circle, S.gameScale);
    }
  }
  invalidateMarkerDataCaches();
  clearMinimapRoster();
  clearOverlayInputTargets();
  clearBroadcastMarkers();
  broadcastMinimapState();
  if (minimapDataActive()) { showOverlay(); pushMarkers(false); }
  log(S.db, 'info', 'capture', `캡처 해상도 변경 ${fromWidth}×${previousRaster.height}→${toWidth}×${S.lastCaptureRaster.height} · 미니맵 앵커 유지`);
}

function updateCaptureRasterIfChanged(msg: GameWindowMessage, previousRaster: { width: number; height: number }): boolean {
  const rasterChanged = previousRaster.width > 0 && msg.capture_width !== undefined && msg.capture_height !== undefined
    && (previousRaster.width !== msg.capture_width || previousRaster.height !== msg.capture_height);
  if (msg.capture_width && msg.capture_height) S.lastCaptureRaster = { width: msg.capture_width, height: msg.capture_height };
  return rasterChanged;
}

function syncOverlayToGameContent(): void {
  if (!S.overlay || S.overlay.isDestroyed()) return;
  S.overlay.setBounds(S.gameContent);
  raiseOverlay();
  S.overlay.webContents.send('game:content', S.gameContent);
  if (minimapDataActive() || (S.mapOpen && S.gameWindowReady)) showOverlay();
  // Focusing the settings window deactivates the game. Keep the minimap
  // for calibration; big-map markers still require an active game window.
  if (!S.gameWindowReady && !minimapDataActive()) hideOverlay();
}

function resumeGameWindowFromSuspension(): void {
  if (!(S.gameWindowSuspended && S.gameWindowReady)) return;
  // 최소화·비활성에서 돌아온 첫 준비 프레임: 엔진의 새 검출(4프레임)을
  // 기다리지 않고 보존한 큰 지도/미니맵 포즈로 즉시 다시 표시한다.
  S.gameWindowSuspended = false;
  if (S.mapOpen) {
    showOverlay();
    pushMarkers(false);
    log(S.db, 'info', 'capture', '게임 창 복귀 · 보존한 지도 화면 즉시 표시');
  } else if (minimapDataActive()) {
    showOverlay();
    pushMarkers(false);
    log(S.db, 'info', 'capture', '게임 창 복귀 · 보존한 미니맵 마커 즉시 표시');
  } else {
    hideOverlay();
  }
  broadcastMinimapState();
  logMinimapDiagnostic('game-window-resumed');
}

function applyVisibleGameGeometry(msg: GameWindowMessage, geo: GameGeometry): void {
  const geometryChanged = S.gameContent.width !== geo.rect.width || S.gameContent.height !== geo.rect.height
    || S.gameScale.x !== geo.scale.x || S.gameScale.y !== geo.scale.y;
  const previousRaster = S.lastCaptureRaster;
  const rasterChanged = updateCaptureRasterIfChanged(msg, previousRaster);
  S.gameContent = geo.rect;
  S.gameScale = geo.scale;
  if (rasterChanged) {
    clearLocation('캡처 해상도 변경 · 위치 재확인');
    rescaleMinimapOnRasterChange(previousRaster, previousRaster.width, S.lastCaptureRaster.width);
  }
  syncOverlayToGameContent();
  // Static poses are cached: a DIP/Retina change still needs reprojection.
  if (geometryChanged && !rasterChanged && S.mapLocated && S.latestLocation) handleLocation(S.latestLocation);
  resumeGameWindowFromSuspension();
}

function handleTemporaryGameWindowLoss(msg: GameWindowMessage, geo: GameGeometry | null): boolean {
  // 최소화·비활성·화면 숨김은 곧 복귀할 수 있는 일시정지다. 지도 열림
  // 상태와 마커/미니맵 앵커·추적값을 지우지 않고 오버레이만 숨긴다.
  // 복귀하면 위의 game-window-resumed 경로가 캐시된 포즈를 즉시 표시한다.
  const transient = S.startRequested && isTransientWindowLoss(msg, {
    suspended: S.gameWindowSuspended,
    processAlive: selectedGameProcessAlive(),
  });
  if (!transient) return false;
  if (!S.gameWindowSuspended) {
    S.gameWindowSuspended = true;
    log(S.db, 'info', 'capture', `게임 창 일시정지(${msg.reason ?? (msg.minimized ? 'minimized' : 'not_visible')}) · 지도/미니맵 상태 유지`);
    logMinimapDiagnostic('game-window-suspended');
  }
  S.gameWindowReady = false;
  S.gameWindowVisible = false;
  S.gameWindowActive = false;
  hideOverlay();
  broadcastGameWindowState(msg, geo, false);
  return true;
}

function preserveAnchorWhileGameWindowHidden(): void {
  // 설정 창이 게임을 완전히 가리면 macOS가 게임 창을 not_visible/window_lost로
  // 보고할 수 있다. 이때 앵커를 지우면 배율 보정 자체가 불가능하므로,
  // 게임 프로세스가 살아 있으면 마지막 앵커를 유지한다(설정 창 포커스는
  // 오버레이 표시 조건일 뿐, 앵커 보존 조건이 아니다).
  const preserve = S.startRequested && S.minimapAnchor !== null && selectedGameProcessAlive();
  S.mapOpen = false;
  S.gameWindowReady = false;
  S.gameWindowVisible = false;
  S.gameWindowActive = false;
  broadcast('engine:map', { open: false });
  clearLocation('게임 창 비활성');
  if (!preserve) {
    S.minimapHoldUntil = 0;
    hideOverlay();
    resetMinimapState();
    return;
  }
  S.minimapHoldUntil = Date.now() + S.MINIMAP_HOLD_MS;
  S.currentMapId = S.minimapAnchor?.mapId ?? S.currentMapId;
  S.lastFloor = null;
  broadcastCountsState();
  if (minimapDataActive()) { showOverlay(); pushMarkers(false); }
  else hideOverlay();
  logMinimapDiagnostic('game-window-hidden-hold');
}

export function handleGameWindow(msg: GameWindowMessage): void {
  updateGameWindowMinimized(msg);
  const geo = windowGeometry(msg, (rect) => process.platform === 'win32' ? screen.screenToDipRect(null, rect) : rect);
  if (handleImplausibleGeometry(msg, geo)) return;
  S.restoreGeometryWaitLogged = false;
  S.restoreGeometryPending = false;
  // msg.ok is false while another app (the settings window) is focused. That
  // pauses capture, but the game window is still on screen; the minimap overlay
  // must stay visible for one-time scale calibration.
  const visible = S.startRequested && msg.visible && !msg.minimized && geo !== null;
  const active = msg.active !== false;
  S.gameWindowVisible = visible;
  S.gameWindowActive = active;
  // msg.ok also covers capture failures/permission errors that are not
  // represented by visible/active alone.
  const wasReady = S.gameWindowReady;
  S.gameWindowReady = visible && active && msg.ok;
  // 최소화·비활성에서 다시 캡처가 준비된 순간: 잠시 보존 포즈를 우선한다.
  if (!wasReady && S.gameWindowReady) armMapResumeGrace();
  if (S.gameWindowReady) S.minimapHoldUntil = 0;
  maybeSeedPreviewThumbnail(msg);
  if (visible && geo) {
    applyVisibleGameGeometry(msg, geo);
  } else if (!handleTemporaryGameWindowLoss(msg, geo)) {
    S.gameWindowSuspended = false;
    preserveAnchorWhileGameWindowHidden();
  }
  broadcastGameWindowState(msg, geo, S.gameWindowReady);
  scheduleHoyolabMapTick();
}

/** 지도/미니맵 모드 전환 시 이전 모드의 히트 rect가 남지 않게 비운다. */

export function armMapResumeGrace(): void {
  S.mapResumeGraceUntil = Date.now() + S.MAP_RESUME_GRACE_MS;
  S.mapResumeMaskLogged = false;
  if (S.mapResumeGraceTimer) clearTimeout(S.mapResumeGraceTimer);
  S.mapResumeGraceTimer = setTimeout(() => {
    S.mapResumeGraceTimer = undefined;
    // 유예가 끝나면 재인식이 끝났는지에 따라 대기 배너 표시를 갱신한다.
    broadcastMinimapState();
  }, S.MAP_RESUME_GRACE_MS + 25);
}
