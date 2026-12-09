// 지도 아이콘 캘리브레이션 순수 함수.
//
// 게임 캡처에서 검출한 네이티브 아이콘(핀 끝/신상 받침)을 같은 종류의
// HoYoLAB 점과 1:1 페어링하고, 그 오프셋을 atlas 공간의 국소 필드로 보간한다.
// Electron/DB에 의존하지 않으므로 단위 테스트에서 그대로 사용할 수 있다.

export type MapIconKind = 'waypoint' | 'statue' | 'domain' | 'stronghold' | 'palace' | 'seal';

export interface MapIcon {
  kind: MapIconKind;
  /** 캡처 px 기준 앵커(핀 끝/신상 받침) */
  x: number;
  y: number;
  /** 0..1 */
  confidence: number;
}

export type Affine6 = [number, number, number, number, number, number];

export interface AtlasPoint {
  x: number;
  y: number;
}

export interface MarkerPoint {
  point_id: number;
  label_id: number;
  x: number;
  y: number;
  floor_id: number | null;
}

export interface IconPair {
  pointId: number;
  kind: MapIconKind;
  hoyolab: AtlasPoint;
  game: AtlasPoint;
  /** 검출 품질(icon.confidence). 거리에 따라 깎지 않는다. */
  confidence: number;
  /** HoYoLAB 점과 게임 앵커의 atlas 거리(px). */
  distance: number;
}

export const KIND_LABELS: Record<MapIconKind, number[]> = {
  waypoint: [3],
  statue: [2],
  domain: [154],
  stronghold: [518],
  palace: [830],
  seal: [835],
};

export const STRUCTURE_LABEL_IDS: ReadonlySet<number> = new Set(
  Object.values(KIND_LABELS).flat(),
);

export function isCollectibleLabel(labelId: number): boolean {
  return !STRUCTURE_LABEL_IDS.has(labelId);
}

export const MAX_PAIR_DISTANCE_ATLAS = 12;
export const MIN_PAIR_CONFIDENCE = 0.8;
export const AMBIGUITY_MARGIN = 2;
export const ICON_MAX_PER_FRAME = 20;

const KIND_ORDER: readonly MapIconKind[] = [
  'waypoint',
  'statue',
  'domain',
  'stronghold',
  'palace',
  'seal',
];

/** 캡처 px → atlas. 비정상 입력은 null(마커를 raw 좌표로 유지)로 폴백한다. */
export function capturePointAtlas(
  affine: Affine6,
  x: number,
  y: number,
): AtlasPoint | null {
  if (!Array.isArray(affine) || affine.length !== 6) return null;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  if (!affine.every((n) => Number.isFinite(n))) return null;
  const ax = affine[0] * x + affine[1] * y + affine[2];
  const ay = affine[3] * x + affine[4] * y + affine[5];
  if (!Number.isFinite(ax) || !Number.isFinite(ay)) return null;
  return { x: ax, y: ay };
}

/**
 * 계획 6.4: pair가 없는 게임 구조물 아이콘의 음수 synthetic point_id.
 * 반올림한 atlas 좌표의 안정 해시를 kind별 1,000,000 구간에 넣어
 * 같은 위치/같은 kind에서 프레임마다 같은 ID가 나오게 한다.
 */
export function syntheticPointId(kind: MapIconKind, x: number, y: number): number {
  const index = KIND_ORDER.indexOf(kind);
  const kindIndex = index < 0 ? KIND_ORDER.length : index;
  const rx = Number.isFinite(x) ? Math.round(x) : 0;
  const ry = Number.isFinite(y) ? Math.round(y) : 0;
  return -((kindIndex + 1) * 1_000_000 + (stableHash2(rx, ry) % 1_000_000));
}

function stableHash2(x: number, y: number): number {
  // FNV-1a over the two rounded coordinates. 프로세스/플랫폼 간 동일하다.
  let h = 2166136261 >>> 0;
  for (const n of [x, y]) {
    let v = n | 0;
    for (let i = 0; i < 4; i += 1) {
      h ^= (v >>> (i * 8)) & 0xff;
      h = Math.imul(h, 16777619) >>> 0;
    }
  }
  return h >>> 0;
}

interface IconOnAtlas {
  icon: MapIcon;
  atlas: AtlasPoint;
  confidence: number;
}

interface CandidateOnAtlas {
  index: number;
  candidate: MarkerPoint;
}

interface Match {
  iconIndex: number;
  candidateIndex: number;
  distance: number;
  cost: number;
}

/**
 * 계획 6.2: 같은 kind/label의 HoYoLAB 점과 게임 아이콘을 1:1 그리디 매칭한다.
 * confidence는 검출 품질 그대로 두고, 거리는 별도 필드로 돌려준다. 실측 도시
 * 동쪽 오프셋 4.5 atlas px도 MAX_PAIR_DISTANCE_ATLAS 안이므로 페어링된다.
 */
export function pairIcons(
  icons: MapIcon[],
  affine: Affine6,
  mapId: number | null,
  floorId: number | null,
  candidates: MarkerPoint[],
): IconPair[] {
  void mapId; // 후보는 호출자가 이미 map 단위로 스코프한다.
  if (!Array.isArray(icons) || icons.length === 0) return [];
  // 오탐 폭주 프레임은 통째로 버린다(계획 5.7).
  if (icons.length > ICON_MAX_PER_FRAME) return [];
  if (!Array.isArray(candidates) || candidates.length === 0) return [];

  const usableIcons: IconOnAtlas[] = [];
  for (const icon of icons) {
    if (!icon || !KIND_LABELS[icon.kind]) continue;
    if (!Number.isFinite(icon.confidence) || icon.confidence < MIN_PAIR_CONFIDENCE) continue;
    const atlas = capturePointAtlas(affine, icon.x, icon.y);
    if (!atlas) continue;
    usableIcons.push({
      icon,
      atlas,
      confidence: Math.min(1, Math.max(0, icon.confidence)),
    });
  }
  if (usableIcons.length === 0) return [];

  const usableCandidates: Array<MarkerPoint & { x: number; y: number }> = [];
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (!Number.isFinite(candidate.x) || !Number.isFinite(candidate.y)) continue;
    if (!Number.isFinite(candidate.point_id) || !Number.isFinite(candidate.label_id)) continue;
    // 후보 조회가 이미 map/floor로 스코프되지만, 섞여 들어온 다른 층은 거부한다.
    if (floorId !== null && candidate.floor_id !== floorId) continue;
    if (floorId === null && candidate.floor_id !== null) continue;
    usableCandidates.push(candidate);
  }
  if (usableCandidates.length === 0) return [];

  const byLabel = new Map<number, CandidateOnAtlas[]>();
  usableCandidates.forEach((candidate, index) => {
    const list = byLabel.get(candidate.label_id);
    if (list) list.push({ index, candidate });
    else byLabel.set(candidate.label_id, [{ index, candidate }]);
  });

  const ambiguous = new Set<number>();
  const matches: Match[] = [];
  usableIcons.forEach((icon, iconIndex) => {
    const labels = KIND_LABELS[icon.icon.kind] ?? [];
    const near: Array<{ candidateIndex: number; candidate: MarkerPoint; distance: number }> = [];
    for (const labelId of labels) {
      for (const entry of byLabel.get(labelId) ?? []) {
        const distance = Math.hypot(
          entry.candidate.x - icon.atlas.x,
          entry.candidate.y - icon.atlas.y,
        );
        if (!Number.isFinite(distance)) continue;
        if (distance > MAX_PAIR_DISTANCE_ATLAS) continue;
        near.push({ candidateIndex: entry.index, candidate: entry.candidate, distance });
      }
    }
    if (near.length === 0) return;
    near.sort((a, b) =>
      a.distance - b.distance || a.candidateIndex - b.candidateIndex,
    );
    // 가장 가까운 두 후보가 2 px 이내로 경합하면 매칭을 보류한다.
    if (
      near.length >= 2 &&
      near[1].distance <= MAX_PAIR_DISTANCE_ATLAS &&
      near[1].distance - near[0].distance < AMBIGUITY_MARGIN
    ) {
      ambiguous.add(iconIndex);
      return;
    }
    for (const match of near) {
      matches.push({
        iconIndex,
        candidateIndex: match.candidateIndex,
        distance: match.distance,
        cost: match.distance - icon.confidence * 2,
      });
    }
  });

  matches.sort((a, b) =>
    a.cost - b.cost ||
    a.distance - b.distance ||
    a.iconIndex - b.iconIndex ||
    a.candidateIndex - b.candidateIndex,
  );

  const usedIcons = new Set<number>();
  const usedPoints = new Set<number>();
  const pairs: IconPair[] = [];
  for (const match of matches) {
    if (ambiguous.has(match.iconIndex)) continue;
    if (usedIcons.has(match.iconIndex)) continue;
    const icon = usableIcons[match.iconIndex];
    const candidate = usableCandidates[match.candidateIndex];
    if (usedPoints.has(candidate.point_id)) continue;
    usedIcons.add(match.iconIndex);
    usedPoints.add(candidate.point_id);
    pairs.push({
      pointId: candidate.point_id,
      kind: icon.icon.kind,
      hoyolab: { x: candidate.x, y: candidate.y },
      game: { x: icon.atlas.x, y: icon.atlas.y },
      confidence: icon.confidence,
      distance: match.distance,
    });
  }
  return pairs;
}

// ---- 국소 보정 필드 ----

export interface CalibrationOffset {
  dx: number;
  dy: number;
}

export interface CalibrationField {
  /** null이면 보정하지 않는다. */
  offsetAt(x: number, y: number): CalibrationOffset | null;
  /** 디버그/통계 */
  stats(): { pairs: number; mode: 'affine' | 'idw' | null; coverage: number };
}

export const FIELD_RADIUS = 384;
export const FIELD_K_MAX = 6;
export const FIELD_K_MIN = 3;
export const FIELD_MIN_TRIANGLE_AREA = 64;
export const FIELD_MAX_OFFSET = 12;
export const FIELD_MIN_CONFIDENCE = 0.8;
/** 볼록 껍질 밖이어도 최근접 페어가 이 거리 안이면 로컬 보정을 허용한다. */
export const FIELD_NEAR_COVERAGE = 128;

interface FieldPair {
  hoyolab: AtlasPoint;
  dx: number;
  dy: number;
  confidence: number;
}

interface NearPair {
  pair: FieldPair;
  distance: number;
}

/**
 * 계획 7.2: 최근접 K개 페어로 국소 아핀을 피팅하고, 공선/불안정/잔차가 크면
 * IDW로 폴백한다. 커버리지 밖에서는 null(외삽 금지), 결과는 12 px로 clamp.
 */
export function buildField(
  pairs: Array<Pick<IconPair, 'hoyolab' | 'game' | 'confidence'>>,
): CalibrationField {
  const valid: FieldPair[] = [];
  for (const pair of pairs ?? []) {
    if (!pair) continue;
    const { hoyolab, game, confidence } = pair;
    if (!hoyolab || !game) continue;
    if (!Number.isFinite(hoyolab.x) || !Number.isFinite(hoyolab.y)) continue;
    if (!Number.isFinite(game.x) || !Number.isFinite(game.y)) continue;
    if (!Number.isFinite(confidence) || confidence < FIELD_MIN_CONFIDENCE) continue;
    valid.push({
      hoyolab: { x: hoyolab.x, y: hoyolab.y },
      dx: game.x - hoyolab.x,
      dy: game.y - hoyolab.y,
      confidence: Math.min(1, confidence),
    });
  }

  let lastMode: 'affine' | 'idw' | null = null;
  let lastCoverage = 0;

  return {
    offsetAt(x: number, y: number): CalibrationOffset | null {
      lastMode = null;
      lastCoverage = 0;
      if (valid.length < FIELD_K_MIN || !Number.isFinite(x) || !Number.isFinite(y)) {
        return null;
      }

      const near: NearPair[] = [];
      for (const pair of valid) {
        const distance = Math.hypot(pair.hoyolab.x - x, pair.hoyolab.y - y);
        if (!Number.isFinite(distance) || distance > FIELD_RADIUS) continue;
        near.push({ pair, distance });
      }
      near.sort((a, b) =>
        a.distance - b.distance ||
        a.pair.hoyolab.x - b.pair.hoyolab.x ||
        a.pair.hoyolab.y - b.pair.hoyolab.y,
      );
      const selected = near.slice(0, FIELD_K_MAX);
      if (selected.length < FIELD_K_MIN) return null;

      const inside = pointInConvexHull(x, y, selected.map((n) => n.pair.hoyolab));
      const nearest = selected[0].distance;
      if (!inside && nearest >= FIELD_NEAR_COVERAGE) return null;
      lastCoverage = inside ? 1 : Math.max(0, 1 - nearest / FIELD_NEAR_COVERAGE);

      // 가장 가까운 3개가 거의 일직선이면 아핀이 불안정하다.
      const area = triangleArea(
        selected[0].pair.hoyolab,
        selected[1].pair.hoyolab,
        selected[2].pair.hoyolab,
      );
      let offset: CalibrationOffset | null = null;
      if (area >= FIELD_MIN_TRIANGLE_AREA) {
        offset = fitLocalAffine(selected, x, y);
        if (offset) lastMode = 'affine';
      }
      if (!offset) {
        offset = inverseDistanceWeighted(selected);
        if (offset) lastMode = 'idw';
      }
      if (!offset) {
        lastMode = null;
        return null;
      }
      return clampFieldOffset(offset);
    },
    stats(): { pairs: number; mode: 'affine' | 'idw' | null; coverage: number } {
      return { pairs: valid.length, mode: lastMode, coverage: lastCoverage };
    },
  };
}

function fitLocalAffine(near: NearPair[], x: number, y: number): CalibrationOffset | null {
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

function inverseDistanceWeighted(near: NearPair[]): CalibrationOffset | null {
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

function clampFieldOffset(offset: CalibrationOffset): CalibrationOffset | null {
  const magnitude = Math.hypot(offset.dx, offset.dy);
  if (!Number.isFinite(magnitude)) return null;
  if (magnitude <= FIELD_MAX_OFFSET) {
    return { dx: offset.dx, dy: offset.dy };
  }
  const scale = FIELD_MAX_OFFSET / magnitude;
  return { dx: offset.dx * scale, dy: offset.dy * scale };
}

function triangleArea(a: AtlasPoint, b: AtlasPoint, c: AtlasPoint): number {
  return Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) / 2;
}

function pointInConvexHull(x: number, y: number, points: AtlasPoint[]): boolean {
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

function convexHull(points: AtlasPoint[]): AtlasPoint[] {
  const sorted = [...points]
    .map((p) => ({ x: p.x, y: p.y }))
    .sort((a, b) => a.x - b.x || a.y - b.y);
  if (sorted.length < 3) return sorted;
  const cross = (o: AtlasPoint, a: AtlasPoint, b: AtlasPoint) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: AtlasPoint[] = [];
  for (const p of sorted) {
    while (
      lower.length >= 2 &&
      cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0
    ) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: AtlasPoint[] = [];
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

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}
