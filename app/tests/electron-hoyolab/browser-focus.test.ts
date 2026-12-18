import { describe, expect, it } from 'vitest';
import { atlasCenter, atlasToHoyolab, focusPointFromPose, pickStaleFocus, shouldFocus, HOYOLAB_MAP_IDS, LAST_FOCUS_TTL_MS } from '../../electron/hoyolab/browser-focus';
import type { Affine6 } from '../../electron/map/projection';

const A: Affine6 = [0.5, 0, 9820, 0, 0.5, 4410];
const ATLAS_CENTER = { x: 10300, y: 4680 };
const REMOTE_FOCUS = { x: -(3607), y: -(7051) };

describe('browser map focus coordinates', () => {
  it('게임 화면 중심을 atlas로 투영한 뒤 HoYoLAB 원격 좌표로 바꾼다', () => {
    expect(atlasCenter(A, 1920, 1080)).toEqual(ATLAS_CENTER);
    expect(atlasToHoyolab(2, ATLAS_CENTER)).toEqual(REMOTE_FOCUS);
    expect(focusPointFromPose(2, A, 1920, 1080)).toEqual({ mapId: 2, ...REMOTE_FOCUS });
  });

  it('추가 지도 36/37/40의 atlas 좌표를 HoYoLAB 원격 좌표로 변환한다', () => {
    expect(HOYOLAB_MAP_IDS).toEqual([2, 7, 9, 34, 36, 37, 40]);
    expect(atlasToHoyolab(36, { x: 19788, y: 7567.5 })).toEqual({ x: 0, y: 0 });
    expect(atlasToHoyolab(37, { x: 21749.5, y: 7363.5 })).toEqual({ x: 0, y: 0 });
    expect(atlasToHoyolab(40, { x: 19996, y: 2077 })).toEqual({ x: 0, y: 0 });
  });

  it('지원하지 않는 지도나 잘못된 캡처 크기는 null', () => {
    expect(atlasCenter(A, 0, 1080)).toBeNull();
    expect(atlasToHoyolab(999, { x: 1, y: 2 })).toBeNull();
    expect(focusPointFromPose(999, A, 1920, 1080)).toBeNull();
  });

  it('지도 변경·충분한 이동에서만 전송하고 짧은 간격은 건너뛴다', () => {
    const p = { mapId: 2, x: 100, y: 100, at: 1000 };
    expect(shouldFocus(p, { mapId: 2, x: 110, y: 110 }, 1200)).toBe(false);
    expect(shouldFocus(p, { mapId: 7, x: 100, y: 100 }, 1200)).toBe(true);
    expect(shouldFocus(p, { mapId: 2, x: 130, y: 130 }, 3000)).toBe(true);
    expect(shouldFocus(p, { mapId: 2, x: 110, y: 110 }, 3000)).toBe(false);
  });

  it('게임 지도를 닫은 뒤에는 최근 인식 위치만 수동 이동에 사용한다', () => {
    const last = { mapId: 2, x: 100, y: 200, at: 1_000 };
    expect(pickStaleFocus(last, 2_000)).toEqual({ mapId: 2, x: 100, y: 200 });
    expect(pickStaleFocus(last, 1_000 + LAST_FOCUS_TTL_MS + 1)).toBeNull();
    expect(pickStaleFocus(null, 2_000)).toBeNull();
    expect(pickStaleFocus(last, 500)).toBeNull();
  });
});
