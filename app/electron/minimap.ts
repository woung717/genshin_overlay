// 미니맵 앵커/추적 계산(순수 함수, 테스트 대상).
//
// 큰 지도 화면에서 플레이어 마커를 찾아 앵커를 잡고, 미니맵 영상의 이동량
// (dx·dy, 캡처 px)을 누적해 플레이어 위치를 갱신한다. 큰 지도를 닫을 때는
// 엔진이 큰 지도 프레임과 미니맵 지형을 비교해 배율과 기준을 자동 보정한다.
// scale은 atlas px / 캡처 px이다.
import type { Affine6, Scale } from './projection';

export interface MinimapCircle {
  x: number;
  y: number;
  radius: number;
}

export interface MinimapAnchor {
  mapId: number;
  /** 큰 지도에서 확인한 현재 층. null/undefined = 지상. */
  floor?: number | null;
  x: number;
  y: number;
}

export interface MinimapTrack {
  /** 미니맵 지형이 화면에서 움직인 누적량(캡처 px). */
  dx: number;
  dy: number;
}

export interface MinimapPose {
  mapId: number;
  /** 큰 지도에서 확인한 층. null = 지상. */
  floor: number | null;
  /** atlas 좌표계의 플레이어 위치. */
  player: { x: number; y: number };
  /** atlas px / 캡처 px. */
  scale: number;
  /** 캡처 → atlas affine(큰 지도 인식 affine과 같은 방향). */
  affine: Affine6;
  circle: MinimapCircle;
}

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

/**
 * 저장 배율의 기준 캡처 폭. atlas px / 캡처 px는 캡처 해상도에 반비례하므로
 * (캡처 폭이 2배가 되면 배율은 절반) 지도별 배율을 이 폭 기준으로 정규화해
 * 저장한다. 1920px 시절 값과도 그대로 호환된다.
 */
export const MINIMAP_SCALE_REFERENCE_WIDTH = 1920;

/** 현재 캡처 폭의 atlas px/px를 1920px 기준 저장값으로 변환. */
export function minimapScaleToReference(scale: number, captureWidth: number): number | null {
  if (!finite(scale) || scale <= 0 || !finite(captureWidth) || captureWidth <= 0) return null;
  return scale * captureWidth / MINIMAP_SCALE_REFERENCE_WIDTH;
}

/** 1920px 기준 저장값을 현재 캡처 폭의 atlas px/px로 변환. */
export function minimapScaleFromReference(scale: number, captureWidth: number): number | null {
  if (!finite(scale) || scale <= 0 || !finite(captureWidth) || captureWidth <= 0) return null;
  return scale * MINIMAP_SCALE_REFERENCE_WIDTH / captureWidth;
}

/**
 * 미니맵 배율을 저장할 키. 지상은 지도 ID, 지하층은 지도 ID:층으로 분리한다.
 * 같은 지도라도 층 지도 텍스처의 atlas 축척이 달라 미니맵 배율이 다를 수 있다.
 */
export function minimapScaleKey(mapId: number, floor: number | null | undefined): string {
  return floor !== null && floor !== undefined && Number.isSafeInteger(floor) && floor > 0
    ? `${mapId}:${floor}`
    : String(mapId);
}

/**
 * 저장된 미니맵 배율을 찾는다. 층별 값이 있으면 그 값을, 없으면 같은 지도의
 * 지상 값을 쓴다(기존 scaleByMap 저장값과의 호환).
 */
export function minimapStoredScale(
  scaleByMap: Readonly<Record<string, number>>,
  mapId: number,
  floor: number | null | undefined,
): number | null {
  const keys = floor !== null && floor !== undefined && Number.isSafeInteger(floor) && floor > 0
    ? [minimapScaleKey(mapId, floor), String(mapId)]
    : [String(mapId)];
  for (const key of keys) {
    const value = scaleByMap[key];
    if (finite(value) && value > 0) return value;
  }
  return null;
}

/**
 * 미니맵 지형이 (dx,dy)만큼 움직였다면 플레이어는 그 반대 방향으로 이동했다.
 * 예: 지형이 왼쪽(-dx)으로 흐르면 플레이어는 오른쪽(+atlas)으로 간다.
 */
export function playerFromMinimapTrack(anchor: MinimapAnchor, track: MinimapTrack, scale: number): { x: number; y: number } | null {
  if (!finite(anchor.x) || !finite(anchor.y) || !finite(track.dx) || !finite(track.dy) || !finite(scale) || scale <= 0) return null;
  return { x: anchor.x - track.dx * scale, y: anchor.y - track.dy * scale };
}

/**
 * 엔진이 추적 세션을 새로 시작해 dx·dy가 0부터 다시 누적될 때, 지금 보이는
 * 플레이어 위치가 그대로 유지되도록 앵커를 이동한다.
 */
export function rebaseMinimapAnchor(anchor: MinimapAnchor, track: MinimapTrack, scale: number): MinimapAnchor | null {
  const player = playerFromMinimapTrack(anchor, track, scale);
  return player ? { mapId: anchor.mapId, floor: anchor.floor ?? null, x: player.x, y: player.y } : null;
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
  if (!finite(currentPlayer.x) || !finite(currentPlayer.y) || !finite(center.x) || !finite(center.y)) return false;
  if (!finite(maxDistance) || maxDistance < 0) return false;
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
  if (!finite(calibratedPlayer.x) || !finite(calibratedPlayer.y) || !finite(track.dx) || !finite(track.dy) || !finite(scale) || scale <= 0) return null;
  return { mapId, x: calibratedPlayer.x + track.dx * scale, y: calibratedPlayer.y + track.dy * scale };
}

/**
 * 미니맵 마커 레이어를 originPlayer 기준으로 투영해 둔 뒤, 현재 플레이어에
 * 맞추기 위해 더해야 하는 오버레이 DIP 평행 이동량.
 *
 * 화면 좌표 = (marker - player)/scale + circle 이므로 두 플레이어의 차이는
 *   shift = (originPlayer - player) / scale / gameScale
 * 이다. 미니맵은 북쪽 고정·등방 배율이라 마커마다 계산할 필요가 없다.
 */
export function minimapMarkerShift(
  originPlayer: { x: number; y: number },
  currentPlayer: { x: number; y: number },
  scale: number,
  gameScale: Scale,
): { x: number; y: number } | null {
  if (!finite(originPlayer.x) || !finite(originPlayer.y) || !finite(currentPlayer.x) || !finite(currentPlayer.y)) return null;
  if (!finite(scale) || scale <= 0 || !finite(gameScale.x) || !finite(gameScale.y) || gameScale.x <= 0 || gameScale.y <= 0) return null;
  return {
    x: (originPlayer.x - currentPlayer.x) / scale / gameScale.x,
    y: (originPlayer.y - currentPlayer.y) / scale / gameScale.y,
  };
}

/**
 * 캡처 → atlas affine. 큰 지도 인식 affine과 같은 방향이어야 projectMarkerDip이
 * atlas 마커를 올바른 캡처 위치로 역투영한다. 플레이어 atlas 점은 미니맵 원의
 * 중심으로 간다: capture = (atlas - player)/scale + circle.
 */
export function minimapAffine(player: { x: number; y: number }, scale: number, circle: MinimapCircle): Affine6 | null {
  if (!finite(player.x) || !finite(player.y) || !finite(scale) || scale <= 0 || !finite(circle.x) || !finite(circle.y) || !finite(circle.radius) || circle.radius <= 0) return null;
  const s = scale; // atlas px / 캡처 px
  return [s, 0, player.x - circle.x * s, 0, s, player.y - circle.y * s];
}

/** 캡처 px 원을 오버레이 DIP 원으로 변환. */
export function minimapCircleToDip(circle: MinimapCircle | null | undefined, gameScale: Scale): MinimapCircle | null {
  if (!circle || !finite(circle.x) || !finite(circle.y) || !finite(circle.radius) || circle.radius <= 0) return null;
  if (!finite(gameScale.x) || !finite(gameScale.y) || gameScale.x <= 0 || gameScale.y <= 0) return null;
  return { x: circle.x / gameScale.x, y: circle.y / gameScale.y, radius: circle.radius / gameScale.x };
}

/** 아이콘 전체가 미니맵 원 안에 들어오는지(가장자리 잘림 방지). */
export function insideMinimapCircle(point: { x: number; y: number }, circle: MinimapCircle, half: number): boolean {
  if (!finite(point.x) || !finite(point.y) || !finite(circle.x) || !finite(circle.y) || !finite(circle.radius) || !finite(half)) return false;
  const limit = Math.max(0, circle.radius - Math.max(0, half) - 1);
  return Math.hypot(point.x - circle.x, point.y - circle.y) <= limit;
}

/** 앵커·추적·보정값·원을 한 번에 검증해 최종 포즈를 만든다. */
export function minimapPose(anchor: MinimapAnchor, track: MinimapTrack, scale: number, circle: MinimapCircle): MinimapPose | null {
  const player = playerFromMinimapTrack(anchor, track, scale);
  if (!player) return null;
  const affine = minimapAffine(player, scale, circle);
  if (!affine) return null;
  return { mapId: anchor.mapId, floor: anchor.floor ?? null, player, scale, affine, circle };
}
