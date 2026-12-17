// 캡처↔atlas affine 프리젠테이션 계산(순수 함수, 테스트 대상).
// affine은 Python OpenCV estimateAffinePartial2D(...).ravel()과 동일한 순서다:
//   [a00, a01, tx, a10, a11, ty]
//   X = a00·x + a01·y + tx   (atlas x)
//   Y = a10·x + a11·y + ty   (atlas y)
// 입력 (x, y)는 캡처 물리 픽셀 좌표. scale_x/scale_y는 capture px / DIP (축이 다를 수 있다).
export type Affine6 = [number, number, number, number, number, number];

export interface Rect { x: number; y: number; width: number; height: number }
export interface Vec2 { x: number; y: number }

export interface Scale {
  x: number;
  y: number;
}

/** 균등 스케일 헬퍼. capture px / DIP. */
export function computeGameScale(capturePx: number, dipWidth: number): number {
  return dipWidth > 0 ? capturePx / dipWidth : 1;
}

export function scaleOf(sx: number, sy: number = sx): Scale {
  return { x: sx, y: sy };
}

/** affine의 등방 배율(atlas px / capture px). 회전 성분은 두 열 길이 평균으로 흡수한다. */
export function affineScale(affine: Affine6): number {
  const [a00, a01, , a10, a11] = affine;
  return (Math.hypot(a00, a10) + Math.hypot(a01, a11)) * 0.5;
}

/** atlas 좌표의 마커를 캡처 물리 픽셀로 역투영. */
export function projectMarkerPx(atlas: { x: number; y: number }, affine: Affine6): Vec2 | null {
  const [a00, a01, tx, a10, a11, ty] = affine;
  const det = a00 * a11 - a01 * a10;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-9) return null;
  const rx = atlas.x - tx;
  const ry = atlas.y - ty;
  // 선형 역변환: [x, y] = M⁻¹·[rx, ry]
  const x = (rx * a11 - ry * a01) / det;
  const y = (a00 * ry - a10 * rx) / det;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y };
}

/** atlas 좌표의 마커를 오버레이 DIP 위치로 역투영. */
export function projectMarkerDip(atlas: { x: number; y: number }, affine: Affine6, scale: number | Scale): Vec2 | null {
  const s = typeof scale === 'number' ? { x: scale, y: scale } : scale;
  if (!(s.x > 0) || !(s.y > 0)) return null;
  const px = projectMarkerPx(atlas, affine);
  if (!px) return null;
  return { x: px.x / s.x, y: px.y / s.y };
}

/**
 * 캡처-local 사각형(0,0)-(w·sx, h·sy)이 덮는 atlas bbox(translation 포함).
 * 회전·비등방 축소를 정확히 다루려면 네 꼭짓점을 모두 변환해야 한다.
 */
export function viewBBox(
  rectDip: { width: number; height: number },
  affine: Affine6,
  scale: number | Scale,
  pad: number,
): { x0: number; y0: number; x1: number; y1: number } {
  const s = typeof scale === 'number' ? { x: scale, y: scale } : scale;
  const [a00, a01, tx, a10, a11, ty] = affine;
  const corners: Array<[number, number]> = [
    [0, 0],
    [rectDip.width * s.x, 0],
    [0, rectDip.height * s.y],
    [rectDip.width * s.x, rectDip.height * s.y],
  ];
  const xs: number[] = [];
  const ys: number[] = [];
  for (const [px, py] of corners) {
    const x = a00 * px + a01 * py + tx;
    const y = a10 * px + a11 * py + ty;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return { x0: NaN, y0: NaN, x1: NaN, y1: NaN };
    xs.push(x);
    ys.push(y);
  }
  return { x0: Math.min(...xs) - pad, y0: Math.min(...ys) - pad, x1: Math.max(...xs) + pad, y1: Math.max(...ys) + pad };
}
