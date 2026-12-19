// 지도/미니맵 공용 마커 히트박스 기하.
// 렌더러(호버/클릭), 메인 프로세스(overTarget/등록 검증), selftest/probe가
// 모두 같은 정사각 히트박스 규칙을 사용한다.
import { markerMetrics, minimapMarkerMetrics } from './marker-sizing';
import { markerAnchorDy } from './marker-anchor';
import { markerHitTargetContainsPoint, type MarkerHitTarget } from './marker-hit';

export interface MarkerHitGeometryMarker {
  label_id: number;
  x: number;
  y: number;
}

export interface MarkerHitGeometryOptions {
  minimap: boolean;
  markerSize: number;
  /** 지도 모드 전용. 미니맵에서는 무시한다. */
  zoomScale?: number;
  /** 미니맵 모드 전용 평행 이동(DIP). 지도 모드에서는 무시한다. */
  shift?: { x: number; y: number };
}

export interface MarkerHitBox {
  x: number;
  y: number;
  half: number;
}

const NO_SHIFT = { x: 0, y: 0 };

interface ResolvedMarkerHitOptions {
  minimap: boolean;
  half: number;
  shiftX: number;
  shiftY: number;
  anchorRadius: number;
}

function resolveHitOptions(options: MarkerHitGeometryOptions): ResolvedMarkerHitOptions {
  if (options.minimap) {
    const shift = options.shift ?? NO_SHIFT;
    return {
      minimap: true,
      half: minimapMarkerMetrics(options.markerSize).hitHalf,
      shiftX: shift.x,
      shiftY: shift.y,
      anchorRadius: 0,
    };
  }
  const metrics = markerMetrics(options.markerSize, options.zoomScale ?? 1);
  return {
    minimap: false,
    half: metrics.hitHalf,
    shiftX: 0,
    shiftY: 0,
    anchorRadius: metrics.radius,
  };
}

/**
 * 화면에 그려지는 마커 중앙과 같은 위치의 정사각 히트박스.
 * - 지도 모드: (m.x, m.y + 핀 앵커 보정), 반폭 markerMetrics(markerSize, zoomScale).hitHalf
 * - 미니맵: (m.x + shift.x, m.y + shift.y), 반폭 minimapMarkerMetrics(markerSize).hitHalf
 */
export function markerHitBox(marker: MarkerHitGeometryMarker, options: MarkerHitGeometryOptions): MarkerHitBox {
  const resolved = resolveHitOptions(options);
  if (resolved.minimap) {
    return { x: marker.x + resolved.shiftX, y: marker.y + resolved.shiftY, half: resolved.half };
  }
  return {
    x: marker.x,
    y: marker.y + markerAnchorDy(marker.label_id, false, resolved.anchorRadius),
    half: resolved.half,
  };
}

/** 공용 기하로 히트 타깃 목록을 만든다. markers와 같은 순서/길이를 유지한다. */
export function markerHitTargets<T extends MarkerHitGeometryMarker>(
  markers: readonly T[],
  options: MarkerHitGeometryOptions,
  isVisible?: (marker: T, index: number) => boolean,
): MarkerHitTarget[] {
  const resolved = resolveHitOptions(options);
  return markers.map((marker, index) => {
    const box = markerHitBox(marker, options);
    return {
      x: box.x,
      y: box.y,
      half: resolved.half,
      visible: isVisible ? isVisible(marker, index) : true,
    };
  });
}

/** 정사각 히트박스 안인지(유한값 검사 포함). */
export function pointInsideMarkerHitBox(box: MarkerHitBox, point: { x: number; y: number }): boolean {
  return markerHitTargetContainsPoint({ ...box, visible: true }, point.x, point.y);
}

/** 히트박스 안의 첫 표시 마커가 있는지(overTarget 폴링용, 조기 종료). */
export function anyMarkerHitAtPoint<T extends MarkerHitGeometryMarker>(
  markers: readonly T[],
  options: MarkerHitGeometryOptions,
  point: { x: number; y: number },
  isVisible?: (marker: T, index: number) => boolean,
): boolean {
  const { x, y } = point;
  if (!Number.isFinite(x) || !Number.isFinite(y) || markers.length === 0) return false;
  const resolved = resolveHitOptions(options);
  if (!Number.isFinite(resolved.half)) return false;
  for (let i = 0; i < markers.length; i += 1) {
    const marker = markers[i];
    if (!marker) continue;
    if (isVisible && !isVisible(marker, i)) continue;
    const cx = resolved.minimap ? marker.x + resolved.shiftX : marker.x;
    const cy = resolved.minimap ? marker.y + resolved.shiftY
      : marker.y + markerAnchorDy(marker.label_id, false, resolved.anchorRadius);
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) continue;
    if (Math.abs(cx - x) <= resolved.half && Math.abs(cy - y) <= resolved.half) return true;
  }
  return false;
}

/** 공용 기하로 가장 가까운 표시 마커 인덱스를 고른다(없으면 -1). */
export function nearestMarkerIndexAtPoint<T extends MarkerHitGeometryMarker>(
  markers: readonly T[],
  options: MarkerHitGeometryOptions,
  point: { x: number; y: number },
  isVisible?: (marker: T, index: number) => boolean,
  fallbackIndex = -1,
): number {
  const { x, y } = point;
  if (!Number.isFinite(x) || !Number.isFinite(y) || markers.length === 0) return -1;
  const resolved = resolveHitOptions(options);
  if (!Number.isFinite(resolved.half)) return -1;
  let best = -1;
  let bestDistance = Number.POSITIVE_INFINITY;
  const consider = (index: number): void => {
    if (index < 0 || index >= markers.length) return;
    const marker = markers[index];
    if (!marker) return;
    if (isVisible && !isVisible(marker, index)) return;
    const cx = resolved.minimap ? marker.x + resolved.shiftX : marker.x;
    const cy = resolved.minimap ? marker.y + resolved.shiftY
      : marker.y + markerAnchorDy(marker.label_id, false, resolved.anchorRadius);
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) return;
    const dx = cx - x;
    const dy = cy - y;
    if (Math.abs(dx) > resolved.half || Math.abs(dy) > resolved.half) return;
    const d = dx * dx + dy * dy;
    // 동률이면 fallback(먼저 잡힌 후보)을 유지하고, 없으면 먼저 나온 후보를 유지한다.
    if (best < 0 || d < bestDistance) {
      best = index;
      bestDistance = d;
    }
  };
  consider(fallbackIndex);
  for (let i = 0; i < markers.length; i += 1) {
    if (i === best) continue;
    consider(i);
  }
  return best;
}
