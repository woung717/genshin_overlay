// 엔진 미니맵/장소 캐시 메시지를 앱 상태에 반영한다.
import { log } from '../../data/db';
import type { MinimapMessage, MinimapPlaceMessage } from '../../data/protocol/protocol';
import type { MinimapPlace, MinimapTrack } from '../../map/minimap/types';
import { minimapPlaceAccepted, minimapPlacePose } from '../../map/minimap/place';
import { minimapScaleToReference, minimapScaleKey } from '../../map/minimap/scale';
import { minimapCircleToDip, rebaseMinimapAnchor } from '../../map/minimap/pose';
import { minimapDataActive, minimapSettings } from './minimap-runtime-state';
import { broadcast } from '../overlay/broadcast';
import { clearBroadcastMarkers, clearMinimapRoster, pushMarkers, resetMarkerPresentationCaches } from './minimap-roster-push';
import { clearMinimapAnchor, commitMinimapAnchor } from './minimap-anchor-state';
import { notifyEngineMinimapAnchor } from './engine-anchor-sync';
import { clearMinimapCloseVerify } from './minimap-state-reset';
import { broadcastMinimapState, logMinimapDiagnostic } from './minimap-state-payload';
import { minimapCaptureWidth, minimapScaleFor } from './minimap-pose-projection';
import { hideOverlay, showOverlay } from '../overlay/overlay-visibility';
import { applyMinimapCalibration, applyMinimapCloseVerification, applyMinimapCorrection, applyMinimapResync, saveMinimapSettings, updateMinimapHeading } from './minimap-settings-apply';
import { scheduleHoyolabMapTick } from '../hoyolab/window/hoyolab-manager-window';
import { S } from '../../main-state';

function buildMinimapPlace(msg: MinimapPlaceMessage): MinimapPlace {
  return {
    cacheId: msg.cache_id,
    session: msg.session,
    mapId: msg.map_id,
    floor: msg.floor_id ?? null,
    x: msg.x,
    y: msg.y,
    scale: msg.scale,
    capturedAt: msg.captured_at,
  };
}

function minimapPlaceContext(msg: MinimapPlaceMessage) {
  return {
    mapOpen: S.mapOpen,
    closeVerifyPending: S.minimapCloseVerifyPending,
    anchorSource: S.minimapAnchorSource,
    anchor: S.minimapAnchor,
    lost: S.minimapLost,
    session: S.minimapSession,
    placeSession: msg.session,
    capturedAt: msg.captured_at,
    now: Date.now(),
  };
}

function logRejectedMinimapPlace(msg: MinimapPlaceMessage): void {
  let reason = '규칙 불충족';
  if (S.mapOpen) reason = '지도 열림';
  else if (S.minimapCloseVerifyPending) reason = '지도 닫힘 검증 중';
  else if (S.minimapAnchorSource === 'manual') reason = '수동 앵커';
  else if (msg.session !== S.minimapSession) reason = '세션 불일치';
  else if (S.minimapAnchor !== null && !S.minimapLost) reason = '유효 앵커 유지';
  else if (msg.captured_at !== undefined && Date.now() - msg.captured_at > S.PLACE_STALE_MS) reason = '오래된 후보';
  log(S.db, 'info', 'minimap', `장소 캐시 무시 reason=${reason} cache=${msg.cache_id}`);
}

function saveMinimapPlaceScale(next: ReturnType<typeof minimapPlacePose>, settings: ReturnType<typeof minimapSettings>): void {
  if (!next) return;
  const stored = minimapScaleToReference(next.scale, minimapCaptureWidth());
  if (stored === null) return;
  const key = minimapScaleKey(next.anchor.mapId, next.anchor.floor);
  const rounded = S.roundScale(stored);
  if (settings.scaleByMap[key] === rounded) return;
  saveMinimapSettings({ ...settings, scaleByMap: { ...settings.scaleByMap, [key]: rounded } });
}

function publishAppliedMinimapPlace(msg: MinimapPlaceMessage, next: NonNullable<ReturnType<typeof minimapPlacePose>>, previous: typeof S.minimapAnchor, previousScale: number): void {
  log(S.db, 'info', 'minimap', `장소 캐시 적용 cache=${msg.cache_id} map=${next.anchor.mapId} floor=${next.anchor.floor ?? '-'} anchor=${Math.round(next.anchor.x)},${Math.round(next.anchor.y)} scale=${next.scale.toFixed(3)} inliers=${msg.inliers} score=${msg.score.toFixed(3)}${previous ? ` old=${Math.round(previous.x)},${Math.round(previous.y)}` : ''}${Math.abs(next.scale - previousScale) > 1e-6 ? ' scaleChanged' : ''}`);
  notifyEngineMinimapAnchor('place', true);
  broadcastMinimapState();
  if (S.mapOpen) return;
  if (minimapDataActive()) {
    S.currentMapId = next.anchor.mapId;
    S.lastFloor = null;
    showOverlay();
    pushMarkers(false);
    return;
  }
  hideOverlay();
  broadcast('engine:location', { located: false, reason: '미니맵 위치 대기' });
}

function applyAcceptedMinimapPlace(msg: MinimapPlaceMessage, next: NonNullable<ReturnType<typeof minimapPlacePose>>, settings: ReturnType<typeof minimapSettings>): void {
  const previous = S.minimapAnchor;
  const previousScale = previous ? minimapScaleFor(previous.mapId, previous.floor) : 0;
  commitMinimapAnchor({ anchor: next.anchor, source: 'place', track: next.track, invalidateCaches: true });
  S.minimapLost = false;
  S.minimapCorrectionSession = S.minimapSession;
  S.minimapCorrectionId = -1;
  S.minimapPlaceGraceUntil = Date.now() + S.MINIMAP_PLACE_ACK_GRACE_MS;
  clearMinimapCloseVerify();
  saveMinimapPlaceScale(next, settings);
  S.minimapAutoStatus = {
    state: 'applied',
    scale: S.roundScale(next.scale),
    inliers: Number.isFinite(msg.inliers) ? msg.inliers : null,
    score: Number.isFinite(msg.score) ? msg.score : null,
    reason: '장소 캐시',
    at: Date.now(),
  };
  publishAppliedMinimapPlace(msg, next, previous, previousScale);
}

/** 장소 캐시 후보를 앱 상태에 적용한다. 거부 규칙은 minimapPlaceAccepted가 담당한다. */
export function handleMinimapPlace(msg: MinimapPlaceMessage): void {
  // 복귀 애니메이션의 임시 창 크기 프레임과 같은 이유로 위치를 적용하지 않는다.
  if (S.restoreGeometryPending) return;
  const settings = minimapSettings();
  if (!settings.enabled || !settings.auto || !settings.placeCache) {
    log(S.db, 'info', 'minimap', `장소 캐시 무시 reason=기능 꺼짐 cache=${msg.cache_id}`);
    return;
  }
  const place = buildMinimapPlace(msg);
  if (!minimapPlaceAccepted(place, minimapPlaceContext(msg))) {
    logRejectedMinimapPlace(msg);
    return;
  }
  const next = minimapPlacePose(place);
  if (!next) return;
  applyAcceptedMinimapPlace(msg, next, settings);
}

function beginMinimapMessage(msg: MinimapMessage, sessionChanged: boolean, previousTrack: MinimapTrack | null): void {
  if (!sessionChanged) return;
  S.minimapSession = msg.session as number;
  S.minimapCorrectionSession = msg.session as number;
  S.minimapCorrectionId = -1;
  if (!msg.visible || msg.lost || !S.minimapAnchor || !previousTrack) {
    if (S.minimapAnchor && previousTrack) S.minimapRebasePending = previousTrack;
    return;
  }
  const before = S.minimapAnchor;
  S.minimapAnchor = rebaseMinimapAnchor(before, previousTrack, minimapScaleFor(before.mapId, before.floor)) ?? before;
  S.minimapRebasePending = null;
  log(S.db, 'info', 'minimap', `세션 재기준화 session=${S.minimapSession} old=${Math.round(before.x)},${Math.round(before.y)} new=${Math.round(S.minimapAnchor.x)},${Math.round(S.minimapAnchor.y)} dx=${previousTrack.dx.toFixed(1)} dy=${previousTrack.dy.toFixed(1)}`);
}

function clearMinimapAnchorOnLost(): void {
  clearMinimapAnchor();
  clearMinimapCloseVerify();
  notifyEngineMinimapAnchor(null, true);
}

function applyPendingMinimapRebase(): void {
  if (!S.minimapAnchor || !S.minimapRebasePending) return;
  const pending = S.minimapRebasePending;
  const before = S.minimapAnchor;
  S.minimapAnchor = rebaseMinimapAnchor(before, pending, minimapScaleFor(before.mapId, before.floor)) ?? before;
  log(S.db, 'info', 'minimap', `세션 재기준화(보류) session=${S.minimapSession} old=${Math.round(before.x)},${Math.round(before.y)} new=${Math.round(S.minimapAnchor.x)},${Math.round(S.minimapAnchor.y)} dx=${pending.dx.toFixed(1)} dy=${pending.dy.toFixed(1)}`);
  S.minimapRebasePending = null;
}

function rebaseAfterIgnoredCorrection(correction: NonNullable<MinimapMessage['correction']>): void {
  // 엔진은 보정 패킷을 보낸 직후 dx/dy를 0으로 리셋한다. 앱이 보정을
  // 거부했더라도(자동 보정 꺼짐·검증 실패) 누적 이동량을 잃지 않도록
  // 현재 표시 위치를 유지한 채 앵커를 재기준화한다.
  if (!S.minimapAnchor || !S.minimapTrack) return;
  const before = S.minimapAnchor;
  const scale = minimapScaleFor(before.mapId, before.floor);
  S.minimapAnchor = rebaseMinimapAnchor(before, S.minimapTrack, scale) ?? before;
  log(S.db, 'info', 'minimap', `보정 무시 · 추적 기준 재기준화 id=${correction.id} old=${Math.round(before.x)},${Math.round(before.y)} new=${Math.round(S.minimapAnchor.x)},${Math.round(S.minimapAnchor.y)} dx=${S.minimapTrack.dx.toFixed(1)} dy=${S.minimapTrack.dy.toFixed(1)}`);
}

function applyVisibleMinimapTracking(msg: MinimapMessage, sessionChanged: boolean): void {
  applyPendingMinimapRebase();
  // 보정 패킷은 체커가 측정한 참조 프레임 대비 이동량으로 앵커를 원자적으로
  // 교체한다. 적용된 경우 track은 0으로 새로 시작하므로 msg.dx/dy(엔진도 0)로
  // 덮지 않는다.
  const correction = msg.calibration ? undefined : msg.correction;
  const applied = correction ? applyMinimapCorrection(correction, msg) : false;
  if (applied) return;
  if (correction && !sessionChanged) rebaseAfterIgnoredCorrection(correction);
  S.minimapTrack = { dx: msg.dx, dy: msg.dy };
}

function applyMinimapResyncIfNeeded(msg: MinimapMessage): void {
  if (!(msg.resync && msg.visible && !msg.lost && !msg.calibration && !msg.correction)) return;
  applyMinimapResync(msg.resync, msg);
}

function publishMinimapOverlayState(): void {
  // invisible(지도 열림/쿨다운) 동안에는 마지막 추적값을 유지한다. 다음 visible
  // 프레임이 같은 세션이면 dx·dy가 누적값으로 덮어쓰고, 새 세션이면 위에서 재기준화한다.
  // Publish the smaller-marker scope before its positions so the renderer does
  // not draw one frame at big-map size when the map closes.
  broadcastMinimapState();
  if (S.mapOpen) return;
  if (minimapDataActive()) {
    S.currentMapId = S.minimapAnchor?.mapId ?? S.currentMapId;
    S.lastFloor = null;
    showOverlay();
    pushMarkers(false);
    return;
  }
  hideOverlay();
  clearMinimapRoster();
  clearBroadcastMarkers();
  broadcast('engine:location', { located: false, reason: S.minimapLost ? '미니맵 추적 끊김 · 지도 재개방 필요' : '미니맵 위치 대기' });
}

function applyMinimapCloseVerifyMessage(msg: MinimapMessage, calibrated: boolean): void {
  if (!msg.close_verify || !S.minimapCloseVerifyPending) return;
  const verification = msg.close_verify;
  if (verification.ok === true && !calibrated) {
    const applied = applyMinimapCloseVerification(verification, msg);
    clearMinimapCloseVerify();
    if (!applied) log(S.db, 'warn', 'minimap', `지도 닫힘 위치 확인 무시 reason=${verification.reason ?? '검증 실패'}`);
    return;
  }
  if (verification.ok === false) {
    // 엔진이 lost를 함께 보내지만, 메시지 조합이 달라도 옛 앵커는 남기지 않는다.
    clearMinimapAnchor();
    S.minimapLost = true;
    clearMinimapCloseVerify();
    log(S.db, 'info', 'minimap', `텔레포트 감지 · 옛 미니맵 앵커 폐기 reason=${verification.reason ?? '-'}`);
    return;
  }
  // 비교 기준이 없거나 자동 보정이 이미 처리했다. 기존 앵커를 유지한다.
  clearMinimapCloseVerify();
}

function applyMinimapFrameTracking(msg: MinimapMessage, sessionChanged: boolean): void {
  // 엔진이 lost=false 프레임을 보냈다면 ack가 처리된 것이므로 유예를 끝낸다.
  if (!msg.lost) S.minimapPlaceGraceUntil = 0;
  const placeAckGrace = S.minimapAnchorSource === 'place' && S.minimapAnchor !== null
    && msg.session === S.minimapSession && Date.now() < S.minimapPlaceGraceUntil;
  if (msg.lost && placeAckGrace) {
    // 방금 장소 캐시로 복원한 앵커에 대한 엔진 ack가 아직 처리되기 전에
    // 이미 전송된 lost 메시지가 도착한 경우. 검증된 앵커를 유지한다.
    S.minimapLost = false;
    return;
  }
  if (msg.lost) {
    // 추적 실패는 세션이 끝날 때까지 복구되지 않는다. 오래된 앵커로 다시
    // 표시하지 않도록 버리고, 큰 지도를 다시 열어 재앵커하게 한다.
    clearMinimapAnchorOnLost();
    return;
  }
  if (msg.visible) applyVisibleMinimapTracking(msg, sessionChanged);
}

export function handleMinimap(msg: MinimapMessage): void {
  // 복귀 애니메이션의 작은 창 크기로 캡처된 프레임은 원·배율·dx/dy가 모두
  // 옛 좌표계와 다르다. 창 크기가 정상으로 돌아온 뒤 첫 메시지부터 적용한다.
  if (S.restoreGeometryPending) return;
  const sessionChanged = msg.session !== undefined && msg.session !== S.minimapSession;
  const previousTrackForHeading = S.minimapTrack;
  const wasMinimapVisible = S.minimapVisible;
  S.minimapVisible = msg.visible;
  S.minimapLost = msg.lost;
  S.minimapCapturedAt = msg.captured_at ?? 0;
  S.minimapCircleCapture = msg.circle;
  S.minimapCircleDip = minimapCircleToDip(msg.circle, S.gameScale);
  // 엔진이 캡처 중단·재개 등으로 추적 기준을 초기화하면 dx·dy가 0부터 다시
  // 시작한다. 이전 누적 이동량만큼 앵커를 옮겨 마커가 시작 위치로 튀지 않게 한다.
  beginMinimapMessage(msg, sessionChanged, previousTrackForHeading);
  applyMinimapFrameTracking(msg, sessionChanged);
  // 미니맵↔atlas 지도 이미지 대조 보정. 엔진이 이 패킷에서 dx·dy를 0으로
  // 재기준화했으므로 앵커와 추적값을 원자적으로 함께 교체한다.
  applyMinimapResyncIfNeeded(msg);
  // 자동 보정은 이번 메시지의 추적량까지 반영해 앵커를 다시 세운다.
  // 배율 변경 전후로 현재 보이는 플레이어 위치가 튀지 않는다.
  let calibrated = false;
  if (msg.calibration && msg.visible && !msg.lost) calibrated = applyMinimapCalibration(msg.calibration);
  if (calibrated) clearMinimapCloseVerify();
  // 지도 닫힘 지형 비교 결과. 절대 앵커 보정(calibration)이 성공했으면 그쪽이
  // 더 정확하므로 적용하지 않는다. ok=true면 열기 직전 대비 이동량을 반영하고,
  // ok=false면 엔진이 lost로 보낸 텔레포트이므로 옛 앵커를 즉시 버린다.
  applyMinimapCloseVerifyMessage(msg, calibrated);
  publishMinimapOverlayState();
  logMinimapDiagnostic('minimap');
  updateMinimapHeading(previousTrackForHeading, msg, sessionChanged, wasMinimapVisible);
  scheduleHoyolabMapTick();
}
