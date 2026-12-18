// 지도 아이콘 캘리브레이션 순수 함수.
//
// 게임 캡처에서 검출한 네이티브 아이콘(핀 끝/신상 받침)을 같은 종류의
// HoYoLAB 점과 1:1 페어링하고, 그 오프셋을 atlas 공간의 국소 필드로 보간한다.
// Electron/DB에 의존하지 않으므로 단위 테스트에서 그대로 사용할 수 있다.

import { clampFieldOffset, fitLocalAffine, inverseDistanceWeighted, median, pointInConvexHull, triangleArea, type FieldPoint, type FieldPair, type FieldOffset, type NearPair } from './calibration-field-math';

import type { MapIcon, MapIconKind } from '../data/protocol/protocol-messages';
import { MAP_ICON_KIND_LIST } from '../data/protocol/protocol-constants';
export type { MapIcon, MapIconKind };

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

const KIND_ORDER: readonly MapIconKind[] = MAP_ICON_KIND_LIST;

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
  floorId: number | null,
  candidates: MarkerPoint[],
): IconPair[] {
  if (icons.length === 0) return [];
  // 오탐 폭주 프레임은 통째로 버린다(계획 5.7).
  if (icons.length > ICON_MAX_PER_FRAME) return [];
  if (candidates.length === 0) return [];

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
      near[1].distance - near[0].distance < AMBIGUITY_MARGIN
    ) {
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

/** 유효한 페어만 걸러 hoyolab 기준 game 오프셋(dx/dy)과 confidence를 계산한다. */
function collectValidFieldPairs(
  pairs: Array<Pick<IconPair, 'hoyolab' | 'game' | 'confidence'>>,
): FieldPair[] {
  const valid: FieldPair[] = [];
  for (const pair of pairs) {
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
  return valid;
}

function nearestFieldPairs(valid: FieldPair[], x: number, y: number): NearPair[] {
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
  return near;
}

function fitFieldOffset(
  selected: NearPair[],
  x: number,
  y: number,
): { offset: CalibrationOffset; mode: 'affine' | 'idw' } | null {
  const area = triangleArea(
    selected[0].pair.hoyolab,
    selected[1].pair.hoyolab,
    selected[2].pair.hoyolab,
  );
  if (area >= FIELD_MIN_TRIANGLE_AREA) {
    const affine = fitLocalAffine(selected, x, y);
    if (affine) return { offset: affine, mode: 'affine' };
  }
  const idw = inverseDistanceWeighted(selected);
  return idw ? { offset: idw, mode: 'idw' } : null;
}

interface ResolvedFieldOffset {
  offset: CalibrationOffset;
  mode: 'affine' | 'idw';
  coverage: number;
}

function resolveFieldOffset(valid: FieldPair[], x: number, y: number): ResolvedFieldOffset | null {
  if (valid.length < FIELD_K_MIN || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  const selected = nearestFieldPairs(valid, x, y).slice(0, FIELD_K_MAX);
  if (selected.length < FIELD_K_MIN) return null;
  const inside = pointInConvexHull(x, y, selected.map((pair) => pair.pair.hoyolab));
  const nearest = selected[0].distance;
  if (!inside && nearest >= FIELD_NEAR_COVERAGE) return null;
  const coverage = inside ? 1 : Math.max(0, 1 - nearest / FIELD_NEAR_COVERAGE);
  const fitted = fitFieldOffset(selected, x, y);
  if (!fitted) return null;
  const offset = clampFieldOffset(fitted.offset, FIELD_MAX_OFFSET);
  if (!offset) return null;
  return { offset, mode: fitted.mode, coverage };
}

function fieldLevelStats(valid: FieldPair[]): { pairs: number; mode: 'affine' | 'idw' | null; coverage: number } {
  if (!valid.length) return { pairs: 0, mode: null, coverage: 0 };
  const centerX = valid.reduce((sum, pair) => sum + pair.hoyolab.x, 0) / valid.length;
  const centerY = valid.reduce((sum, pair) => sum + pair.hoyolab.y, 0) / valid.length;
  const resolved = resolveFieldOffset(valid, centerX, centerY);
  return {
    pairs: valid.length,
    mode: resolved?.mode ?? null,
    coverage: resolved?.coverage ?? 0,
  };
}

/**
 * 계획 7.2: 최근접 K개 페어로 국소 아핀을 피팅하고, 공선/불안정/잔차가 크면
 * IDW로 폴백한다. 커버리지 밖에서는 null(외삽 금지), 결과는 12 px로 clamp.
 */
export function buildField(
  pairs: Array<Pick<IconPair, 'hoyolab' | 'game' | 'confidence'>>,
): CalibrationField {
  const valid = collectValidFieldPairs(pairs);
  const summary = fieldLevelStats(valid);
  return {
    offsetAt(x: number, y: number): CalibrationOffset | null {
      return resolveFieldOffset(valid, x, y)?.offset ?? null;
    },
    stats(): { pairs: number; mode: 'affine' | 'idw' | null; coverage: number } {
      return { ...summary };
    },
  };
}
