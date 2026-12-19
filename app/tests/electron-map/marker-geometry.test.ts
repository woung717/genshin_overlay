import { describe, expect, it } from 'vitest';
import {
  markerHitBox,
  markerHitTargets,
  nearestMarkerIndexAtPoint,
  pointInsideMarkerHitBox,
} from '../../electron/map/marker-geometry';
import { markerMetrics, minimapMarkerMetrics } from '../../electron/map/marker-sizing';

const mapMarker = (over: Partial<{ map_id: number; point_id: number; label_id: number; x: number; y: number }> = {}) => ({
  map_id: 2, point_id: 1, label_id: 4, x: 100, y: 100, ...over,
});

describe('shared marker hit geometry', () => {
  it('applies map pin anchor dy for shrine/statue pins and not for collectibles', () => {
    const metrics = markerMetrics(1, 1);
    const pin = mapMarker({ label_id: 2, x: 200, y: 80 });
    expect(markerHitBox(pin, { minimap: false, markerSize: 1, zoomScale: 1 })).toEqual({
      x: 200,
      y: 80 - metrics.radius,
      half: metrics.hitHalf,
    });
    expect(markerHitBox({ ...pin, label_id: 3 }, { minimap: false, markerSize: 1, zoomScale: 1 }).y).toBe(80 - metrics.radius);
    expect(markerHitBox({ ...pin, label_id: 4 }, { minimap: false, markerSize: 1, zoomScale: 1 })).toEqual({
      x: 200, y: 80, half: metrics.hitHalf,
    });
    const zoomed = markerMetrics(1.4, 1.5);
    expect(markerHitBox(pin, { minimap: false, markerSize: 1.4, zoomScale: 1.5 })).toEqual({
      x: 200, y: 80 - zoomed.radius, half: zoomed.hitHalf,
    });
  });

  it('applies minimap shift without pin anchor dy and uses minimap metrics', () => {
    const pin = mapMarker({ label_id: 2, x: 100, y: 50 });
    const half = minimapMarkerMetrics(1).hitHalf;
    expect(markerHitBox(pin, { minimap: true, markerSize: 1, shift: { x: 8, y: -6 } })).toEqual({
      x: 108, y: 44, half,
    });
    // 지도 모드 zoomScale/shift는 미니맵에 영향을 주지 않는다.
    expect(markerHitBox(pin, { minimap: true, markerSize: 1, zoomScale: 3, shift: { x: 8, y: -6 } }).half).toBe(half);
  });

  it('tests points inside the inclusive square with finite checks', () => {
    const box = { x: 100, y: 100, half: 14 };
    expect(pointInsideMarkerHitBox(box, { x: 100, y: 100 })).toBe(true);
    expect(pointInsideMarkerHitBox(box, { x: 114, y: 86 })).toBe(true);
    expect(pointInsideMarkerHitBox(box, { x: 114.01, y: 100 })).toBe(false);
    expect(pointInsideMarkerHitBox(box, { x: Number.NaN, y: 100 })).toBe(false);
    expect(pointInsideMarkerHitBox({ x: Number.POSITIVE_INFINITY, y: 100, half: 14 }, { x: 100, y: 100 })).toBe(false);
  });

  it('selects the nearest visible overlapping map marker with deterministic ties', () => {
    const pin = mapMarker({ point_id: 1, label_id: 2, x: 200, y: 80 }); // center y 67.5
    const item = mapMarker({ point_id: 2, label_id: 4, x: 200, y: 68 });
    const options = { minimap: false, markerSize: 1, zoomScale: 1 };
    expect(nearestMarkerIndexAtPoint([pin, item], options, { x: 200, y: 67.5 })).toBe(0);
    expect(nearestMarkerIndexAtPoint([pin, item], options, { x: 200, y: 68 })).toBe(1);
    expect(nearestMarkerIndexAtPoint([pin, item], options, { x: 500, y: 500 })).toBe(-1);
    // 동률이면 먼저 나온 후보, fallback이 있으면 fallback 우선.
    const left = mapMarker({ point_id: 3, label_id: 4, x: 100, y: 100 });
    const right = mapMarker({ point_id: 4, label_id: 4, x: 120, y: 100 });
    expect(nearestMarkerIndexAtPoint([left, right], options, { x: 110, y: 100 })).toBe(0);
    expect(nearestMarkerIndexAtPoint([left, right], options, { x: 110, y: 100 }, undefined, 1)).toBe(1);
    expect(nearestMarkerIndexAtPoint([left, right], options, { x: Number.NaN, y: 100 })).toBe(-1);
  });

  it('builds visible hit targets with shared shift/visibility rules', () => {
    const a = mapMarker({ point_id: 1, x: 100, y: 100 });
    const b = mapMarker({ point_id: 2, x: 110, y: 100, label_id: 2 });
    const shift = { x: 20, y: -10 };
    const targets = markerHitTargets([a, b], { minimap: true, markerSize: 1, shift }, (m) => m.point_id === 1);
    expect(targets).toHaveLength(2);
    expect(targets[0]).toEqual({ x: 120, y: 90, half: minimapMarkerMetrics(1).hitHalf, visible: true });
    expect(targets[1]).toMatchObject({ x: 130, y: 90, visible: false });
    expect(nearestMarkerIndexAtPoint([a, b], { minimap: true, markerSize: 1, shift }, { x: 130, y: 90 }, (m) => m.point_id === 1)).toBe(0);
  });
});
