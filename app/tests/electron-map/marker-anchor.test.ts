// 계획 8.2/8.4: 핀형 마커(신상/워프)의 렌더 앵커 보정.
import { describe, expect, it } from 'vitest';
import { markerAnchorDy } from '../../electron/map/marker-anchor';
import { markerMetrics } from '../../electron/map/marker-sizing';

describe('markerAnchorDy', () => {
  it('지도 모드에서 신상(2)과 워프(3) 배지를 반지름만큼 올린다', () => {
    expect(markerAnchorDy(2, false, 18)).toBe(-18);
    expect(markerAnchorDy(3, false, 18)).toBe(-18);
  });

  it('수집품과 기타 구조물은 중심 앵커를 유지한다', () => {
    expect(markerAnchorDy(17, false, 18)).toBe(0);
    expect(markerAnchorDy(46, false, 18)).toBe(0);
    expect(markerAnchorDy(154, false, 18)).toBe(0);
  });

  it('미니맵은 기존 중심 앵커를 유지한다', () => {
    expect(markerAnchorDy(2, true, 18)).toBe(0);
    expect(markerAnchorDy(3, true, 18)).toBe(0);
  });

  it('markerMetrics 경계(수동 크기/줌)에서도 -radius를 유지한다', () => {
    for (const manual of [0.6, 1, 1.4, 2]) {
      for (const zoom of [1, 1.001, 1.2, 1.44, 100]) {
        const { radius } = markerMetrics(manual, zoom);
        expect(markerAnchorDy(2, false, radius)).toBe(-radius);
        expect(markerAnchorDy(3, false, radius)).toBe(-radius);
        expect(markerAnchorDy(17, false, radius)).toBe(0);
      }
    }
    const { radius } = markerMetrics(1.4, 1.2);
    expect(radius).toBeGreaterThan(0);
    expect(markerAnchorDy(3, false, radius)).toBe(-radius);
  });

  it('비정상 반지름은 NaN/-0 대신 0으로 폴백한다', () => {
    expect(markerAnchorDy(2, false, Number.NaN)).toBe(0);
    expect(markerAnchorDy(3, false, Number.POSITIVE_INFINITY)).toBe(0);
    expect(markerAnchorDy(2, false, -18)).toBe(0);
    expect(Object.is(markerAnchorDy(2, false, 0), 0)).toBe(true);
  });
});
