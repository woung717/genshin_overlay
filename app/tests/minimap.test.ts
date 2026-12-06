import { describe, expect, it } from 'vitest';
import { anchorFromMinimapCalibration, centerAnchorAgrees, insideMinimapCircle, minimapAffine, minimapCircleToDip, minimapMarkerShift, minimapPose, minimapScaleFromReference, minimapScaleKey, minimapScaleToReference, minimapStoredScale, playerFromMinimapTrack, rebaseMinimapAnchor } from '../electron/minimap';
import { projectMarkerDip, projectMarkerPx } from '../electron/projection';

const circle = { x: 320, y: 250, radius: 200 };

describe('minimap anchor/tracking math', () => {
  it('moves the player opposite to the minimap terrain displacement', () => {
    expect(playerFromMinimapTrack({ mapId: 2, x: 1000, y: 2000 }, { dx: -10, dy: 4 }, 2))
      .toEqual({ x: 1020, y: 1992 });
  });

  it('rebases the anchor when the engine restarts its tracking baseline', () => {
    const anchor = { mapId: 2, floor: 349, x: 1000, y: 2000 };
    const moved = rebaseMinimapAnchor(anchor, { dx: -10, dy: 4 }, 2);
    expect(moved).toEqual({ mapId: 2, floor: 349, x: 1020, y: 1992 });
    // 새 세션의 dx·dy=0은 재기준화된 앵커에서 시작하므로 표시 위치가 유지된다.
    expect(playerFromMinimapTrack(moved!, { dx: 0, dy: 0 }, 2)).toEqual({ x: 1020, y: 1992 });
  });

  it('accepts a center anchor only when it matches the tracked player', () => {
    const tracked = { x: 8345, y: 4606 };
    // 지도가 플레이어 중심으로 열린 정상 재인식: 추적 위치와 5px 차이.
    expect(centerAnchorAgrees(tracked, { x: 8342, y: 4602 }, 90)).toBe(true);
    // 웨이포인트 패널·팬 때문에 중심이 플레이어에서 크게 벗어난 경우.
    expect(centerAnchorAgrees(tracked, { x: 8450, y: 4610 }, 90)).toBe(false);
    // 추적값이 없으면 기존처럼 중심을 받아들인다.
    expect(centerAnchorAgrees(null, { x: 8450, y: 4610 }, 90)).toBe(true);
  });

  it('projects the player atlas point to the minimap circle center', () => {
    const affine = minimapAffine({ x: 5000, y: 6000 }, 1.5, circle);
    expect(affine).not.toBeNull();
    const p = projectMarkerPx({ x: 5000, y: 6000 }, affine!);
    expect(p!.x).toBeCloseTo(circle.x);
    expect(p!.y).toBeCloseTo(circle.y);
    // affine은 캡처→atlas: atlas px / capture px = scale
    expect(affine![0]).toBeCloseTo(1.5);
  });

  it('keeps nearby atlas markers inside the minimap circle (projection direction)', () => {
    const pose = minimapPose({ mapId: 2, x: 1000, y: 2000 }, { dx: 0, dy: 0 }, 1, circle);
    expect(pose).not.toBeNull();
    // 플레이어에서 +30,-20 atlas px 떨어진 마커는 원 중심에서 같은 방향으로 보인다.
    const p = projectMarkerPx({ x: 1030, y: 1980 }, pose!.affine);
    expect(p!.x).toBeCloseTo(circle.x + 30);
    expect(p!.y).toBeCloseTo(circle.y - 20);
    expect(insideMinimapCircle(p!, circle, 8)).toBe(true);
    // 같은 마커를 DIP로 바꿔도 원 안에 남는다.
    const dip = projectMarkerDip({ x: 1030, y: 1980 }, pose!.affine, 2);
    expect(insideMinimapCircle(dip!, minimapCircleToDip(circle, { x: 2, y: 2 })!, 8)).toBe(true);
  });

  it('rebuilds the anchor from an auto-calibrated player position without moving it', () => {
    const track = { dx: 12, dy: -7 };
    const scale = 1.4;
    const anchor = anchorFromMinimapCalibration(2, { x: 5000, y: 6000 }, track, scale);
    expect(anchor).not.toBeNull();
    // 보정 직후 플레이어는 보정된 atlas 위치에 그대로 있어야 한다.
    expect(playerFromMinimapTrack(anchor!, track, scale)).toEqual({ x: 5000, y: 6000 });
    expect(anchorFromMinimapCalibration(0, { x: 1, y: 2 }, track, 1)).toBeNull();
    expect(anchorFromMinimapCalibration(2, { x: NaN, y: 2 }, track, 1)).toBeNull();
    expect(anchorFromMinimapCalibration(2, { x: 1, y: 2 }, track, 0)).toBeNull();
  });

  it('turns the calibrated scale into a valid marker pose', () => {
    const pose = minimapPose({ mapId: 2, floor: 349, x: 1000, y: 2000 }, { dx: 10, dy: -6 }, 2, circle);
    expect(pose).not.toBeNull();
    expect(pose!.player).toEqual({ x: 980, y: 2012 });
    expect(pose!.mapId).toBe(2);
    expect(pose!.floor).toBe(349);
    // 층 정보가 없는 기존 앵커는 지상(null)으로 유지된다.
    expect(minimapPose({ mapId: 2, x: 1000, y: 2000 }, { dx: 0, dy: 0 }, 2, circle)!.floor).toBeNull();
  });

  it('converts the capture circle to DIP and clips the whole icon near the rim', () => {
    const dip = minimapCircleToDip(circle, { x: 2, y: 2 });
    expect(dip).toEqual({ x: 160, y: 125, radius: 100 });
    expect(insideMinimapCircle({ x: 160, y: 125 }, dip!, 8)).toBe(true);
    expect(insideMinimapCircle({ x: 253, y: 125 }, dip!, 8)).toBe(false);
    expect(insideMinimapCircle({ x: 250, y: 125 }, dip!, 8)).toBe(true);
  });

  it('translates the whole minimap marker layer instead of reprojecting each marker', () => {
    const scale = 1.4; // atlas px / capture px
    const gameScale = { x: 2, y: 2.5 }; // capture px / DIP
    const origin = { x: 5000, y: 6000 };
    const current = { x: 5035, y: 5980 };
    const marker = { x: 5060, y: 6010 };
    const originDip = projectMarkerDip(marker, minimapAffine(origin, scale, circle)!, gameScale);
    const currentDip = projectMarkerDip(marker, minimapAffine(current, scale, circle)!, gameScale);
    const shift = minimapMarkerShift(origin, current, scale, gameScale);
    expect(shift).not.toBeNull();
    expect(shift!.x).toBeCloseTo((origin.x - current.x) / scale / gameScale.x);
    expect(shift!.y).toBeCloseTo((origin.y - current.y) / scale / gameScale.y);
    // origin 기준으로 한 번 투영한 마커에 shift만 더하면 현재 투영과 같아야 한다.
    expect(originDip!.x + shift!.x).toBeCloseTo(currentDip!.x);
    expect(originDip!.y + shift!.y).toBeCloseTo(currentDip!.y);
    expect(minimapMarkerShift(origin, current, 0, gameScale)).toBeNull();
    expect(minimapMarkerShift(origin, current, scale, { x: 0, y: 1 })).toBeNull();
  });

  it('rejects invalid calibration instead of publishing a bogus pose', () => {
    expect(minimapPose({ mapId: 2, x: 1, y: 2 }, { dx: 0, dy: 0 }, 0, circle)).toBeNull();
    expect(minimapAffine({ x: NaN, y: 2 }, 1, circle)).toBeNull();
    expect(minimapCircleToDip({ x: 1, y: 2, radius: 0 }, { x: 1, y: 1 })).toBeNull();
  });

  it('normalizes the minimap scale by capture width (1920px reference)', () => {
    // 3456px 캡처에서 보정된 0.4627은 1920px 기준 0.8329로 저장된다.
    const stored = minimapScaleToReference(0.4627, 3456);
    expect(stored).toBeCloseTo(0.83286, 5);
    // 이후 3456px 캡처에서는 다시 0.4627로 환산되어야 한다.
    expect(minimapScaleFromReference(stored!, 3456)).toBeCloseTo(0.4627, 5);
    // 1920px 캡처는 저장값을 그대로 쓴다.
    expect(minimapScaleToReference(0.834, 1920)).toBeCloseTo(0.834, 6);
    expect(minimapScaleFromReference(0.834, 1920)).toBeCloseTo(0.834, 6);
    // 해상도가 절반이 되면 같은 지형을 덮기 위해 배율은 2배가 된다.
    expect(minimapScaleFromReference(0.834, 960)).toBeCloseTo(1.668, 6);
    expect(minimapScaleToReference(0, 1920)).toBeNull();
    expect(minimapScaleFromReference(0.8, 0)).toBeNull();
    expect(minimapScaleToReference(Number.NaN, 1920)).toBeNull();
  });

  it('stores minimap scales per map and underground floor', () => {
    expect(minimapScaleKey(2, null)).toBe('2');
    expect(minimapScaleKey(2, 0)).toBe('2');
    expect(minimapScaleKey(2, 349)).toBe('2:349');
    const scales = { '2': 0.83, '2:349': 0.62 };
    expect(minimapStoredScale(scales, 2, null)).toBe(0.83);
    expect(minimapStoredScale(scales, 2, 349)).toBe(0.62);
    // 층별 값이 없으면 기존 지도 단위 저장값으로 되돌아간다.
    expect(minimapStoredScale(scales, 2, 350)).toBe(0.83);
    expect(minimapStoredScale({}, 2, 349)).toBeNull();
    expect(minimapStoredScale({ '2:349': 0 }, 2, 349)).toBeNull();
    expect(minimapStoredScale({ '2': -1 }, 2, null)).toBeNull();
  });
});
