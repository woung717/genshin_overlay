// 좌표/DPI/회전/비등방 축소가 섞인 프리젠테이션 계산 검증.
// Python(cv2 estimateAffinePartial2D.ravel())과 동일한 배열 순서 [a00,a01,tx,a10,a11,ty] 사용.
import { describe, expect, it } from 'vitest';
import { projectMarkerPx, projectMarkerDip, viewBBox, computeGameScale, type Affine6 } from '../../electron/map/projection';

// 시나리오 A(research 예제): 1920×1080 capture, 2x Retina, capture→atlas = 축소 1/2 + 원점(tx=9820, ty=4410)
const A: Affine6 = [0.5, 0, 9820, 0, 0.5, 4410];

// 시나리오 B: 회전 + 비등방 축소가 섞인 실측형 행렬 (Python ravel 순서)
// X = 0.5·x − 0.1·y + 10000 ; Y = 0.1·x + 0.5·y + 4400  (atlas 기준선형이 아닌 capture→atlas)
const B: Affine6 = [0.5, -0.1, 10000, 0.1, 0.5, 4400];

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('expected projection value');
  return value;
}

describe('marker projection (DPI/Retina/회전, OpenCV affine 순서)', () => {
  it('research의 좌표 예제를 재현한다(atlas → capture px → DIP)', () => {
    expect(computeGameScale(1920, 960)).toBe(2); // 2× Retina
    // capture px = (10303.875-9820)/0.5 = 967.75
    const p = projectMarkerPx({ x: 10303.875, y: 4679.75 }, A)!;
    expect(p.x).toBeCloseTo(967.75, 4);
    expect(p.y).toBeCloseTo(539.5, 4);
    const dip = projectMarkerDip({ x: 10303.875, y: 4679.75 }, A, 2)!;
    expect(dip.x).toBeCloseTo(483.875, 4);
    expect(dip.y).toBeCloseTo(269.75, 4);
  });

  it('회전 행렬에서 역투영↔순투영이 닫힌다', () => {
    // forward: DIP(64,64) → capture(128,128) → X = 0.5·128 − 0.1·128 + 10000 = 10051.2, Y = 0.1·128 + 0.5·128 + 4400 = 4476.8
    const dip = required(projectMarkerDip({ x: 10051.2, y: 4476.8 }, B, 2));
    expect(dip.x).toBeCloseTo(64, 4);
    expect(dip.y).toBeCloseTo(64, 4);
    // px 단위와의 정합성
    const px = required(projectMarkerPx({ x: 10051.2, y: 4476.8 }, B));
    expect(px.x).toBeCloseTo(128, 4);
    expect(px.y).toBeCloseTo(128, 4);
  });

  it('특이 행렬과 극값은 null로 거부된다', () => {
    expect(projectMarkerPx({ x: 1, y: 1 }, [0, 0, 0, 0, 0, 0])).toBeNull();
    expect(projectMarkerDip({ x: 1, y: 1 }, A, 0)).toBeNull();
    expect(projectMarkerDip({ x: NaN, y: 1 }, A, 2)).toBeNull();
  });

  it('viewBBox는 사각형의 네 꼭짓점을 모두 변환한다(회전 상실 방지)', () => {
    const bb = viewBBox({ width: 960, height: 540 }, A, 2, 0); // 캡처 1920×1080
    // 회전 없음: tx..tx+0.5·1920 = 9820..10780, ty..ty+0.5·1080 = 4410..4950
    expect(bb.x0).toBeCloseTo(9820, 1);
    expect(bb.x1).toBeCloseTo(10780, 1);
    expect(bb.y0).toBeCloseTo(4410, 1);
    expect(bb.y1).toBeCloseTo(4950, 1);
  });

  it('회전이 있는 viewBBox는 대각 2점만 쓰면 놓치는 영역을 감싼다', () => {
    const d = { width: 1000, height: 500 };
    // 45° 회전은 진짜 bbox가 대각 2점 계산보다 크다: 중심 기준 회전
    const c = Math.SQRT1_2, s = Math.SQRT1_2;
    // 원점 이동 tx/ty는 사각형 중심에 대칭인 회전을 만들도록 계산
    const affine: Affine6 = [c, -s, 0, s, c, 0];
    const bb4 = viewBBox(d, affine, 1, 0);
    // 변환: (0,0)→(0,0), (1000,0)→(707.1,707.1), (0,500)→(−353.6,353.6), (1000,500)→(353.6,1060.7)
    expect(bb4.x0).toBeCloseTo(-353.55, 1);
    expect(bb4.x1).toBeCloseTo(707.11, 1);
    expect(bb4.y0).toBeCloseTo(0, 1);
    expect(bb4.y1).toBeCloseTo(1060.66, 1);
    // 2점 접근((0,0),(w,h)만)의 bbox x∈[0,353.6] y∈[0,1060.7] — 실제 x 최소 −353.55를 놓친다.
    expect(bb4.x0).toBeLessThan(0);
  });

  it('x/y 스케일이 다를 때도 bbox가 정확하다(비등방)', () => {
    const bb = viewBBox({ width: 960, height: 540 }, A, { x: 2, y: 1.5 }, 0);
    // 캡처 px 폭 1920, 높이 810 → atlas: 9820..10780, 4410..4815
    expect(bb.x1).toBeCloseTo(10780, 1);
    expect(bb.y1).toBeCloseTo(4815, 1);
  });
});
