import { describe, expect, it, vi } from 'vitest';
import {
  HOYOLAB_MAP_COLLAPSED_HEIGHT,
  HOYOLAB_MAP_COLLAPSED_WIDTH,
  HOYOLAB_MAP_DEFAULT_OPACITY,
  HOYOLAB_MAP_URL,
  buildHoyolabPageBridgeScript,
  defaultHoyolabMapBounds,
  findWholeMapArea,
  hoyolabMapTarget,
  isAllowedHoyolabAuthUrl,
  isAllowedHoyolabUrl,
  nextMinimapHeading,
  placeHoyolabMapWindow,
  sanitizeHoyolabMapOpacity,
  sanitizeHoyolabMapBounds,
  shouldCenterHoyolabMap,
  shouldShowHoyolabMapWindow,
  shrinkLegacyHoyolabMapBounds,
} from '../../../electron/hoyolab/hoyolab-map';

const HOYOLAB_ACCOUNT_URL = 'https://account.hoyoverse.com/login';
const EXAMPLE_URL = 'https://example.com';
const HOYOLAB_HTTP_ORIGIN = 'http://act.hoyolab.com';
const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/auth';
const EXPECTED_FOCUS_X_MAGNITUDE = 3607;
const EXPECTED_FOCUS_Y_MAGNITUDE = 7051;
const EXPECTED_FOCUS_X = -EXPECTED_FOCUS_X_MAGNITUDE;
const EXPECTED_FOCUS_Y = -EXPECTED_FOCUS_Y_MAGNITUDE;
const APPLE_AUTH_URL = 'https://appleid.apple.com/auth/authorize';

describe('지도 전체 지역 고정', () => {
  const areas = [
    { id: 0, name: '티바트', map_id: 2, l_x: 0, l_y: 0, r_x: 100, r_y: 100 },
    { id: 16, name: '스네즈나야', map_id: 2, l_x: 10, l_y: 10, r_x: 40, r_y: 40 },
    { id: 1, name: '연하궁 외곽', map_id: 7, l_x: 0, l_y: 0, r_x: 50, r_y: 50 },
  ];
  it('해당 지도의 id=0(전체) 지역만 고른다', () => {
    expect(findWholeMapArea(areas, 2)?.name).toBe('티바트');
    expect(findWholeMapArea(areas, 2)?.id).toBe(0);
  });
  it('전체 지역이 없는 지도에서는 null을 돌려 페이지 기본 선택을 둔다', () => {
    expect(findWholeMapArea(areas, 7)).toBeNull();
    expect(findWholeMapArea(areas, 34)).toBeNull();
    expect(findWholeMapArea([], 2)).toBeNull();
  });
  it('잘못된 지도 id는 null이다', () => {
    expect(findWholeMapArea(areas, 0)).toBeNull();
    expect(findWholeMapArea(areas, -1)).toBeNull();
    expect(findWholeMapArea(areas, Number.NaN)).toBeNull();
  });
});

describe('HoYoLAB 지도 창 표시 규칙', () => {
  const base = {
    enabled: true,
    captureStarted: false,
    explicitOpen: false,
    mapOpen: false,
    preview: false,
    gameMinimized: false,
  };
  it('앱 시작 시 설정만 켜져 있고 열기를 누르지 않았으면 숨긴다', () => {
    expect(shouldShowHoyolabMapWindow(base)).toBe(false);
    expect(shouldShowHoyolabMapWindow({ ...base, enabled: false })).toBe(false);
  });
  it('지도창 열기를 누르면 캡처 전에도 보여 준다', () => {
    expect(shouldShowHoyolabMapWindow({ ...base, explicitOpen: true })).toBe(true);
  });
  it('캡처 시작·미리보기·큰 지도·비활성 규칙을 지킨다', () => {
    expect(shouldShowHoyolabMapWindow({ ...base, captureStarted: true })).toBe(true);
    expect(shouldShowHoyolabMapWindow({ ...base, preview: true })).toBe(true);
    expect(shouldShowHoyolabMapWindow({ ...base, captureStarted: true, mapOpen: true })).toBe(false);
    expect(shouldShowHoyolabMapWindow({ ...base, explicitOpen: true, mapOpen: true })).toBe(false);
    expect(shouldShowHoyolabMapWindow({ ...base, preview: true, enabled: false })).toBe(true);
  });
  it('게임 창이 최소화되면 캡처·열기·크기 미리보기 중이어도 지도 창을 숨긴다', () => {
    expect(shouldShowHoyolabMapWindow({ ...base, captureStarted: true, gameMinimized: true })).toBe(false);
    expect(shouldShowHoyolabMapWindow({ ...base, explicitOpen: true, gameMinimized: true })).toBe(false);
    expect(shouldShowHoyolabMapWindow({ ...base, preview: true, gameMinimized: true })).toBe(false);
    expect(shouldShowHoyolabMapWindow({ ...base, captureStarted: true, gameMinimized: false })).toBe(true);
  });
});

describe('HoYoLAB 지도 창 좌표/스로틀', () => {
  it('미니맵 플레이어 atlas 좌표를 HoYoLAB 원격 좌표로 바꾼다', () => {
    expect(hoyolabMapTarget({ mapId: 2, mode: 'minimap', player: { x: 13000, y: 9000 }, captureWidth: 1920, captureHeight: 1080 }))
      .toEqual({ mapId: 2, x: 1793, y: 1589 });
  });

  it('큰 지도에서는 플레이어 마커를 우선하고 없으면 화면 중심을 쓴다', () => {
    const affine: [number, number, number, number, number, number] = [0.5, 0, 9820, 0, 0.5, 4410];
    expect(hoyolabMapTarget({ mapId: 2, mode: 'map', affine, playerCapture: { x: 960, y: 540 }, captureWidth: 1920, captureHeight: 1080 }))
      .toEqual({ mapId: 2, x: EXPECTED_FOCUS_X, y: EXPECTED_FOCUS_Y });
    expect(hoyolabMapTarget({ mapId: 2, mode: 'map', affine, playerCapture: null, captureWidth: 1920, captureHeight: 1080 }))
      .toEqual({ mapId: 2, x: EXPECTED_FOCUS_X, y: EXPECTED_FOCUS_Y });
  });

  it('추가된 36/37/40 지도도 플레이어 atlas 좌표를 HoYoLAB 원격 좌표로 바꾼다', () => {
    expect(hoyolabMapTarget({ mapId: 36, mode: 'minimap', player: { x: 19788, y: 7567.5 }, captureWidth: 100, captureHeight: 100 }))
      .toEqual({ mapId: 36, x: 0, y: 0 });
    expect(hoyolabMapTarget({ mapId: 37, mode: 'minimap', player: { x: 21749.5, y: 7363.5 }, captureWidth: 100, captureHeight: 100 }))
      .toEqual({ mapId: 37, x: 0, y: 0 });
    expect(hoyolabMapTarget({ mapId: 40, mode: 'minimap', player: { x: 19996, y: 2077 }, captureWidth: 100, captureHeight: 100 }))
      .toEqual({ mapId: 40, x: 0, y: 0 });
  });

  it('지원하지 않는 지도/잘못된 좌표는 null', () => {
    expect(hoyolabMapTarget({ mapId: 999, mode: 'minimap', player: { x: 1, y: 2 }, captureWidth: 100, captureHeight: 100 })).toBeNull();
    expect(hoyolabMapTarget({ mapId: 2, mode: 'minimap', player: { x: Number.NaN, y: 2 }, captureWidth: 100, captureHeight: 100 })).toBeNull();
    expect(hoyolabMapTarget({ mapId: 2, mode: 'map', affine: null, captureWidth: 100, captureHeight: 100 })).toBeNull();
  });

  it('실제 이동/지도 변경/keepalive에만 중심을 보낸다', () => {
    const prev = { mapId: 2, x: 100, y: 100, at: 1000 };
    // 명시적 스로틀(200ms/6px)에서 작은 떨림은 무시한다.
    expect(shouldCenterHoyolabMap(prev, { mapId: 2, x: 101, y: 101 }, 1200, 200, 6, 1000)).toBe(false);
    expect(shouldCenterHoyolabMap(prev, { mapId: 2, x: 110, y: 100 }, 1200, 200, 6, 1000)).toBe(true);
    expect(shouldCenterHoyolabMap(prev, { mapId: 7, x: 100, y: 100 }, 1200, 200, 6, 1000)).toBe(true);
    expect(shouldCenterHoyolabMap(prev, { mapId: 2, x: 100, y: 100 }, 2100, 200, 6, 1000)).toBe(true);
  });

  it('기본 스로틀은 20Hz/1px로 미니맵 이동을 즉시 따라간다', () => {
    const prev = { mapId: 2, x: 100, y: 100, at: 1000 };
    // 30ms 이내의 잦은 갱신은 합친다.
    expect(shouldCenterHoyolabMap(prev, { mapId: 2, x: 110, y: 100 }, 1029)).toBe(false);
    // 30ms가 지나면 1px만 움직여도 지도를 다시 맞춘다.
    expect(shouldCenterHoyolabMap(prev, { mapId: 2, x: 101, y: 100 }, 1030)).toBe(true);
  });

  it('미니맵 이동 벡터로 캐릭터 방향을 계산하고 정지 시 null을 돌려준다', () => {
    // 플레이어는 지형 이동의 반대 방향으로 움직인다. 화면 기준 위=0°, 시계 방향.
    expect(nextMinimapHeading(null, -1, 0)?.heading).toBeCloseTo(90, 5);   // 오른쪽
    expect(nextMinimapHeading(null, 0, 1)?.heading).toBeCloseTo(0, 5);     // 위
    expect(nextMinimapHeading(null, 0, -1)?.heading).toBeCloseTo(180, 5);  // 아래
    expect(nextMinimapHeading(null, 1, 0)?.heading).toBeCloseTo(270, 5);   // 왼쪽
    expect(nextMinimapHeading(null, 0.01, -0.02)).toBeNull();
    // 같은 방향은 유지되고, 반대로 꺾으면 새 방향으로 바로 전환한다.
    const right = nextMinimapHeading(null, -1, 0);
    expect(right).not.toBeNull();
    if (!right) throw new Error('right heading missing');
    expect(nextMinimapHeading(right.vector, -1, 0)?.heading).toBeCloseTo(90, 5);
    expect(nextMinimapHeading(right.vector, 1, 0)?.heading).toBeCloseTo(270, 5);
  });

  it('저장된 창 위치가 화면 밖이면 기본값으로 되돌린다', () => {
    const fallback = { x: 900, y: 80, width: 480, height: 640 };
    const area = { x: 0, y: 0, width: 1440, height: 900 };
    expect(sanitizeHoyolabMapBounds({ x: 100, y: 100, width: 500, height: 500 }, [area], fallback))
      .toEqual({ x: 100, y: 100, width: 500, height: 500 });
    expect(sanitizeHoyolabMapBounds({ x: 5000, y: 5000, width: 500, height: 500 }, [area], fallback)).toEqual(fallback);
    expect(sanitizeHoyolabMapBounds({ x: 10, y: 10, width: 10, height: 10 }, [area], fallback)).toEqual(fallback);
  });

  it('기본 위치는 화면 왼쪽에 완전히 붙고 크기는 한 단계 더 줄어든다', () => {
    const b = defaultHoyolabMapBounds({ x: 0, y: 0, width: 1440, height: 900 });
    expect(b).toEqual({ x: 0, y: 150, width: 432, height: 600 });
    expect(shrinkLegacyHoyolabMapBounds({ x: 10, y: 10, width: 520, height: 720 }))
      .toEqual({ x: 10, y: 10, width: 432, height: 600 });
    expect(shrinkLegacyHoyolabMapBounds({ x: 10, y: 10, width: 468, height: 648 }))
      .toEqual({ x: 10, y: 10, width: 432, height: 600 });
    // 사용자가 직접 맞춘 다른 크기는 유지한다.
    expect(shrinkLegacyHoyolabMapBounds({ x: 10, y: 10, width: 600, height: 700 }))
      .toEqual({ x: 10, y: 10, width: 600, height: 700 });
  });

  it('지도 창 불투명도는 기본 80%이고 30~100%로 제한한다', () => {
    expect(HOYOLAB_MAP_DEFAULT_OPACITY).toBe(0.8);
    expect(sanitizeHoyolabMapOpacity(undefined)).toBe(0.8);
    expect(sanitizeHoyolabMapOpacity(0.55)).toBe(0.55);
    expect(sanitizeHoyolabMapOpacity(0.1)).toBe(0.3);
    expect(sanitizeHoyolabMapOpacity(1.5)).toBe(1);
    expect(sanitizeHoyolabMapOpacity(Number.NaN)).toBe(0.8);
  });

  it('HoYoLAB/호요버스/미호요 HTTPS만 허용한다', () => {
    expect(isAllowedHoyolabUrl(HOYOLAB_MAP_URL)).toBe(true);
    expect(isAllowedHoyolabUrl(HOYOLAB_ACCOUNT_URL)).toBe(true);
    expect(isAllowedHoyolabUrl(EXAMPLE_URL)).toBe(false);
    expect(isAllowedHoyolabUrl(HOYOLAB_HTTP_ORIGIN)).toBe(false);
    expect(isAllowedHoyolabUrl('javascript:alert(1)')).toBe(false);
    expect(isAllowedHoyolabAuthUrl(GOOGLE_AUTH_URL)).toBe(true);
    expect(isAllowedHoyolabAuthUrl(APPLE_AUTH_URL)).toBe(true);
    expect(isAllowedHoyolabAuthUrl(EXAMPLE_URL)).toBe(false);
  });

  it('큰 지도가 열리면 게임 지도 영역 중앙에 둔다', () => {
    const placed = placeHoyolabMapWindow({
      game: { x: 100, y: 50, width: 1280, height: 720 },
      mapOpen: true,
      size: { width: 520, height: 400 },
      workArea: { x: 0, y: 0, width: 1920, height: 1080 },
    });
    expect(placed).toEqual({ x: 480, y: 210, width: 520, height: 400 });
  });

  it('월드에서는 게임 화면 왼쪽 가장자리에 완전히 붙인다', () => {
    const placed = placeHoyolabMapWindow({
      game: { x: 100, y: 50, width: 1280, height: 720 },
      mapOpen: false,
      size: { width: 432, height: 600 },
      workArea: { x: 0, y: 0, width: 1920, height: 1080 },
    });
    expect(placed).toEqual({ x: 100, y: 110, width: 432, height: 600 });
  });

  it('게임 창이 움직이면 왼쪽 가장자리 위치도 즉시 갱신한다', () => {
    const base = {
      mapOpen: false,
      size: { width: 432, height: 600 },
      workArea: { x: 0, y: 0, width: 1920, height: 1080 },
    };
    const first = placeHoyolabMapWindow({ ...base, game: { x: 100, y: 50, width: 1280, height: 720 } });
    const moved = placeHoyolabMapWindow({ ...base, game: { x: 300, y: 100, width: 1280, height: 720 } });
    expect(first).toEqual({ x: 100, y: 110, width: 432, height: 600 });
    expect(moved).toEqual({ x: 300, y: 160, width: 432, height: 600 });
  });

  it('게임 영역이 너무 작으면 위치를 계산하지 않는다', () => {
    expect(placeHoyolabMapWindow({ game: { x: 0, y: 0, width: 0, height: 0 }, mapOpen: false, size: { width: 500, height: 500 } })).toBeNull();
  });

});

