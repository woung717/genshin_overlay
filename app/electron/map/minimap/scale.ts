// 미니맵 저장 배율 정규화/검증 순수 함수.
import { isFiniteNumber } from '../../data/number-guards';
import type { MinimapCircle, MinimapTrack } from './types';

/**
 * 저장 배율의 기준 캡처 폭. atlas px / 캡처 px는 캡처 해상도에 반비례하므로
 * (캡처 폭이 2배가 되면 배율은 절반) 지도별 배율을 이 폭 기준으로 정규화해
 * 저장한다. 1920px 시절 값과도 그대로 호환된다.
 */
export const MINIMAP_SCALE_REFERENCE_WIDTH = 1920;

/** 현재 캡처 폭의 atlas px/px를 1920px 기준 저장값으로 변환. */
export function minimapScaleToReference(scale: number, captureWidth: number): number | null {
  if (!isFiniteNumber(scale) || scale <= 0 || !isFiniteNumber(captureWidth) || captureWidth <= 0) return null;
  return scale * captureWidth / MINIMAP_SCALE_REFERENCE_WIDTH;
}

/** 기준 폭 1920px의 저장값을 현재 캡처 폭 기준 atlas 배율로 변환. */
export function minimapScaleFromReference(scale: number, captureWidth: number): number | null {
  if (!isFiniteNumber(scale) || scale <= 0 || !isFiniteNumber(captureWidth) || captureWidth <= 0) return null;
  return scale * MINIMAP_SCALE_REFERENCE_WIDTH / captureWidth;
}

/**
 * 캡처 폭이 바뀌면 누적 이동량(캡처 px)도 같은 비율로 환산해야 한다.
 * 플레이어의 atlas 위치는 불변이므로 새 추적값 = 기존 추적값 × 새 폭/옛 폭.
 */
export function rescaleMinimapTrack(track: MinimapTrack, fromWidth: number, toWidth: number): MinimapTrack | null {
  if (!isFiniteNumber(track.dx) || !isFiniteNumber(track.dy) || !isFiniteNumber(fromWidth) || !isFiniteNumber(toWidth) ||
      fromWidth <= 0 || toWidth <= 0) return null;
  const ratio = toWidth / fromWidth;
  return { dx: track.dx * ratio, dy: track.dy * ratio };
}

/** 미니맵 원은 16:9 폭 비율로 정의되므로 캡처 폭 변경 시 같은 비율로 환산한다. */
export function rescaleMinimapCircle(circle: MinimapCircle, fromWidth: number, toWidth: number): MinimapCircle | null {
  if (!isFiniteNumber(circle.x) || !isFiniteNumber(circle.y) || !isFiniteNumber(circle.radius) ||
      !isFiniteNumber(fromWidth) || !isFiniteNumber(toWidth) || fromWidth <= 0 || toWidth <= 0) return null;
  const ratio = toWidth / fromWidth;
  return { x: circle.x * ratio, y: circle.y * ratio, radius: circle.radius * ratio };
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
    if (isFiniteNumber(value) && value > 0) return value;
  }
  return null;
}

/**
 * 현재 앵커의 배율을 엔진 추적 경로 키프레임에 써도 되는지 판단한다.
 * 자동 보정/장소 캐시가 만든 배율이거나, 지도/층별 저장값이 있으면 검증된
 * 절대 배율이다. 저장값 없는 기본 1.0은 절대 배율이 아니므로 경로 저장에
 * 쓰면 잘못된 atlas 위치를 캐시에 남길 수 있다.
 */
export function minimapScaleVerified(
  source: 'player' | 'center' | 'manual' | 'auto' | 'place' | null | undefined,
  scaleByMap: Readonly<Record<string, number>>,
  mapId: number | null | undefined,
  floor: number | null | undefined,
): boolean {
  if (source === 'auto' || source === 'place') return true;
  if (mapId === null || mapId === undefined || !Number.isSafeInteger(mapId) || mapId <= 0) return false;
  return minimapStoredScale(scaleByMap, mapId, floor) !== null;
}
