// 게임 화면 중심(atlas) → HoYoLAB 인터랙티브 지도 중심(원격 좌표) 변환.
// URL/Leaflet center는 [y_pos, x_pos] 순서이므로 여기서는 x/y만 계산하고
// 페이지 어댑터가 [y, x]로 배치한다.
import type { Affine6 } from '../map/projection';

export const HOYOLAB_ATLAS_OFFSETS: Record<number, [number, number]> = {
  2: [12103.5, 8205.5],
  7: [19612.5, 5241.5],
  9: [22000, 5330],
  34: [24368, 5422],
  36: [19788, 7567.5],
  37: [21749.5, 7363.5],
  40: [19996, 2077],
};

/** 번들 마커와 HoYoLAB 좌표 변환을 지원하는 지도 id 목록. */
export const HOYOLAB_MAP_IDS: number[] = Object.keys(HOYOLAB_ATLAS_OFFSETS).map(Number);

export interface FocusPoint {
  mapId: number;
  x: number;
  y: number;
}

/** 게임 지도를 닫은 뒤에도 수동 '현재 위치로 이동'에 쓸 수 있는 마지막 인식 위치의 유효 시간. */
export const LAST_FOCUS_TTL_MS = 30 * 60_000;

export interface LastFocusPoint extends FocusPoint {
  at: number;
}

/** 최근에 인식한 위치를 반환한다. 너무 오래됐거나 없으면 null. */
export function pickStaleFocus(last: LastFocusPoint | null, now: number, ttlMs = LAST_FOCUS_TTL_MS): FocusPoint | null {
  if (!last || !Number.isFinite(last.at) || now < last.at || now - last.at > ttlMs) return null;
  return { mapId: last.mapId, x: last.x, y: last.y };
}

/** 캡처 물리 픽셀 중심을 atlas 좌표로 변환한다. */
export function atlasCenter(affine: Affine6, captureWidth: number, captureHeight: number): { x: number; y: number } | null {
  if (!Number.isFinite(captureWidth) || !Number.isFinite(captureHeight) || captureWidth <= 0 || captureHeight <= 0) return null;
  const [a00, a01, tx, a10, a11, ty] = affine;
  if (![a00, a01, tx, a10, a11, ty].every(Number.isFinite)) return null;
  const cx = captureWidth / 2;
  const cy = captureHeight / 2;
  return { x: a00 * cx + a01 * cy + tx, y: a10 * cx + a11 * cy + ty };
}

/** atlas 좌표를 HoYoLAB 원격 좌표로 바꾼다. 지원하지 않는 지도면 null. */
export function atlasToHoyolab(mapId: number, atlas: { x: number; y: number }): { x: number; y: number } | null {
  const offset = HOYOLAB_ATLAS_OFFSETS[mapId];
  if (!offset || !Number.isFinite(atlas.x) || !Number.isFinite(atlas.y)) return null;
  return { x: (atlas.x - offset[0]) * 2, y: (atlas.y - offset[1]) * 2 };
}

export function focusPointFromPose(
  mapId: number,
  affine: Affine6,
  captureWidth: number,
  captureHeight: number,
): FocusPoint | null {
  const center = atlasCenter(affine, captureWidth, captureHeight);
  if (!center) return null;
  const remote = atlasToHoyolab(mapId, center);
  if (!remote || !Number.isFinite(remote.x) || !Number.isFinite(remote.y)) return null;
  return { mapId, x: remote.x, y: remote.y };
}

/** 너무 잦은 지도 이동을 막고, 게임 중심이 실제로 움직였을 때만 전송한다. */
export function shouldFocus(
  previous: { mapId: number; x: number; y: number; at: number } | null,
  next: FocusPoint,
  now: number,
  minIntervalMs = 1200,
  minDistance = 20,
): boolean {
  if (!previous) return true;
  if (previous.mapId !== next.mapId) return true;
  if (now - previous.at < minIntervalMs) return false;
  return Math.hypot(next.x - previous.x, next.y - previous.y) >= minDistance;
}
