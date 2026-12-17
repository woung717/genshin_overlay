import { describe, expect, it } from 'vitest';
import { nearestMarkerAtPoint, type MarkerHitTarget } from '../../electron/map/marker-hit';

const target = (x: number, y: number, half = 14, visible = true): MarkerHitTarget => ({ x, y, half, visible });

describe('미니맵 클릭 대상 선택', () => {
  it('겹친 히트박스에서도 포인터에 가장 가까운 마커를 고른다', () => {
    // A가 포인터 바로 위, B는 오른쪽 아래로 겹쳐 있지만 DOM에서는 B가 나중에 온다.
    const targets = [target(100, 100), target(110, 108)];
    expect(nearestMarkerAtPoint(targets, { x: 100, y: 100 }, 1)).toBe(0);
  });

  it('DOM이 클릭한 요소(fallback)보다 중심이 가까운 마커가 없으면 fallback을 유지한다', () => {
    const targets = [target(100, 100), target(116, 112)];
    expect(nearestMarkerAtPoint(targets, { x: 112, y: 110 }, 1)).toBe(1);
  });

  it('동률이면 DOM이 클릭한 요소를 우선한다', () => {
    const targets = [target(100, 100), target(120, 100)];
    expect(nearestMarkerAtPoint(targets, { x: 110, y: 100 }, 1)).toBe(1);
    expect(nearestMarkerAtPoint(targets, { x: 110, y: 100 }, 0)).toBe(0);
  });

  it('숨겨진 마커(원 밖)는 고르지 않는다', () => {
    const targets = [target(100, 100, 14, false), target(106, 100)];
    expect(nearestMarkerAtPoint(targets, { x: 100, y: 100 }, 0)).toBe(1);
    const onlyHidden = [target(100, 100, 14, false)];
    expect(nearestMarkerAtPoint(onlyHidden, { x: 100, y: 100 }, -1)).toBe(-1);
  });

  it('히트박스 밖 좌표면 후보가 없다', () => {
    const targets = [target(100, 100, 9), target(200, 200, 9)];
    expect(nearestMarkerAtPoint(targets, { x: 130, y: 100 }, 0)).toBe(-1);
  });

  it('fallback이 없거나 잘못된 인덱스여도 가장 가까운 후보를 찾는다', () => {
    const targets = [target(100, 100), target(103, 101)];
    expect(nearestMarkerAtPoint(targets, { x: 102, y: 101 }, -1)).toBe(1);
    expect(nearestMarkerAtPoint(targets, { x: 102, y: 101 }, 99)).toBe(1);
  });

  it('빈 목록·비정상 좌표는 -1', () => {
    expect(nearestMarkerAtPoint([], { x: 0, y: 0 })).toBe(-1);
    expect(nearestMarkerAtPoint([target(0, 0)], { x: Number.NaN, y: 0 })).toBe(-1);
  });
});
