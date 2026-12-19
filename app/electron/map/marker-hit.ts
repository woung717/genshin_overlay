// 미니맵 마커 클릭 대상 선택.
//
// DOM 히트박스는 아이콘보다 넉넉해서(반경 14 DIP) 가까운 마커끼리 겹친다.
// 이때 브라우저는 "DOM에서 나중에 온 요소"를 클릭 대상으로 고르므로, 포인터
// 끝에 있는 마커가 아니라 몸통 쪽에 겹친 마커가 토글될 수 있다. 클릭 좌표에서
// 중심이 가장 가까운 (그리고 실제로 히트박스 안에 있는) 마커를 고른다.
export interface MarkerHitTarget {
  x: number;
  y: number;
  /** 히트박스 절반 크기(DIP). DOM 히트 요소와 같은 정사각 영역이다. */
  half: number;
  /** 원 밖 등으로 숨겨진 마커는 클릭 대상이 아니다. */
  visible: boolean;
}

/** 유한값 검사 포함: 점이 정사각 히트박스 안인지. */
export function markerHitTargetContainsPoint(t: MarkerHitTarget, x: number, y: number): boolean {
  if (![t.x, t.y, t.half, x, y].every(Number.isFinite)) return false;
  return Math.abs(t.x - x) <= t.half && Math.abs(t.y - y) <= t.half;
}

function inside(t: MarkerHitTarget, x: number, y: number): boolean {
  return markerHitTargetContainsPoint(t, x, y);
}

function distance2(t: MarkerHitTarget, x: number, y: number): number {
  const dx = t.x - x;
  const dy = t.y - y;
  return dx * dx + dy * dy;
}

/**
 * 클릭 좌표에서 중심이 가장 가까운 히트박스 안의 마커 인덱스를 돌려준다.
 * - fallbackIndex(DOM이 실제로 클릭한 요소)는 동률일 때 우선한다.
 * - 모든 후보가 히트박스 밖이면 -1.
 */
export function nearestMarkerAtPoint(
  targets: readonly MarkerHitTarget[],
  point: { x: number; y: number },
  fallbackIndex = -1,
): number {
  const { x, y } = point;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return -1;
  let best = -1;
  let bestDistance = Number.POSITIVE_INFINITY;
  if (fallbackIndex >= 0 && fallbackIndex < targets.length) {
    const t = targets[fallbackIndex];
    if (t && t.visible && inside(t, x, y)) {
      best = fallbackIndex;
      bestDistance = distance2(t, x, y);
    }
  }
  for (let i = 0; i < targets.length; i += 1) {
    if (i === best) continue;
    const t = targets[i];
    if (!t || !t.visible || !inside(t, x, y)) continue;
    const d = distance2(t, x, y);
    // 동률이면 fallback(먼저 잡힌 후보)을 유지한다.
    if (best < 0 || d < bestDistance) {
      best = i;
      bestDistance = d;
    }
  }
  return best;
}
