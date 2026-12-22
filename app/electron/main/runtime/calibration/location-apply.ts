// 위치 메시지 처리와 미니맵 앵커 갱신, 지도/층 전환 초기화.
import type { LocationMessage } from '../../../data/protocol/protocol';
import { log } from '../../../data/db';
import { playerFromMinimapTrack } from '../../../map/minimap/pose';
import { affineScale } from '../../../map/projection';
import { centerAnchorAgrees } from '../../../map/minimap/place';
import { capturePointAtlas, captureCenterAtlas, minimapScaleFor } from '../../minimap/minimap-pose-projection';
import { broadcastCountsState } from '../../minimap/counts-floor-cache';
import { broadcastMinimapState, logMinimapDiagnostic } from '../../minimap/minimap-state-payload';
import { clearBroadcastMarkers, clearMinimapRoster, invalidateMarkerDataCaches, pushMarkers } from '../../minimap/minimap-roster-push';
import { clearMinimapAnchorPending, commitMinimapAnchor, dropMinimapAnchorForScopeChange } from '../../minimap/minimap-anchor-state';
import { scheduleBrowserQuery } from '../../hoyolab/window/hoyolab-browser-focus';
import { notifyEngineMinimapAnchor } from '../../minimap/engine-anchor-sync';
import { broadcast } from '../../overlay/broadcast';
import { positiveInt } from '../../../data/number-guards';
import { applyCalibrationIcons, calibrationErrorOnce, clearCalibrationCaches, ensureCalibrationStamps, isAcceptedLocationFrame, rebuildCalibrationField } from './calibration-apply';
import { S } from '../../../main-state';

function locationMid(msg: LocationMessage): number | null {
  const mid = msg.map_id ?? S.manualMapId;
  if (!isAcceptedLocationFrame(msg) || mid === null) return null;
  return mid;
}

function handleRejectedLocation(msg: LocationMessage): void {
  if (msg.provisional) {
    // 지도 이동/확대 중: 기존 마커 목록과 최근 위치는 그대로 두고 렌더러에만
    // located=false를 보내 부드럽게 투명해지게 한다. 새 위치가 확정되면
    // handleLocation이 located=true를 보내 원래 투명도로 되돌린다.
    S.mapLocated = false;
    broadcast('engine:location', { located: false, reason: msg.reason ?? '지도 이동·확대축소 중', provisional: true });
    return;
  }
  // 복귀 직후 엔진이 모션 게이트를 다시 안정화하는 동안 오는 '위치 재확인'
  // 메시지로 캐시된 마커를 지우지 않는다. 새 검출이 오면 곧 갱신된다.
  if (Date.now() < S.mapResumeGraceUntil && S.latestLocation !== null && S.mapLocated) {
    if (!S.mapResumeMaskLogged) {
      S.mapResumeMaskLogged = true;
      log(S.db, 'info', 'capture', `게임 창 복귀 · 위치 재확인 전 기존 마커 유지 (${msg.reason ?? '미확정'})`);
    }
    return;
  }
  clearLocation(msg.reason ?? '위치 또는 층 미확정');
}

function locationFloorId(msg: LocationMessage): number | null {
  // Remote/local data has occasionally used 0 for "surface"; never treat it
  // as an underground floor for marker filtering or minimap anchoring.
  return positiveInt(msg.floor_id) ? msg.floor_id : null;
}

function applyMapFloorTransition(mid: number, floorId: number | null): void {
  if (mid !== S.currentMapId || floorId !== S.lastFloor) {
    invalidateMarkerDataCaches();
    clearLocation('지도/층 변경');
  }
  // A different map or floor while the same big-map session is open
  // invalidates the old player anchor. Unlike the big-map marker scope, the
  // minimap can keep an underground floor: the game minimap shows that floor
  // and the HoYoLAB floor markers share the same atlas coordinates.
  if (S.minimapAnchor && (S.minimapAnchor.mapId !== mid || (S.minimapAnchor.floor ?? null) !== floorId)) {
    dropMinimapAnchorForScopeChange();
  }
}

function updateLocationCalibration(msg: LocationMessage, mid: number, floorId: number | null): void {
  // 표시 레이어 보정은 위치 추적을 절대 깨지 않게 격리한다. 아이콘이 없는 프레임은
  // 기존 마커 경로와 완전히 동일하게 동작한다.
  try {
    ensureCalibrationStamps();
    rebuildCalibrationField();
    // icons가 없는(구버전/미지원) 메시지는 기존 마커 경로와 완전히 동일하게 둔다.
    // 빈 배열은 "이번 프레임에 아이콘 없음"이므로 스냅/synthetic 만료를 진행한다.
    if (Array.isArray(msg.icons)) applyCalibrationIcons(msg, mid, floorId);
  } catch (error) {
    calibrationErrorOnce('location', error);
  }
}

function isStrongAnchorSource(): boolean {
  return S.minimapAnchorSource === 'player' || S.minimapAnchorSource === 'auto' || S.minimapAnchorSource === 'manual';
}

function trackedPlayerForAnchor(mid: number): { x: number; y: number } | null {
  if (!S.minimapAnchor || !S.minimapTrack || S.minimapAnchor.mapId !== mid) return null;
  return playerFromMinimapTrack(
    S.minimapAnchor,
    S.minimapTrack,
    minimapScaleFor(S.minimapAnchor.mapId, S.minimapAnchor.floor),
  );
}

function locationCenterLimit(msg: LocationMessage): number {
  const captureWidth = S.lastCaptureRaster.width > 0 ? S.lastCaptureRaster.width : S.gameContent.width * S.gameScale.x;
  return Math.max(48, captureWidth * affineScale(msg.affine) * 0.25);
}

function logHeldCenterAnchor(mid: number, floorId: number | null, target: { x: number; y: number }, tracked: { x: number; y: number }, limit: number): void {
  log(
    S.db,
    'info',
    'minimap',
    `기준 유지 source=${S.minimapAnchorSource} map=${mid} floor=${floorId ?? '-'} center=${Math.round(target.x)},${Math.round(target.y)} tracked=${Math.round(tracked.x)},${Math.round(tracked.y)} dist=${Math.round(Math.hypot(target.x - tracked.x, target.y - tracked.y))} limit=${Math.round(limit)}`,
  );
  logMinimapDiagnostic('anchor-center-held');
}

function setCenterAnchorFromLocation(
  msg: LocationMessage,
  mid: number,
  floorId: number | null,
  target: { x: number; y: number },
  playerPoint: { x: number; y: number } | null,
  trackedPlayer: { x: number; y: number } | null,
): void {
  const player = msg.player;
  commitMinimapAnchor({
    anchor: { mapId: mid, floor: floorId, x: target.x, y: target.y },
    source: playerPoint ? 'player' : 'center',
    track: { dx: 0, dy: 0 },
  });
  const playerInfo = player ? `${Math.round(player.x)},${Math.round(player.y)} score=${player.score}` : '-';
  const trackedInfo = !playerPoint && trackedPlayer
    ? ` tracked=${Math.round(trackedPlayer.x)},${Math.round(trackedPlayer.y)} dist=${Math.round(Math.hypot(target.x - trackedPlayer.x, target.y - trackedPlayer.y))}`
    : '';
  log(
    S.db,
    'info',
    'minimap',
    `기준 설정 source=${playerPoint ? 'player' : 'center'} map=${mid} floor=${floorId ?? '-'} player=${playerInfo} atlas=${Math.round(target.x)},${Math.round(target.y)}${trackedInfo}`,
  );
  logMinimapDiagnostic(playerPoint ? 'anchor-player' : 'anchor-center');
}

function updateMinimapAnchorFromLocation(msg: LocationMessage, mid: number, floorId: number | null): void {
  if (!(S.minimapAnchorPending || (S.mapOpen && S.minimapAnchorSource === 'center' && Boolean(msg.player)))) return;
  const player = msg.player;
  const playerPoint = player ? capturePointAtlas(msg.affine, player.x, player.y) : null;
  const target = playerPoint ?? captureCenterAtlas(msg.affine);
  const trackedPlayer = trackedPlayerForAnchor(mid);
  const centerLimit = locationCenterLimit(msg);
  if (!target) {
    logMinimapDiagnostic('anchor-center-failed');
  } else {
    const keepTracked = !playerPoint && isStrongAnchorSource() && Boolean(trackedPlayer) && !centerAnchorAgrees(trackedPlayer, target, centerLimit);
    if (keepTracked && trackedPlayer) {
      logHeldCenterAnchor(mid, floorId, target, trackedPlayer, centerLimit);
    } else {
      setCenterAnchorFromLocation(msg, mid, floorId, target, playerPoint, trackedPlayer);
    }
  }
  clearMinimapAnchorPending();
  notifyEngineMinimapAnchor(S.minimapAnchorSource, true);
  broadcastMinimapState();
}

function publishLocatedPose(msg: LocationMessage, begun: number): void {
  // Publish the confirmed pose before its roster, so the renderer never briefly
  // receives visible markers while location is still invalid after a map switch.
  broadcast('engine:location', { located: true, zoom: msg.zoom, marker_zoom_scale: S.markerZoomScale, floor: S.lastFloor, map_id: S.currentMapId, affine: msg.affine, scale: S.gameScale, captured_at: msg.captured_at });
  pushMarkers(false);
  S.trackingPerformance = { ...S.trackingPerformance, ...msg.timings, marker_ms: performance.now() - begun, captured_at: msg.captured_at, mode: msg.mode, flow_failure: msg.flow_failure, anchor_failure: msg.anchor_failure };
}

export function handleLocation(msg: LocationMessage): void {
  if (!S.startRequested || !S.gameWindowReady || !S.mapOpen) return;
  if (msg.inliers > 0 && S.minimumLocationCapturedAt > 0 && !(typeof msg.captured_at === 'number' && msg.captured_at >= S.minimumLocationCapturedAt)) return;
  const mid = locationMid(msg);
  if (mid === null) {
    handleRejectedLocation(msg);
    return;
  }
  const floorId = locationFloorId(msg);
  applyMapFloorTransition(mid, floorId);
  S.currentMapId = mid;
  S.lastFloor = floorId;
  S.latestLocation = { ...msg, floor_id: floorId };
  S.markerZoomScale = S.markerZoomSizer.update(mid, msg.zoom, S.gameScale);
  S.mapLocated = true;
  updateLocationCalibration(msg, mid, floorId);
  // A surface map is a valid minimap anchor. Underground floors are too when
  // the player marker (or the centered map) gives an atlas point on that floor.
  updateMinimapAnchorFromLocation(msg, mid, floorId);
  scheduleBrowserQuery();
  const begun = performance.now();
  publishLocatedPose(msg, begun);
}

export function clearLocation(reason: string): void {
  clearMinimapRoster();
  clearBroadcastMarkers();
  clearCalibrationCaches();
  S.mapLocated = false;
  S.latestLocation = null;
  S.currentMapId = null;
  S.lastFloor = null;
  S.lastBrowserFocus = null;
  broadcast('engine:location', { located: false, reason });
  broadcastCountsState();
}

