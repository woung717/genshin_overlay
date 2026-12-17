// 미니맵 보정 수용/배율 스냅 순수 함수.
import { isFiniteNumber } from '../../data/number-guards';
import type { MinimapAnchor, MinimapTrack } from './types';
import { playerFromMinimapTrack } from './pose';

/**
 * 동적 보정 id가 아직 적용되지 않은 것인지 판단한다. 엔진은 미니맵 세션
 * 안에서 id를 단조 증가시키므로, 세션이 같으면 더 큰 id만 받는다. 새 세션은
 * id 공간이 다시 시작하므로 세션 변경 시 허용한다.
 */
export function minimapCorrectionAccepted(lastSession: number, lastId: number, session: number, id: number): boolean {
  if (!Number.isSafeInteger(session) || session < 0) return false;
  if (!Number.isSafeInteger(id) || id <= 0) return false;
  if (!Number.isSafeInteger(lastSession) || lastSession < 0) return true;
  return session !== lastSession || id > lastId;
}

/**
 * 엔진 주기 체커가 보낸 배율·위치 보정을 현재 앵커에 적용한다.
 *
 * 현재 모델 player = anchor - track·scale 이므로:
 *   p_ref = anchor - referenceTrack·s_ref      (참조 프레임의 플레이어)
 *   s_new = s_ref / scaleFactor                (현재 배율)
 *   p_new = p_ref - s_new·centerShift          (현재 프레임의 플레이어)
 * 이 된다. 보정 직후 track은 0부터 새로 누적되고 anchor = p_new가 된다.
 *
 * centerShift는 현재 프레임의 캡처 px, scaleFactor는 R→C 지형 확대율이다.
 * scaleFactor/centerShift가 비정상이면 null을 돌려 호출부가 무시하게 한다.
 */
export function minimapCorrectionPose(
  anchor: MinimapAnchor,
  referenceTrack: MinimapTrack,
  scale: number,
  correction: { scaleFactor: number; centerShift: readonly [number, number]; maxCenterShift?: number },
): { anchor: MinimapAnchor; track: MinimapTrack; scale: number } | null {
  if (!Number.isSafeInteger(anchor.mapId) || anchor.mapId <= 0) return null;
  if (!isFiniteNumber(anchor.x) || !isFiniteNumber(anchor.y)) return null;
  if (!isFiniteNumber(referenceTrack.dx) || !isFiniteNumber(referenceTrack.dy)) return null;
  if (!isFiniteNumber(scale) || scale <= 0) return null;
  const z = correction.scaleFactor;
  const [sx, sy] = correction.centerShift;
  if (!isFiniteNumber(z) || z < .25 || z > 4) return null;
  if (!isFiniteNumber(sx) || !isFiniteNumber(sy)) return null;
  const shift = Math.hypot(sx, sy);
  if (correction.maxCenterShift !== undefined && (!isFiniteNumber(correction.maxCenterShift) || shift > correction.maxCenterShift)) return null;
  const sNew = scale / z;
  if (!isFiniteNumber(sNew) || sNew < .1 || sNew > 8) return null;
  const px = anchor.x - referenceTrack.dx * scale;
  const py = anchor.y - referenceTrack.dy * scale;
  const nx = px - sx * sNew;
  const ny = py - sy * sNew;
  if (!isFiniteNumber(nx) || !isFiniteNumber(ny)) return null;
  return {
    anchor: { mapId: anchor.mapId, floor: anchor.floor ?? null, x: nx, y: ny },
    track: { dx: 0, dy: 0 },
    scale: sNew,
  };
}

/** 미니맵 배율 레벨로 인정하는 확대 비율(1×/2×/3× 및 축소). */
export const MINIMAP_SCALE_FACTORS = [1, 2, 3, 1 / 2, 1 / 3] as const;

/** 관측 배율을 1×/2×/3× 레벨로 스냅할 때 허용하는 상대 오차. */
export const MINIMAP_SCALE_SNAP_TOLERANCE = .03;

/**
 * 체커가 측정한 배율 변화율 z를 관측 레벨(1, 2, 3, 1/2, 1/3)로 스냅한다.
 * 레벨 근처가 아니면 측정값을 그대로 돌려준다. 잘못된 값은 null.
 *
 * 앱은 `s_new = s_ref / snapMinimapScaleFactor(z)`로 배율 사다리를 유지한다.
 * s_ref가 이미 관측 레벨이면 s_ref/n도 같은 사다리의 레벨이 된다.
 */
export function snapMinimapScaleFactor(scaleFactor: number, tolerance = MINIMAP_SCALE_SNAP_TOLERANCE): number | null {
  if (!isFiniteNumber(scaleFactor) || scaleFactor <= 0) return null;
  if (!isFiniteNumber(tolerance) || tolerance < 0) return null;
  for (const level of MINIMAP_SCALE_FACTORS) {
    if (Math.abs(scaleFactor - level) <= level * tolerance) return level;
  }
  return scaleFactor;
}

/**
 * 절대 배율을 기준 배율(referenceScale, 보통 1× 값)의 1/n 레벨로 스냅한다.
 * 기준 배율을 모르면 입력을 그대로 돌려준다.
 */
export function snapMinimapScaleLevel(scale: number, referenceScale: number | null | undefined, tolerance = MINIMAP_SCALE_SNAP_TOLERANCE): number | null {
  if (!isFiniteNumber(scale) || scale <= 0) return null;
  if (!isFiniteNumber(referenceScale) || referenceScale <= 0) return scale;
  if (!isFiniteNumber(tolerance) || tolerance < 0) return null;
  for (const divisor of [1, 2, 3] as const) {
    const level = referenceScale / divisor;
    if (Math.abs(scale - level) <= level * tolerance) return level;
  }
  return scale;
}

/**
 * 큰 지도에서 확인한 플레이어 위치를 보존한 채 배율만 바꿀 때 쓰는 앵커.
 * player/수동 기준처럼 위치 자체가 이미 정확한 소스에서 사용한다.
 */
export function anchorWithMinimapScale(
  anchor: MinimapAnchor,
  track: MinimapTrack,
  oldScale: number,
  newScale: number,
): MinimapAnchor | null {
  const player = playerFromMinimapTrack(anchor, track, oldScale);
  if (!player || !isFiniteNumber(newScale) || newScale <= 0) return null;
  return { mapId: anchor.mapId, floor: anchor.floor ?? null, x: player.x, y: player.y };
}
