// 미니맵 앵커·추적·원 투영 순수 함수.
import type { Affine6, Scale } from '../projection';
import { isFiniteNumber } from '../../data/number-guards';
import type { MinimapAnchor, MinimapCircle, MinimapPose, MinimapTrack } from './types';

/**
 * 미니맵 지형이 (dx,dy)만큼 움직였다면 플레이어는 그 반대 방향으로 이동했다.
 * 예: 지형이 왼쪽(-dx)으로 흐르면 플레이어는 오른쪽(+atlas)으로 간다.
 */
export function playerFromMinimapTrack(anchor: MinimapAnchor, track: MinimapTrack, scale: number): { x: number; y: number } | null {
  if (!isFiniteNumber(anchor.x) || !isFiniteNumber(anchor.y) || !isFiniteNumber(track.dx) || !isFiniteNumber(track.dy) || !isFiniteNumber(scale) || scale <= 0) return null;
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
  if (!isFiniteNumber(originPlayer.x) || !isFiniteNumber(originPlayer.y) || !isFiniteNumber(currentPlayer.x) || !isFiniteNumber(currentPlayer.y)) return null;
  if (!isFiniteNumber(scale) || scale <= 0 || !isFiniteNumber(gameScale.x) || !isFiniteNumber(gameScale.y) || gameScale.x <= 0 || gameScale.y <= 0) return null;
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
  if (!isFiniteNumber(player.x) || !isFiniteNumber(player.y) || !isFiniteNumber(scale) || scale <= 0 || !isFiniteNumber(circle.x) || !isFiniteNumber(circle.y) || !isFiniteNumber(circle.radius) || circle.radius <= 0) return null;
  const s = scale; // atlas px / 캡처 px
  return [s, 0, player.x - circle.x * s, 0, s, player.y - circle.y * s];
}

/** 캡처 px 원을 오버레이 DIP 원으로 변환. */
export function minimapCircleToDip(circle: MinimapCircle | null | undefined, gameScale: Scale): MinimapCircle | null {
  if (!circle || !isFiniteNumber(circle.x) || !isFiniteNumber(circle.y) || !isFiniteNumber(circle.radius) || circle.radius <= 0) return null;
  if (!isFiniteNumber(gameScale.x) || !isFiniteNumber(gameScale.y) || gameScale.x <= 0 || gameScale.y <= 0) return null;
  return { x: circle.x / gameScale.x, y: circle.y / gameScale.y, radius: circle.radius / gameScale.x };
}

/** 아이콘 전체가 미니맵 원 안에 들어오는지(가장자리 잘림 방지). */
export function insideMinimapCircle(point: { x: number; y: number }, circle: MinimapCircle, half: number): boolean {
  if (!isFiniteNumber(point.x) || !isFiniteNumber(point.y) || !isFiniteNumber(circle.x) || !isFiniteNumber(circle.y) || !isFiniteNumber(circle.radius) || !isFiniteNumber(half)) return false;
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
