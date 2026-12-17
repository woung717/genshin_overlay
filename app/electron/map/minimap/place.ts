// 미니맵 장소 캐시/보정 결과 적용 순수 함수.
import { isFiniteNumber } from '../../data/number-guards';
import type { MinimapAnchor, MinimapCloseVerification, MinimapPlace, MinimapPlaceContext, MinimapTrack } from './types';
import { minimapCorrectionPose, snapMinimapScaleFactor } from './snap';

const MINIMAP_CLOCK_SKEW_TOLERANCE_MS = 1000;

/**
 * 지도 닫힘 확인 결과를 앵커에 적용한다. 기준점은 지도가 닫힌 순간의
 * 앵커·추적값이므로, 그 사이 앱이 세션을 재기준화했는지와 무관하다.
 */
export function minimapCloseVerificationPose(
  anchor: MinimapAnchor,
  track: MinimapTrack,
  scale: number,
  verification: MinimapCloseVerification,
  maxCenterShift?: number,
): { anchor: MinimapAnchor; track: MinimapTrack; scale: number } | null {
  if (verification.ok !== true) return null;
  const z = verification.scaleFactor;
  const shift = verification.centerShift;
  if (!isFiniteNumber(z) || z <= 0 || !shift || shift.length !== 2 || !isFiniteNumber(shift[0]) || !isFiniteNumber(shift[1])) return null;
  const factor = snapMinimapScaleFactor(z);
  if (factor === null) return null;
  return minimapCorrectionPose(anchor, track, scale, {
    scaleFactor: factor,
    centerShift: shift,
    maxCenterShift,
  });
}

/** 장소 캐시 후보를 앵커·추적으로 변환한다. 값이 비정상이면 null. */
export function minimapPlacePose(place: MinimapPlace): { anchor: MinimapAnchor; track: MinimapTrack; scale: number } | null {
  if (!place || typeof place.cacheId !== 'string' || place.cacheId.length === 0) return null;
  if (!Number.isSafeInteger(place.session) || place.session < 0) return null;
  if (!Number.isSafeInteger(place.mapId) || place.mapId <= 0) return null;
  if (place.floor !== null && (!Number.isSafeInteger(place.floor) || place.floor <= 0)) return null;
  if (!isFiniteNumber(place.x) || !isFiniteNumber(place.y)) return null;
  if (!isFiniteNumber(place.scale) || place.scale < .1 || place.scale > 8) return null;
  return {
    anchor: { mapId: place.mapId, floor: place.floor, x: place.x, y: place.y },
    track: { dx: 0, dy: 0 },
    scale: place.scale,
  };
}

/**
 * 장소 캐시 적용 규칙. 닫힘 검증/자동 보정이 우선이고, 정상 추적 중인
 * 앵커나 수동 앵커는 절대 덮지 않는다. 세션이 다르거나 오래된 후보도 버린다.
 */
export function minimapPlaceAccepted(place: MinimapPlace, context: MinimapPlaceContext): boolean {
  if (!minimapPlacePose(place)) return false;
  if (context.mapOpen || context.closeVerifyPending) return false;
  if (context.anchorSource === 'manual') return false;
  if (context.session !== context.placeSession) return false;
  // lost 상태에서 앵커가 이미 지워졌더라도 유효 앵커가 남아 있으면 덮지 않는다.
  if (context.anchor !== null && !context.lost) return false;
  if (context.capturedAt !== undefined) {
    if (!isFiniteNumber(context.capturedAt) || !isFiniteNumber(context.now)) return false;
    const maxAge = isFiniteNumber(context.maxAgeMs) && context.maxAgeMs! >= 0 ? context.maxAgeMs! : 2000;
    if (context.now - context.capturedAt > maxAge) return false;
    // 시계가 뒤로 간 상태의 미래 프레임도 신뢰하지 않는다.
    if (context.capturedAt - context.now > MINIMAP_CLOCK_SKEW_TOLERANCE_MS) return false;
  }
  return true;
}

/**
 * 큰 지도 자동 보정이 측정한 현재 플레이어와 앱의 LK 기준 플레이어 중
 * 현재 위치로 쓸 값을 고른다.
 *
 * 플레이어/수동 앵커는 지도가 열린 순간에는 정확하지만, 지도를 닫은 뒤 첫
 * 미니맵 프레임까지의 이동은 LK가 담지 못한다(세션 리셋). 보정의 delta는
 * 측정 중심과 예상 플레이어의 차이이므로, 노이즈보다 크면 측정 중심이
 * 현재 위치다. 작으면 정확한 기존 앵커를 유지해 SIFT 중심 흔들림을 막는다.
 */
export function calibrationPlayer(
  currentPlayer: { x: number; y: number } | null,
  measuredPlayer: { x: number; y: number } | null,
  delta: number | null,
  preserveDelta = 3,
): { x: number; y: number } | null {
  if (!measuredPlayer || !isFiniteNumber(measuredPlayer.x) || !isFiniteNumber(measuredPlayer.y)) return null;
  if (!currentPlayer || !isFiniteNumber(currentPlayer.x) || !isFiniteNumber(currentPlayer.y)) return measuredPlayer;
  if (delta === null || !Number.isFinite(delta)) return currentPlayer;
  if (!isFiniteNumber(preserveDelta) || preserveDelta < 0) return measuredPlayer;
  return delta <= preserveDelta ? currentPlayer : measuredPlayer;
}

/**
 * 큰 지도 화면 중심에서 계산한 새 기준이 현재 추적 중인 플레이어 위치와
 * 충분히 가까운지 판단한다. 지도가 플레이어 중심으로 열리지 않았거나
 * (패널·이동 후 재개방) 플레이어 마커 검출이 실패하면 화면 중심은 실제
 * 플레이어가 아닐 수 있다. 이미 검증된 기준(player/자동 보정/수동)이 있으면
 * 멀리 떨어진 중심값으로 덮어쓰지 않는다.
 */
export function centerAnchorAgrees(
  currentPlayer: { x: number; y: number } | null,
  center: { x: number; y: number },
  maxDistance: number,
): boolean {
  if (!currentPlayer) return true;
  if (!isFiniteNumber(currentPlayer.x) || !isFiniteNumber(currentPlayer.y) || !isFiniteNumber(center.x) || !isFiniteNumber(center.y)) return false;
  if (!isFiniteNumber(maxDistance) || maxDistance < 0) return false;
  return Math.hypot(center.x - currentPlayer.x, center.y - currentPlayer.y) <= maxDistance;
}

/**
 * 자동 보정이 알아낸 현재 미니맵 프레임의 플레이어 atlas 위치를, 현재 누적
 * 이동량과 함께 앵커로 되돌린다. pose.player = anchor - track·scale이므로
 * anchor = calibratedPlayer + track·scale이면 보정 직후 위치가 유지된다.
 */
export function anchorFromMinimapCalibration(
  mapId: number,
  calibratedPlayer: { x: number; y: number },
  track: MinimapTrack,
  scale: number,
): MinimapAnchor | null {
  if (!Number.isSafeInteger(mapId) || mapId <= 0) return null;
  if (!isFiniteNumber(calibratedPlayer.x) || !isFiniteNumber(calibratedPlayer.y) || !isFiniteNumber(track.dx) || !isFiniteNumber(track.dy) || !isFiniteNumber(scale) || scale <= 0) return null;
  return { mapId, x: calibratedPlayer.x + track.dx * scale, y: calibratedPlayer.y + track.dy * scale };
}
