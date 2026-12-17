// Direct coverage for the geometric field math split out of map-calibration.
import { describe, expect, it } from 'vitest';
import {
  clampFieldOffset,
  convexHull,
  fitLocalAffine,
  inverseDistanceWeighted,
  median,
  pointInConvexHull,
  triangleArea,
} from '../../electron/map/calibration-field-math';

describe('calibration field math', () => {
  it('clamps offsets beyond the configured radius', () => {
    expect(clampFieldOffset({ dx: 3, dy: 4 }, 12)).toEqual({ dx: 3, dy: 4 });
    const clamped = clampFieldOffset({ dx: 30, dy: 40 }, 12);
    expect(clamped).not.toBeNull();
    if (!clamped) return;
    expect(Math.hypot(clamped.dx, clamped.dy)).toBeCloseTo(12);
  });

  it('computes hull, containment, triangle area and median deterministically', () => {
    const points = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }, { x: 5, y: 5 }];
    expect(convexHull(points)).toHaveLength(4);
    expect(pointInConvexHull(5, 5, points)).toBe(true);
    expect(pointInConvexHull(20, 20, points)).toBe(false);
    expect(triangleArea({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 })).toBe(50);
    expect(median([9, 1, 5, 3])).toBe(4);
  });

  it('fits a constant affine offset and falls back to IDW', () => {
    const pairs = [
      { pair: { hoyolab: { x: 0, y: 0 }, dx: 2, dy: 1, confidence: 1 }, distance: 1 },
      { pair: { hoyolab: { x: 100, y: 0 }, dx: 2, dy: 1, confidence: 1 }, distance: 2 },
      { pair: { hoyolab: { x: 0, y: 100 }, dx: 2, dy: 1, confidence: 1 }, distance: 3 },
      { pair: { hoyolab: { x: 100, y: 100 }, dx: 2, dy: 1, confidence: 1 }, distance: 4 },
    ];
    const fit = fitLocalAffine(pairs, 50, 50);
    expect(fit).not.toBeNull();
    if (!fit) return;
    expect(fit.dx).toBeCloseTo(2);
    expect(fit.dy).toBeCloseTo(1);
    const idw = inverseDistanceWeighted(pairs);
    expect(idw?.dx).toBeCloseTo(2);
  });
});
