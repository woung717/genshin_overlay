import { describe, expect, it } from 'vitest';
import { minimapScaleFromReference, minimapScaleKey, minimapScaleToReference, minimapScaleVerified, minimapStoredScale, rescaleMinimapCircle, rescaleMinimapTrack } from '../../electron/map/minimap/scale';
import { anchorWithMinimapScale, minimapCorrectionAccepted, minimapCorrectionPose, snapMinimapScaleFactor, snapMinimapScaleLevel } from '../../electron/map/minimap/snap';
import { anchorFromMinimapCalibration, calibrationPlayer, centerAnchorAgrees, minimapCloseVerificationPose, minimapPlaceAccepted, minimapPlacePose } from '../../electron/map/minimap/place';
import { insideMinimapCircle, minimapAffine, minimapCircleToDip, minimapMarkerShift, minimapPose, playerFromMinimapTrack, rebaseMinimapAnchor } from '../../electron/map/minimap/pose';
import { projectMarkerDip, projectMarkerPx } from '../../electron/map/projection';

const circle = { x: 320, y: 250, radius: 200 };

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('expected minimap value');
  return value;
}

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
    expect(playerFromMinimapTrack(required(moved), { dx: 0, dy: 0 }, 2)).toEqual({ x: 1020, y: 1992 });
  });

  it('uses the measured big-map center when the player moved during the close gap', () => {
    const lk = { x: 11941, y: 8199 };
    const measured = { x: 11935, y: 8193 };
    // 지도가 열린 뒤 닫힌 다음 첫 미니맵 프레임까지 8px 이동했다. 엔진 세션이
    // 리셋되어 LK에는 이 이동이 없으므로 측정 중심이 현재 위치다.
    expect(calibrationPlayer(lk, measured, 8)).toEqual(measured);
    // 잡음 수준(3px 이내)이면 이미 정확한 플레이어 앵커를 유지한다.
    expect(calibrationPlayer(lk, { x: 11943, y: 8200 }, 2.5)).toEqual(lk);
    // delta를 모르면 기존처럼 앵커를 유지한다.
    expect(calibrationPlayer(lk, measured, null)).toEqual(lk);
    // 기존 앵커가 없으면 측정 중심을 쓴다.
    expect(calibrationPlayer(null, measured, null)).toEqual(measured);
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
    const affine = required(minimapAffine({ x: 5000, y: 6000 }, 1.5, circle));
    const p = required(projectMarkerPx({ x: 5000, y: 6000 }, affine));
    expect(p.x).toBeCloseTo(circle.x);
    expect(p.y).toBeCloseTo(circle.y);
    // affine은 캡처→atlas: atlas px / capture px = scale
    expect(affine[0]).toBeCloseTo(1.5);
  });

  it('keeps nearby atlas markers inside the minimap circle (projection direction)', () => {
    const pose = required(minimapPose({ mapId: 2, x: 1000, y: 2000 }, { dx: 0, dy: 0 }, 1, circle));
    // 플레이어에서 +30,-20 atlas px 떨어진 마커는 원 중심에서 같은 방향으로 보인다.
    const p = required(projectMarkerPx({ x: 1030, y: 1980 }, pose.affine));
    expect(p.x).toBeCloseTo(circle.x + 30);
    expect(p.y).toBeCloseTo(circle.y - 20);
    expect(insideMinimapCircle(p, circle, 8)).toBe(true);
    // 같은 마커를 DIP로 바꿔도 원 안에 남는다.
    const dip = required(projectMarkerDip({ x: 1030, y: 1980 }, pose.affine, 2));
    expect(insideMinimapCircle(dip, required(minimapCircleToDip(circle, { x: 2, y: 2 })), 8)).toBe(true);
  });

  it('rebuilds the anchor from an auto-calibrated player position without moving it', () => {
    const track = { dx: 12, dy: -7 };
    const scale = 1.4;
    const anchor = required(anchorFromMinimapCalibration(2, { x: 5000, y: 6000 }, track, scale));
    // 보정 직후 플레이어는 보정된 atlas 위치에 그대로 있어야 한다.
    expect(playerFromMinimapTrack(anchor, track, scale)).toEqual({ x: 5000, y: 6000 });
    expect(anchorFromMinimapCalibration(0, { x: 1, y: 2 }, track, 1)).toBeNull();
    expect(anchorFromMinimapCalibration(2, { x: NaN, y: 2 }, track, 1)).toBeNull();
    expect(anchorFromMinimapCalibration(2, { x: 1, y: 2 }, track, 0)).toBeNull();
  });

  it('turns the calibrated scale into a valid marker pose', () => {
    const pose = required(minimapPose({ mapId: 2, floor: 349, x: 1000, y: 2000 }, { dx: 10, dy: -6 }, 2, circle));
    expect(pose.player).toEqual({ x: 980, y: 2012 });
    expect(pose.mapId).toBe(2);
    expect(pose.floor).toBe(349);
    // 층 정보가 없는 기존 앵커는 지상(null)으로 유지된다.
    expect(required(minimapPose({ mapId: 2, x: 1000, y: 2000 }, { dx: 0, dy: 0 }, 2, circle)).floor).toBeNull();
  });

  it('converts the capture circle to DIP and clips the whole icon near the rim', () => {
    const dip = required(minimapCircleToDip(circle, { x: 2, y: 2 }));
    expect(dip).toEqual({ x: 160, y: 125, radius: 100 });
    expect(insideMinimapCircle({ x: 160, y: 125 }, dip, 8)).toBe(true);
    expect(insideMinimapCircle({ x: 253, y: 125 }, dip, 8)).toBe(false);
    expect(insideMinimapCircle({ x: 250, y: 125 }, dip, 8)).toBe(true);
  });

  it('translates the whole minimap marker layer instead of reprojecting each marker', () => {
    const scale = 1.4; // atlas px / capture px
    const gameScale = { x: 2, y: 2.5 }; // capture px / DIP
    const origin = { x: 5000, y: 6000 };
    const current = { x: 5035, y: 5980 };
    const marker = { x: 5060, y: 6010 };
    const originDip = required(projectMarkerDip(marker, required(minimapAffine(origin, scale, circle)), gameScale));
    const currentDip = required(projectMarkerDip(marker, required(minimapAffine(current, scale, circle)), gameScale));
    const shift = required(minimapMarkerShift(origin, current, scale, gameScale));
    expect(shift.x).toBeCloseTo((origin.x - current.x) / scale / gameScale.x);
    expect(shift.y).toBeCloseTo((origin.y - current.y) / scale / gameScale.y);
    // origin 기준으로 한 번 투영한 마커에 shift만 더하면 현재 투영과 같아야 한다.
    expect(originDip.x + shift.x).toBeCloseTo(currentDip.x);
    expect(originDip.y + shift.y).toBeCloseTo(currentDip.y);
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
    const stored = required(minimapScaleToReference(0.4627, 3456));
    expect(stored).toBeCloseTo(0.83286, 5);
    // 이후 3456px 캡처에서는 다시 0.4627로 환산되어야 한다.
    expect(minimapScaleFromReference(stored, 3456)).toBeCloseTo(0.4627, 5);
    // 1920px 캡처는 저장값을 그대로 쓴다.
    expect(minimapScaleToReference(0.834, 1920)).toBeCloseTo(0.834, 6);
    expect(minimapScaleFromReference(0.834, 1920)).toBeCloseTo(0.834, 6);
    // 해상도가 절반이 되면 같은 지형을 덮기 위해 배율은 2배가 된다.
    expect(minimapScaleFromReference(0.834, 960)).toBeCloseTo(1.668, 6);
    expect(minimapScaleToReference(0, 1920)).toBeNull();
    expect(minimapScaleFromReference(0.8, 0)).toBeNull();
    expect(minimapScaleToReference(Number.NaN, 1920)).toBeNull();
  });

  it('keeps the atlas player position when only the capture width changes', () => {
    const anchor = { mapId: 2, x: 1000, y: 2000 };
    const oldTrack = { dx: 10, dy: -4 };
    const oldScale = 0.834;
    const newScale = 1.668;
    const newTrack = required(rescaleMinimapTrack(oldTrack, 1920, 960));
    expect(newTrack).toEqual({ dx: 5, dy: -2 });
    expect(playerFromMinimapTrack(anchor, newTrack, newScale))
      .toEqual(playerFromMinimapTrack(anchor, oldTrack, oldScale));
    expect(rescaleMinimapTrack(oldTrack, 0, 960)).toBeNull();
    expect(rescaleMinimapTrack(oldTrack, 1920, 0)).toBeNull();
  });

  it('rescales the minimap circle with the capture width', () => {
    expect(rescaleMinimapCircle(circle, 1920, 960)).toEqual({ x: 160, y: 125, radius: 100 });
    expect(rescaleMinimapCircle(circle, 1920, 0)).toBeNull();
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
    // 자동 보정/장소 캐시는 절대 배율이므로 저장값이 없어도 검증됐다.
    expect(minimapScaleVerified('auto', {}, 2, null)).toBe(true);
    expect(minimapScaleVerified('place', {}, 2, null)).toBe(true);
    // 저장 배율은 세션마다 게임 미니맵 확대 상태가 바뀔 수 있어 현재 세션의
    // 검증으로 보지 않는다. 플레이어/수동/중심 앵커는 경로 캐시에 쓰지 않는다.
    expect(minimapScaleVerified('player', {}, 2, null)).toBe(false);
    expect(minimapScaleVerified('manual', {}, 2, null)).toBe(false);
    expect(minimapScaleVerified('center', { '2': 0.833 }, 2, null)).toBe(false);
    expect(minimapScaleVerified('player', { '2:349': 0.62 }, 2, 349)).toBe(false);
  });
});

describe('minimap dynamic scale correction math', () => {
  it('recomputes the anchor and track from a reference frame correction', () => {
    const anchor = { mapId: 2, floor: 349, x: 1000, y: 2000 };
    const referenceTrack = { dx: 10, dy: -4 };
    const corrected = required(minimapCorrectionPose(anchor, referenceTrack, 2, {
      scaleFactor: 2,
      centerShift: [12, -6],
    }));
    // 참조 프레임 플레이어 = 980,2008. 새 배율 1에서 중심이 (12,-6) 흐르면
    // 플레이어는 그 반대 방향으로 이동한다.
    expect(corrected.anchor).toEqual({ mapId: 2, floor: 349, x: 968, y: 2014 });
    expect(corrected.track).toEqual({ dx: 0, dy: 0 });
    expect(corrected.scale).toBe(1);
    // 보정 직후 표시 위치는 새 앵커 그대로다.
    expect(playerFromMinimapTrack(corrected.anchor, corrected.track, corrected.scale)).toEqual({ x: 968, y: 2014 });
  });

  it('applies position-only corrections without changing scale', () => {
    const corrected = required(minimapCorrectionPose({ mapId: 2, x: 1000, y: 2000 }, { dx: 0, dy: 0 }, 2, {
      scaleFactor: 1,
      centerShift: [10, 5],
    }));
    expect(corrected.scale).toBe(2);
    expect(corrected.anchor.x).toBeCloseTo(980);
    expect(corrected.anchor.y).toBeCloseTo(1990);
  });

  it('keeps a player-sourced anchor on the measured minimap path', () => {
    // 2026-12-08 20:00 Snezhnaya Castle recording: the SIFT checker kept
    // measuring the same path, but the old player-anchor path ignored the
    // position shift and rebased from LK only. The last LK-only anchor was
    // about (8372,4604); the minimap terrain ended near (8382,4592).
    const shifts: Array<[number, number]> = [
      [-6.5, 8.0], [-15.8, 19.4], [-15.0, 18.3], [-29.0, 35.7],
      [-7.0, 8.7], [-9.7, 11.9], [-14.9, 12.9], [-6.5, 7.0],
    ];
    let anchor = { mapId: 2, floor: null, x: 8352, y: 4628 };
    let track = { dx: 0, dy: 0 };
    let scale = 0.278;
    for (const centerShift of shifts) {
      const next = required(minimapCorrectionPose(anchor, track, scale, { scaleFactor: 1, centerShift }));
      anchor = next.anchor;
      track = next.track;
      scale = next.scale;
    }
    expect(anchor.x).toBeCloseTo(8381, 0);
    expect(anchor.y).toBeCloseTo(4594, 0);
  });

  it('keeps the player position when only the zoom changes around the center', () => {
    const corrected = required(minimapCorrectionPose({ mapId: 2, x: 1000, y: 2000 }, { dx: 0, dy: 0 }, 2, {
      scaleFactor: 2,
      centerShift: [0, 0],
    }));
    expect(corrected.scale).toBe(1);
    expect(corrected.anchor.x).toBeCloseTo(1000);
    expect(corrected.anchor.y).toBeCloseTo(2000);
  });

  it('rejects bogus correction payloads instead of moving markers', () => {
    const anchor = { mapId: 2, x: 1000, y: 2000 };
    const track = { dx: 0, dy: 0 };
    expect(minimapCorrectionPose(anchor, track, 2, { scaleFactor: .1, centerShift: [0, 0] })).toBeNull();
    expect(minimapCorrectionPose(anchor, track, 2, { scaleFactor: 5, centerShift: [0, 0] })).toBeNull();
    expect(minimapCorrectionPose(anchor, track, 2, { scaleFactor: 1, centerShift: [NaN, 0] })).toBeNull();
    expect(minimapCorrectionPose(anchor, track, 2, { scaleFactor: 1, centerShift: [500, 0], maxCenterShift: 100 })).toBeNull();
    expect(minimapCorrectionPose({ mapId: 0, x: 1, y: 2 }, track, 2, { scaleFactor: 1, centerShift: [0, 0] })).toBeNull();
    expect(minimapCorrectionPose(anchor, track, 0, { scaleFactor: 1, centerShift: [0, 0] })).toBeNull();
  });

  it('snaps measured scale factors onto the observed 1x/2x/3x ladder', () => {
    expect(snapMinimapScaleFactor(1.001)).toBe(1);
    expect(snapMinimapScaleFactor(2.001)).toBe(2);
    expect(snapMinimapScaleFactor(1.98)).toBe(2);
    expect(snapMinimapScaleFactor(1 / 3 + .004)).toBeCloseTo(1 / 3, 6);
    expect(snapMinimapScaleFactor(.49)).toBe(.5);
    // 레벨에서 3% 넘게 벗어나면 연속값을 유지한다.
    expect(snapMinimapScaleFactor(2.2)).toBe(2.2);
    expect(snapMinimapScaleFactor(0)).toBeNull();
    expect(snapMinimapScaleFactor(Number.NaN)).toBeNull();
  });

  it('snaps absolute scales against a known 1x reference scale', () => {
    expect(snapMinimapScaleLevel(0.4166, 0.833)).toBe(0.833 / 2);
    expect(snapMinimapScaleLevel(0.278, 0.833)).toBe(0.833 / 3);
    expect(snapMinimapScaleLevel(0.82, 0.833)).toBe(0.833);
    expect(snapMinimapScaleLevel(0.5, 0.833)).toBe(0.5);
    expect(snapMinimapScaleLevel(0.5, null)).toBe(0.5);
    expect(snapMinimapScaleLevel(0, 0.833)).toBeNull();
  });

  it('preserves the current player when only the scale is updated', () => {
    const anchor = { mapId: 2, floor: 349, x: 1000, y: 2000 };
    const track = { dx: 10, dy: -4 };
    const next = required(anchorWithMinimapScale(anchor, track, 2, 1));
    expect(next).toEqual({ mapId: 2, floor: 349, x: 980, y: 2008 });
    expect(playerFromMinimapTrack(next, { dx: 0, dy: 0 }, 1)).toEqual({ x: 980, y: 2008 });
    expect(anchorWithMinimapScale(anchor, track, 2, 0)).toBeNull();
  });

  it('applies each correction id once per engine session', () => {
    expect(minimapCorrectionAccepted(-1, -1, 7, 1)).toBe(true);
    expect(minimapCorrectionAccepted(7, 1, 7, 2)).toBe(true);
    // 같은 id 재전송은 무시한다.
    expect(minimapCorrectionAccepted(7, 2, 7, 2)).toBe(false);
    expect(minimapCorrectionAccepted(7, 2, 7, 1)).toBe(false);
    // 새 세션은 id 공간이 다시 시작한다.
    expect(minimapCorrectionAccepted(7, 9, 8, 1)).toBe(true);
    expect(minimapCorrectionAccepted(7, 9, 8, 0)).toBe(false);
    expect(minimapCorrectionAccepted(7, 9, -1, 1)).toBe(false);
  });

  it('converts a verified place-cache candidate into a fresh anchor', () => {
    const place = {
      cacheId: '2:349:123:ab12', session: 4, mapId: 2, floor: 349,
      x: 9468.2, y: 4223.7, scale: 0.278, capturedAt: 1000,
    };
    const pose = required(minimapPlacePose(place));
    expect(pose.anchor).toEqual({ mapId: 2, floor: 349, x: 9468.2, y: 4223.7 });
    expect(pose.track).toEqual({ dx: 0, dy: 0 });
    expect(pose.scale).toBeCloseTo(0.278);
    expect(minimapPlacePose({ ...place, cacheId: '' })).toBeNull();
    expect(minimapPlacePose({ ...place, session: -1 })).toBeNull();
    expect(minimapPlacePose({ ...place, mapId: 0 })).toBeNull();
    expect(minimapPlacePose({ ...place, floor: 0 })).toBeNull();
    expect(minimapPlacePose({ ...place, x: NaN })).toBeNull();
    expect(minimapPlacePose({ ...place, scale: 0 })).toBeNull();
  });

  it('applies a place cache only after lost, never over a valid or manual anchor', () => {
    const place = {
      cacheId: '2:349:123:ab12', session: 4, mapId: 2, floor: 349,
      x: 9468.2, y: 4223.7, scale: 0.278, capturedAt: 1000,
    };
    const base = {
      mapOpen: false,
      closeVerifyPending: false,
      anchorSource: 'auto' as const,
      anchor: null,
      lost: true,
      session: 4,
      placeSession: 4,
      capturedAt: 1000,
      now: 1500,
    };
    expect(minimapPlaceAccepted(place, base)).toBe(true);
    expect(minimapPlaceAccepted(place, { ...base, mapOpen: true })).toBe(false);
    expect(minimapPlaceAccepted(place, { ...base, closeVerifyPending: true })).toBe(false);
    expect(minimapPlaceAccepted(place, { ...base, anchorSource: 'manual' })).toBe(false);
    expect(minimapPlaceAccepted(place, { ...base, session: 5 })).toBe(false);
    expect(minimapPlaceAccepted(place, { ...base, capturedAt: 0, now: 4000 })).toBe(false);
    expect(minimapPlaceAccepted(place, { ...base, capturedAt: 5000, now: 1000 })).toBe(false);
    // 유효 앵커가 살아 있고 lost가 아니면 정상 추적을 덮지 않는다.
    expect(minimapPlaceAccepted(place, {
      ...base, lost: false, anchor: { mapId: 2, floor: 349, x: 9460, y: 4220 },
    })).toBe(false);
    // lost 상태에서 앵커가 남아 있어도(메시지 순서 경합) 적용할 수 있다.
    expect(minimapPlaceAccepted(place, {
      ...base, lost: true, anchor: { mapId: 2, floor: 349, x: 9460, y: 4220 },
    })).toBe(true);
  });

  it('applies the map-close terrain shift from the close-time anchor', () => {
    const anchor = { mapId: 2, floor: 363, x: 10620, y: 4714 };
    const track = { dx: 4, dy: -2 };
    const scale = .417;
    const player = required(playerFromMinimapTrack(anchor, track, scale));
    const pose = required(minimapCloseVerificationPose(anchor, track, scale, {
      ok: true,
      method: 'sift',
      scaleFactor: 1,
      centerShift: [10, -6],
      inliers: 120,
      score: .9,
    }));
    expect(pose.track).toEqual({ dx: 0, dy: 0 });
    expect(pose.scale).toBeCloseTo(scale, 6);
    expect(pose.anchor.x).toBeCloseTo(player.x - 10 * scale, 6);
    expect(pose.anchor.y).toBeCloseTo(player.y + 6 * scale, 6);
    expect(pose.anchor.floor).toBe(363);
    // 텔레포트/비교 불가 결과는 앵커에 적용하지 않는다.
    expect(minimapCloseVerificationPose(anchor, track, scale, { ok: false })).toBeNull();
    expect(minimapCloseVerificationPose(anchor, track, scale, { ok: null })).toBeNull();
    // 비정상적으로 큰 이동은 보정으로 받아들이지 않는다.
    expect(minimapCloseVerificationPose(anchor, track, scale, {
      ok: true, scaleFactor: 1, centerShift: [500, 0],
    }, 200)).toBeNull();
  });
});
