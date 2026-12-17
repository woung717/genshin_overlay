// 지도 아이콘 보정 필드의 기하/수치 계산 (아핀 피팅·IDW·볼록 껍질).
// map-calibration.ts에서 분리한 순수 계산 모듈.

export interface FieldPoint {
  x: number;
  y: number;
}

export interface FieldOffset {
  dx: number;
  dy: number;
}

export interface FieldPair {
  hoyolab: FieldPoint;
  dx: number;
  dy: number;
  confidence: number;
}

export interface NearPair {
  pair: FieldPair;
  distance: number;
}

export function fitLocalAffine(near: NearPair[], x: number, y: number): FieldOffset | null {
  // 조회점을 원점으로 좌표를 평행이동해 정규방정식의 조건수를 낮춘다.
  // 수식상 원래 아핀과 동일하지만 atlas 절대좌표(수천 px)를 그대로 쓰면
  // [hx,hy,1] 기저가 거의 공선이 되어 정상적인 페어도 gate에 걸린다.
  // M_i = [hx-x, hy-y, 1], w_i = confidence / (dist² + 16)
  let a00 = 0;
  let a01 = 0;
  let a02 = 0;
  let a11 = 0;
  let a12 = 0;
  let a22 = 0;
  let bx0 = 0;
  let bx1 = 0;
  let bx2 = 0;
  let by0 = 0;
  let by1 = 0;
  let by2 = 0;
  for (const { pair, distance } of near) {
    const w = pair.confidence / (distance * distance + 16);
    if (!Number.isFinite(w) || w <= 0) continue;
    const hx = pair.hoyolab.x - x;
    const hy = pair.hoyolab.y - y;
    a00 += w * hx * hx;
    a01 += w * hx * hy;
    a02 += w * hx;
    a11 += w * hy * hy;
    a12 += w * hy;
    a22 += w;
    bx0 += w * hx * pair.dx;
    bx1 += w * hy * pair.dx;
    bx2 += w * pair.dx;
    by0 += w * hx * pair.dy;
    by1 += w * hy * pair.dy;
    by2 += w * pair.dy;
  }

  const A: [number, number, number, number, number, number, number, number, number] = [
    a00, a01, a02,
    a01, a11, a12,
    a02, a12, a22,
  ];
  const det = det3(A);
  if (!Number.isFinite(det) || det === 0) return null;
  const inv = inverse3(A, det);
  if (!inv) return null;

  // Frobenius norm 기반 조건수 추정. 3×3에서 충분히 보수적이다.
  const cond = frobenius3(A) * frobenius3(inv);
  if (!Number.isFinite(cond) || cond > 1e6) return null;

  const cx = mul3(inv, [bx0, bx1, bx2]);
  const cy = mul3(inv, [by0, by1, by2]);
  if (!cx || !cy) return null;
  if (![...cx, ...cy].every((n) => Number.isFinite(n))) return null;

  // 잔차 중앙값 gate: 선택 페어들이 국소 아핀으로 설명되지 않으면 IDW.
  const residuals = near.map(({ pair }) => {
    const hx = pair.hoyolab.x - x;
    const hy = pair.hoyolab.y - y;
    const px = cx[0] * hx + cx[1] * hy + cx[2];
    const py = cy[0] * hx + cy[1] * hy + cy[2];
    return Math.hypot(px - pair.dx, py - pair.dy);
  });
  if (median(residuals) > 2) return null;

  // 조회점은 원점이므로 d(p) = [c2x, c2y].
  const dx = cx[2];
  const dy = cy[2];
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
  return { dx, dy };
}

export function inverseDistanceWeighted(near: NearPair[]): FieldOffset | null {
  let wx = 0;
  let wy = 0;
  let total = 0;
  for (const { pair, distance } of near) {
    const w = pair.confidence / (distance * distance + 16);
    if (!Number.isFinite(w) || w <= 0) continue;
    wx += w * pair.dx;
    wy += w * pair.dy;
    total += w;
  }
  if (!Number.isFinite(total) || total <= 0) return null;
  const dx = wx / total;
  const dy = wy / total;
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
  return { dx, dy };
}

export function clampFieldOffset(offset: FieldOffset, maxOffset: number): FieldOffset | null {
  const magnitude = Math.hypot(offset.dx, offset.dy);
  if (!Number.isFinite(magnitude)) return null;
  if (magnitude <= maxOffset) {
    return { dx: offset.dx, dy: offset.dy };
  }
  const scale = maxOffset / magnitude;
  return { dx: offset.dx * scale, dy: offset.dy * scale };
}

export function triangleArea(a: FieldPoint, b: FieldPoint, c: FieldPoint): number {
  return Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) / 2;
}

export function pointInConvexHull(x: number, y: number, points: FieldPoint[]): boolean {
  const hull = convexHull(points);
  if (hull.length < 3) return false;
  let sign = 0;
  for (let i = 0; i < hull.length; i += 1) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    const cross = (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x);
    if (Math.abs(cross) < 1e-9) continue; // 경계 위
    const current = Math.sign(cross);
    if (sign === 0) sign = current;
    else if (current !== sign) return false;
  }
  return true;
}

export function convexHull(points: FieldPoint[]): FieldPoint[] {
  const sorted = [...points]
    .map((p) => ({ x: p.x, y: p.y }))
    .sort((a, b) => a.x - b.x || a.y - b.y);
  if (sorted.length < 3) return sorted;
  const cross = (o: FieldPoint, a: FieldPoint, b: FieldPoint) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: FieldPoint[] = [];
  for (const p of sorted) {
    while (
      lower.length >= 2 &&
      cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0
    ) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: FieldPoint[] = [];
  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    const p = sorted[i];
    while (
      upper.length >= 2 &&
      cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0
    ) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

function det3(m: [number, number, number, number, number, number, number, number, number]): number {
  return (
    m[0] * (m[4] * m[8] - m[5] * m[7]) -
    m[1] * (m[3] * m[8] - m[5] * m[6]) +
    m[2] * (m[3] * m[7] - m[4] * m[6])
  );
}

function inverse3(
  m: [number, number, number, number, number, number, number, number, number],
  det: number,
): [number, number, number, number, number, number, number, number, number] | null {
  const inv: [number, number, number, number, number, number, number, number, number] = [
    (m[4] * m[8] - m[5] * m[7]) / det,
    (m[2] * m[7] - m[1] * m[8]) / det,
    (m[1] * m[5] - m[2] * m[4]) / det,
    (m[5] * m[6] - m[3] * m[8]) / det,
    (m[0] * m[8] - m[2] * m[6]) / det,
    (m[2] * m[3] - m[0] * m[5]) / det,
    (m[3] * m[7] - m[4] * m[6]) / det,
    (m[1] * m[6] - m[0] * m[7]) / det,
    (m[0] * m[4] - m[1] * m[3]) / det,
  ];
  return inv.every((n) => Number.isFinite(n)) ? inv : null;
}

function mul3(
  m: [number, number, number, number, number, number, number, number, number],
  v: [number, number, number],
): [number, number, number] | null {
  const out: [number, number, number] = [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
  return out.every((n) => Number.isFinite(n)) ? out : null;
}

function frobenius3(
  m: [number, number, number, number, number, number, number, number, number],
): number {
  let sum = 0;
  for (const n of m) sum += n * n;
  return Math.sqrt(sum);
}

export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}
