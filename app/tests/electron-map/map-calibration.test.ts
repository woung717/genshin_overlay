// 계획 12.2: 지도 아이콘 페어링/국소 보정 필드 순수 함수 단위 테스트.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  AMBIGUITY_MARGIN,
  FIELD_MAX_OFFSET,
  FIELD_MIN_TRIANGLE_AREA,
  ICON_MAX_PER_FRAME,
  KIND_LABELS,
  MAX_PAIR_DISTANCE_ATLAS,
  MIN_PAIR_CONFIDENCE,
  STRUCTURE_LABEL_IDS,
  buildField,
  capturePointAtlas,
  isCollectibleLabel,
  pairIcons,
  syntheticPointId,
} from '../../electron/map/map-calibration';
import type {
  Affine6,
  AtlasPoint,
  IconPair,
  MapIcon,
  MarkerPoint,
} from '../../electron/map/map-calibration';

const IDENTITY: Affine6 = [1, 0, 0, 0, 1, 0];

function marker(
  pointId: number,
  labelId: number,
  x: number,
  y: number,
  floorId: number | null = null,
): MarkerPoint {
  return { point_id: pointId, label_id: labelId, x, y, floor_id: floorId };
}

function icon(kind: MapIcon['kind'], x: number, y: number, confidence = 0.9): MapIcon {
  return { kind, x, y, confidence };
}

function fieldPair(hx: number, hy: number, dx: number, dy: number, confidence = 0.9) {
  return {
    hoyolab: { x: hx, y: hy },
    game: { x: hx + dx, y: hy + dy },
    confidence,
  };
}

function closePoint(actual: AtlasPoint | null, expected: { x: number; y: number }, digits = 6) {
  expect(actual).not.toBeNull();
  if (!actual) throw new Error('atlas point missing');
  expect(actual.x).toBeCloseTo(expected.x, digits);
  expect(actual.y).toBeCloseTo(expected.y, digits);
}

function closeOffset(actual: { dx: number; dy: number } | null, expected: { dx: number; dy: number }, digits = 6) {
  expect(actual).not.toBeNull();
  if (!actual) throw new Error('offset missing');
  expect(actual.dx).toBeCloseTo(expected.dx, digits);
  expect(actual.dy).toBeCloseTo(expected.dy, digits);
}

function expectOffset(offset: { dx: number; dy: number } | null, message = 'field offset missing'): { dx: number; dy: number } {
  expect(offset).not.toBeNull();
  if (!offset) throw new Error(message);
  return offset;
}

function pairForPoint(pairs: IconPair[], pointId: number): IconPair {
  const pair = pairs.find((candidate) => candidate.pointId === pointId);
  expect(pair, `pair for point ${pointId}`).toBeDefined();
  if (!pair) throw new Error(`pair for point ${pointId} missing`);
  return pair;
}

describe('capturePointAtlas', () => {
  it('아핀 변환을 적용한다', () => {
    closePoint(capturePointAtlas([2, 0, 10, 0, 3, 20], 4, 5), { x: 18, y: 35 });
    expect(capturePointAtlas(IDENTITY, 123.5, -7.25)).toEqual({ x: 123.5, y: -7.25 });
  });

  it('비정상 입력은 null로 폴백한다', () => {
    expect(capturePointAtlas(IDENTITY, Number.NaN, 0)).toBeNull();
    expect(capturePointAtlas(IDENTITY, 0, Number.POSITIVE_INFINITY)).toBeNull();
    expect(capturePointAtlas([1, 0, Number.NaN, 0, 1, 0], 0, 0)).toBeNull();
  });
});

describe('라벨 분류', () => {
  it('KIND_LABELS/STRUCTURE_LABEL_IDS가 계획과 일치한다', () => {
    expect(KIND_LABELS).toEqual({
      waypoint: [3],
      statue: [2],
      domain: [154],
      stronghold: [518],
      palace: [830],
      seal: [835],
    });
    expect(Array.from(STRUCTURE_LABEL_IDS).sort((a, b) => a - b)).toEqual([2, 3, 154, 518, 830, 835]);
  });

  it('구조물 라벨만 수집품이 아니다', () => {
    for (const label of [2, 3, 154, 518, 830, 835]) {
      expect(isCollectibleLabel(label)).toBe(false);
    }
    for (const label of [17, 46, 107, 999]) {
      expect(isCollectibleLabel(label)).toBe(true);
    }
  });
});

describe('pairIcons', () => {
  it('같은 kind/label의 가까운 점과 1:1 매칭한다', () => {
    const pairs = pairIcons(
      [icon('waypoint', 100, 100, 0.91), icon('waypoint', 200, 200, 0.86)],
      IDENTITY,
      null,
      [marker(1, 3, 101, 100), marker(2, 3, 201, 200)],
    );
    expect(pairs).toHaveLength(2);
    const first = pairForPoint(pairs, 1);
    expect(first.kind).toBe('waypoint');
    expect(first.hoyolab).toEqual({ x: 101, y: 100 });
    expect(first.game).toEqual({ x: 100, y: 100 });
    expect(first.confidence).toBe(0.91);
    expect(first.distance).toBeCloseTo(1);
    expect(pairForPoint(pairs, 2).confidence).toBe(0.86);
  });

  it('같은 point를 두 아이콘이 재사용하지 않는다', () => {
    const pairs = pairIcons(
      [icon('waypoint', 100.2, 100), icon('waypoint', 100.6, 100)],
      IDENTITY,
      null,
      [marker(1, 3, 100, 100)],
    );
    expect(pairs).toHaveLength(1);
    expect(pairs[0].pointId).toBe(1);
  });

  it('실측 도시 동쪽 4.5 atlas px 오프셋도 페어링하고 confidence는 검출 품질을 유지한다', () => {
    const pairs = pairIcons(
      [icon('waypoint', 104.5, 100, 0.93)],
      IDENTITY,
      null,
      [marker(100674, 3, 100, 100)],
    );
    expect(pairs).toHaveLength(1);
    expect(pairs[0].distance).toBeCloseTo(4.5);
    // 거리로 confidence를 깎으면 1 - 4.5/12 = 0.625가 되어 필드 gate를 통과하지 못한다.
    expect(pairs[0].confidence).toBe(0.93);
    expect(pairs[0].game).toEqual({ x: 104.5, y: 100 });
  });

  it(`${MAX_PAIR_DISTANCE_ATLAS} px 밖은 거부하고 경계는 허용한다`, () => {
    expect(pairIcons([icon('waypoint', 100 + 12.1, 100)], IDENTITY, null, [marker(1, 3, 100, 100)])).toHaveLength(0);
    expect(pairIcons([icon('waypoint', 100 + 12, 100)], IDENTITY, null, [marker(1, 3, 100, 100)])).toHaveLength(1);
  });

  it('가장 가까운 두 후보가 2 px 이내로 경합하면 모호성 거부한다', () => {
    const pairs = pairIcons(
      [icon('waypoint', 100.3, 100)],
      IDENTITY,
      null,
      [marker(1, 3, 100, 100), marker(2, 3, 101, 100)],
    );
    expect(pairs).toHaveLength(0);
  });

  it('모호한 아이콘은 버리면서 같은 프레임의 명확한 아이콘은 페어링한다', () => {
    const pairs = pairIcons(
      [icon('waypoint', 100.3, 100), icon('statue', 300, 300)],
      IDENTITY,
      null,
      [marker(1, 3, 100, 100), marker(2, 3, 101, 100), marker(3, 2, 300, 300)],
    );
    expect(pairs.map((pair) => pair.pointId)).toEqual([3]);
  });

  it('모호성 경계(정확히 2 px 차이)는 더 가까운 선택한다', () => {
    const pairs = pairIcons(
      [icon('waypoint', 100, 100)],
      IDENTITY,
      null,
      [marker(1, 3, 100, 100), marker(2, 3, 102, 100)],
    );
    expect(pairs).toHaveLength(1);
    expect(pairs[0].pointId).toBe(1);
    expect(AMBIGUITY_MARGIN).toBe(2);
  });

  it('서로 다른 kind는 매칭하지 않는다', () => {
    expect(pairIcons([icon('statue', 100, 100)], IDENTITY, null, [marker(1, 3, 100, 100)])).toHaveLength(0);
    expect(pairIcons([icon('waypoint', 100, 100)], IDENTITY, null, [marker(1, 2, 100, 100)])).toHaveLength(0);
  });

  it('저신뢰 아이콘은 페어링하지 않는다', () => {
    expect(pairIcons([icon('waypoint', 100, 100, MIN_PAIR_CONFIDENCE - 0.01)], IDENTITY, null, [marker(1, 3, 100, 100)])).toHaveLength(0);
    expect(pairIcons([icon('waypoint', 100, 100, MIN_PAIR_CONFIDENCE)], IDENTITY, null, [marker(1, 3, 100, 100)])).toHaveLength(1);
  });

  it('floor가 다르면 매칭하지 않고 같은 floor만 매칭한다', () => {
    expect(pairIcons([icon('waypoint', 100, 100)], IDENTITY, 334, [marker(1, 3, 100, 100, null)])).toHaveLength(0);
    expect(pairIcons([icon('waypoint', 100, 100)], IDENTITY, 334, [marker(1, 3, 100, 100, 335)])).toHaveLength(0);
    expect(pairIcons([icon('waypoint', 100, 100)], IDENTITY, 334, [marker(1, 3, 100, 100, 334)])).toHaveLength(1);
    expect(pairIcons([icon('waypoint', 100, 100)], IDENTITY, null, [marker(1, 3, 100, 100, 334)])).toHaveLength(0);
  });

  it(`${ICON_MAX_PER_FRAME}개를 넘는 프레임은 통째로 버린다`, () => {
    const icons = Array.from({ length: ICON_MAX_PER_FRAME + 1 }, (_, i) => icon('waypoint', i, 0));
    const candidates = Array.from({ length: ICON_MAX_PER_FRAME + 1 }, (_, i) => marker(i + 1, 3, i, 0));
    expect(pairIcons(icons, IDENTITY, null, candidates)).toHaveLength(0);
  });

  it('실제 atlas 아핀에서 캡처 좌표를 atlas로 변환해 매칭한다', () => {
    const affine: Affine6 = [0.11375, -0.000036, 8168.467, 0.000036, 0.11375, 4400.947];
    const atlas = capturePointAtlas(affine, 1200, 900);
    expect(atlas).not.toBeNull();
    if (!atlas) throw new Error('atlas projection missing');
    const pairs = pairIcons(
      [icon('waypoint', 1200, 900, 0.95)],
      affine,
      null,
      [marker(42, 3, atlas.x + 4.5, atlas.y)],
    );
    expect(pairs).toHaveLength(1);
    expect(pairs[0].distance).toBeCloseTo(4.5);
  });
});

describe('syntheticPointId', () => {
  it('같은 atlas 좌표에서 안정적인 음수 정수를 만든다', () => {
    const id = syntheticPointId('statue', 8366.4, 4542.2);
    expect(id).toBeLessThan(0);
    expect(Number.isInteger(id)).toBe(true);
    expect(syntheticPointId('statue', 8366.4, 4542.2)).toBe(id);
    expect(syntheticPointId('statue', 8366.3, 4542.1)).toBe(id);
    expect(syntheticPointId('statue', 9000, 4542.2)).not.toBe(id);
  });

  it('kind별로 ID 구간이 분리되어 충돌하지 않는다', () => {
    const kinds: MapIcon['kind'][] = ['waypoint', 'statue', 'domain', 'stronghold', 'palace', 'seal'];
    const ids = kinds.map((kind) => syntheticPointId(kind, 8366, 4542));
    expect(new Set(ids).size).toBe(kinds.length);
    for (const id of ids) expect(id).toBeLessThan(0);
  });
});

describe('buildField', () => {
  const FIELD_ORIGIN = 1000;
  it('3개 비공선 페어로 합성 아핀 오프셋 필드를 정확히 복원한다', () => {
    // d(h) = (3 + 0.002*(hx-1000), -2 + 0.001*(hy-1000))
    const offset = (hx: number, hy: number) => ({
      dx: 3 + 0.002 * (hx - FIELD_ORIGIN),
      dy: -2 + 0.001 * (hy - FIELD_ORIGIN),
    });
    const anchors = [
      [1000, 1000],
      [1400, 1000],
      [1000, 1400],
      [1400, 1400],
    ];
    const pairs: IconPair[] = anchors.map(([hx, hy], i) => {
      const d = offset(hx, hy);
      return {
        pointId: i + 1,
        kind: 'waypoint',
        hoyolab: { x: hx, y: hy },
        game: { x: hx + d.dx, y: hy + d.dy },
        confidence: 0.92,
        distance: 0,
      };
    });
    const field = buildField(pairs);
    const query = { x: 1200, y: 1200 };
    const expected = offset(query.x, query.y);
    const actual = field.offsetAt(query.x, query.y);
    closeOffset(actual, expected);
    expect(field.stats()).toMatchObject({ pairs: 4, mode: 'affine' });
    expect(field.stats().coverage).toBe(1);
  });

  it('일직선 페어는 IDW로 폴백한다', () => {
    const field = buildField([
      fieldPair(1000, 1000, 2, 1),
      fieldPair(1100, 1000, 4, 2),
      fieldPair(1200, 1000, 6, 3),
    ]);
    // 선형 필드라 대칭 위치의 IDW는 정확히 같은 값을 낸다.
    closeOffset(field.offsetAt(1100, 1050), { dx: 4, dy: 2 });
    expect(field.stats().mode).toBe('idw');
    expect(field.stats().coverage).toBeGreaterThan(0);
  });

  it('페어가 3개 미만이면 보정하지 않는다', () => {
    const field = buildField([
      fieldPair(1000, 1000, 2, 0),
      fieldPair(1100, 1000, 2, 0),
    ]);
    expect(field.offsetAt(1050, 1000)).toBeNull();
    expect(field.stats()).toEqual({ pairs: 2, mode: null, coverage: 0 });
  });

  it('커버리지 밖에서는 외삽하지 않는다', () => {
    const field = buildField([
      fieldPair(1000, 1000, 3, 0),
      fieldPair(1060, 1000, 3, 0),
      fieldPair(1000, 1060, 3, 0),
    ]);
    // 세 페어 모두 R=384 안이지만 볼록 껍질 밖이고 최근접 거리 >=128이다.
    const before = field.stats();
    expect(field.offsetAt(1200, 1200)).toBeNull();
    expect(field.stats()).toEqual(before);
  });

  it('최근접 페어가 128 px 안이면 볼록 껍질 밖도 보정한다', () => {
    const field = buildField([
      fieldPair(1000, 1000, 3, 0),
      fieldPair(1060, 1000, 3, 0),
      fieldPair(1000, 1060, 3, 0),
    ]);
    const d = expectOffset(field.offsetAt(1000, 1150));
    expect(d.dx).toBeCloseTo(3);
    expect(field.stats().coverage).toBeGreaterThan(0);
  });

  it('MAX_OFFSET 12 px로 clamp한다', () => {
    const field = buildField([
      fieldPair(1000, 1000, 30, 0),
      fieldPair(1100, 1000, 30, 0),
      fieldPair(1000, 1100, 30, 0),
    ]);
    const d = expectOffset(field.offsetAt(1030, 1030));
    expect(Math.hypot(d.dx, d.dy)).toBeCloseTo(FIELD_MAX_OFFSET);
    expect(d.dx).toBeCloseTo(FIELD_MAX_OFFSET);
    expect(d.dy).toBeCloseTo(0);
  });

  it('confidence 0.8 미만 페어는 필드에서 제외한다', () => {
    const field = buildField([
      fieldPair(1000, 1000, 2, 0, 0.9),
      fieldPair(1100, 1000, 2, 0, 0.9),
      fieldPair(1000, 1100, 2, 0, 0.79),
    ]);
    expect(field.stats().pairs).toBe(2);
    expect(field.offsetAt(1030, 1030)).toBeNull();
  });

  it('잔차 중앙값이 2 px를 넘으면 아핀 대신 IDW로 폴백한다', () => {
    // 네 모서리 중 한 곳만 큰 오프셋 → 아핀 잔차 중앙값 > 2.
    const field = buildField([
      fieldPair(1000, 1000, 0, 0),
      fieldPair(1400, 1000, 0, 0),
      fieldPair(1400, 1400, 0, 0),
      fieldPair(1000, 1400, 10, 10),
    ]);
    const d = field.offsetAt(1200, 1200);
    expect(d).not.toBeNull();
    expect(field.stats().mode).toBe('idw');
  });

  it('거의 일직선이라 삼각형 면적이 부족하면 IDW로 폴백한다', () => {
    // 밑변 384, 높이 0.2 → 면적 38.4 < 64.
    const field = buildField([
      fieldPair(1000, 1000, 2, 0),
      fieldPair(1384, 1000, 2, 0),
      fieldPair(1380, 1000.2, 2, 0),
    ]);
    const d = expectOffset(field.offsetAt(1192, 1000));
    expect(d.dx).toBeCloseTo(2);
    expect(field.stats().mode).toBe('idw');
    expect(FIELD_MIN_TRIANGLE_AREA).toBe(64);
  });

  it('삼각형 면적은 충분해도 조건수가 1e6을 넘으면 IDW로 폴백한다', () => {
    // 밑변 384, 높이 0.4 → 면적 76.8(>=64)이지만 아핀 정규방정식은 불안정하다.
    const field = buildField([
      fieldPair(808, 1000, 2, 0),
      fieldPair(1192, 1000, 4, 0),
      fieldPair(1191, 1000.4, 6, 0),
    ]);
    const before = field.stats();
    const d = expectOffset(field.offsetAt(1000, 1000));
    expect(d.dx).toBeCloseTo(4, 1);
    expect(field.stats()).toEqual(before);
  });

  it('IDW는 confidence 가중 평균을 쓴다', () => {
    // 일직선 페어라 IDW가 강제된다. 같은 거리의 두 페어(오프셋 5/10)에
    // confidence 1/0.8을 주면 가중 평균이 단순 평균과 달라진다.
    const field = buildField([
      fieldPair(800, 1000, 0, 0, 1),
      fieldPair(900, 1000, 5, 0, 1),
      fieldPair(1100, 1000, 10, 0, 0.8),
    ]);
    const d = expectOffset(field.offsetAt(1000, 1000));
    expect(field.stats().mode).toBe('idw');
    const w1 = 1 / (200 * 200 + 16);
    const w2 = 1 / (100 * 100 + 16);
    const w3 = 0.8 / (100 * 100 + 16);
    const expected = (5 * w2 + 10 * w3) / (w1 + w2 + w3);
    expect(d.dx).toBeCloseTo(expected, 5);
    expect(d.dx).not.toBeCloseTo(5, 1);
  });

  it('비정상 좌표/confidence 페어는 무시한다', () => {
    const field = buildField([
      fieldPair(1000, 1000, 2, 0),
      fieldPair(1100, 1000, 2, 0),
      fieldPair(1000, Number.NaN as unknown as number, 2, 0),
    ]);
    expect(field.stats().pairs).toBe(2);
    expect(field.offsetAt(1030, 1000)).toBeNull();
  });

  it('필드 통계는 마지막 조회와 무관하게 안정적이다', () => {
    const field = buildField([
      fieldPair(1000, 1000, 2, 0),
      fieldPair(1100, 1000, 4, 0),
      fieldPair(1000, 1100, 2, 0),
    ]);
    const before = field.stats();
    expect(before).toEqual({ pairs: 3, mode: 'affine', coverage: 1 });
    expect(field.offsetAt(1030, 1030)).not.toBeNull();
    expect(field.stats()).toEqual(before);
    expect(field.offsetAt(3000, 3000)).toBeNull();
    expect(field.stats()).toEqual(before);
  });
});

// 계획 12.3: 실제 클린 캡처(map_open.png)에서 검출한 아이콘과 수동 측정한
// truth affine을 고정 픽스처로 사용한다. 엔진 템플릿/앵커가 바뀌면 이 거리가
// 커지므로 검출 회귀를 순수 로직 수준에서 감지할 수 있다.
describe('실측 clean 캡처 ground truth', () => {
  const truth = JSON.parse(
    readFileSync(new URL('../fixtures/map-icon-truth.json', import.meta.url), 'utf8'),
  ) as {
    map_id: number;
    floor_id: number | null;
    affine: Affine6;
    icons: Array<MapIcon & { expected_point_id: number; expected_distance: number }>;
    points: Array<{ point_id: number; label_id: number; x: number; y: number; floor_id: number | null }>;
  };

  function measuredPairs() {
    return pairIcons(truth.icons, truth.affine, truth.floor_id, truth.points);
  }

  it('검출 아이콘을 같은 종류 HoYoLAB 점과 1:1 페어링한다', () => {
    const pairs = measuredPairs();
    expect(pairs).toHaveLength(truth.icons.length);
    const byPoint = new Map(pairs.map((pair) => [pair.pointId, pair]));
    for (const icon of truth.icons) {
      const pair = byPoint.get(icon.expected_point_id);
      expect(pair, `point ${icon.expected_point_id}`).toBeDefined();
      if (!pair) throw new Error(`point ${icon.expected_point_id} pair missing`);
      expect(pair.kind).toBe(icon.kind);
      expect(pair.distance).toBeCloseTo(icon.expected_distance, 2);
      expect(pair.distance).toBeLessThanOrEqual(MAX_PAIR_DISTANCE_ATLAS);
    }
  });

  it('실측 페어로 coverage 안에서 12px 이하 국소 보정 필드를 만든다', () => {
    const pairs = measuredPairs();
    const field = buildField(pairs);
    const cx = pairs.reduce((sum, pair) => sum + pair.hoyolab.x, 0) / pairs.length;
    const cy = pairs.reduce((sum, pair) => sum + pair.hoyolab.y, 0) / pairs.length;
    const offset = expectOffset(field.offsetAt(cx, cy));
    expect(Math.hypot(offset.dx, offset.dy)).toBeLessThanOrEqual(FIELD_MAX_OFFSET);
    expect(field.stats().mode).toBe('affine');
    expect(field.stats().coverage).toBe(1);
  });
});
