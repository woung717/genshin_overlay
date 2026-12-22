// HoYoLAB 지도 창의 순수 계산/검증 로직과 페이지 브리지 스크립트 진입점.
// - 게임 미니맵/큰 지도 포즈(atlas)를 HoYoLAB 원격 좌표로 바꾼다.
// - 캐릭터가 움직일 때만 최대 20Hz로 지도 중심을 갱신한다.
// - 저장된 창 위치가 화면 밖으로 사라지지 않게 검증한다.
// 실제 BrowserWindow/페이지 제어는 electron/main/hoyolab 모듈이 담당하고, 계산/브리지는 ./map 하위 모듈로 나뉜다.
import type { WindowBounds } from './map/geometry';
import { BRIDGE_API_SCRIPT } from './map/bridge/api';
import { BRIDGE_AREAS_SCRIPT } from './map/bridge/areas';
import { BRIDGE_COLLAPSE_UI_SCRIPT } from './map/bridge/collapse-ui';
import { BRIDGE_CORE_SCRIPT } from './map/bridge/core';
import { BRIDGE_DETAIL_SCRIPT } from './map/bridge/detail';
import { BRIDGE_FINALIZE_SCRIPT } from './map/bridge/finalize';
import { BRIDGE_EVENTS_SCRIPT } from './map/bridge/events';
import { BRIDGE_FILTER_SCRIPT } from './map/bridge/filter';
import { BRIDGE_FINDERS_SCRIPT } from './map/bridge/finders';
import { BRIDGE_MARKER_SCRIPT } from './map/bridge/marker';
import { BRIDGE_MESSAGE_SCRIPT } from './map/bridge/message';
import { BRIDGE_PANELS_SCRIPT } from './map/bridge/panels';
import { BRIDGE_PIN_SCRIPT } from './map/bridge/pin';
import { BRIDGE_POPUP_SCRIPT } from './map/bridge/popup';
import { BRIDGE_UI_BASE_SCRIPT } from './map/bridge/ui-base';

export {
  HOYOLAB_MAP_SETTING,
  HOYOLAB_MAP_TRACK_PLAYER_SETTING,
  HOYOLAB_MAP_BOUNDS_SETTING,
  HOYOLAB_MAP_OPACITY_SETTING,
  HOYOLAB_MAP_URL,
  HOYOLAB_MAP_PARTITION,
  HOYOLAB_MAP_TICK_MS,
  HOYOLAB_MAP_KEEPALIVE_MS,
  HOYOLAB_MAP_MIN_DISTANCE,
  HOYOLAB_MAP_MIN_INTERVAL_MS,
  HOYOLAB_MAP_DEFAULT_OPACITY,
  HOYOLAB_MAP_MIN_OPACITY,
  HOYOLAB_MAP_MAX_OPACITY,
  MINIMAP_HEADING_MIN_MOVE,
  MINIMAP_HEADING_BLEND,
} from './map/constants';
export {
  sanitizeHoyolabMapOpacity,
  shouldShowHoyolabMapWindow,
  capturePointToAtlas,
  hoyolabMapTarget,
  parseHoyolabAreas,
  findWholeMapArea,
  shouldCenterHoyolabMap,
  nextMinimapHeading,
  type WindowBounds,
  type HoyolabMapVisibilityInput,
  type HoyolabMapPoseInput,
  type HoyolabMapFocusPoint,
  type HoyolabArea,
} from './map/geometry';
export {
  HOYOLAB_MAP_DEFAULT_WIDTH,
  HOYOLAB_MAP_DEFAULT_HEIGHT,
  HOYOLAB_MAP_MIN_WIDTH,
  HOYOLAB_MAP_MAX_WIDTH,
  HOYOLAB_MAP_SIZE_STEP,
  HOYOLAB_MAP_ASPECT,
  hoyolabMapSizeForWidth,
  defaultHoyolabMapBounds,
  shrinkLegacyHoyolabMapBounds,
  sanitizeHoyolabMapBounds,
  placeHoyolabMapWindow,
  type HoyolabMapSize,
  type HoyolabMapPlacementInput,
} from './map/window';
export { isAllowedHoyolabUrl, isAllowedHoyolabAuthUrl } from './map/urls';

/** 접힌 상태 접기 버튼 높이/폭(DIP). */
export const HOYOLAB_MAP_COLLAPSED_BUTTON_HEIGHT = 44;
/** 접힌 셸 폭(DIP). 버튼 폭과 같게 줄여 버튼 오른쪽 게임 클릭이 창에 막히지 않게 한다. */
export const HOYOLAB_MAP_COLLAPSED_WIDTH = 18;
/** 접힌 셸의 위아래 투명 여백(DIP). macOS 창 모서리 둥글림이 버튼 테두리를 자르지 않게 한다. */
export const HOYOLAB_MAP_COLLAPSED_MARGIN = 14;
/** 접힌 오버레이 셸 높이(DIP). 버튼 높이 + 위아래 투명 여백. */
export const HOYOLAB_MAP_COLLAPSED_HEIGHT = HOYOLAB_MAP_COLLAPSED_BUTTON_HEIGHT + HOYOLAB_MAP_COLLAPSED_MARGIN * 2;

/** 펼친 셸 높이를 접힌 셸 세로 중앙 정렬에 맞춘 오프셋(DIP). */
export function collapsedShellOffset(expandedHeight: number): number {
  return Math.round((expandedHeight - HOYOLAB_MAP_COLLAPSED_HEIGHT) / 2);
}

/** 펼친 창 영역 기준으로 접힌 오버레이 셸 위치/크기를 계산한다. */
export function collapsedShellBounds(expanded: WindowBounds): WindowBounds {
  return {
    x: expanded.x,
    y: expanded.y + collapsedShellOffset(expanded.height),
    width: HOYOLAB_MAP_COLLAPSED_WIDTH,
    height: HOYOLAB_MAP_COLLAPSED_HEIGHT,
  };
}

const BRIDGE_SECTIONS: readonly string[] = [
  BRIDGE_CORE_SCRIPT,
  BRIDGE_DETAIL_SCRIPT,
  BRIDGE_FINDERS_SCRIPT,
  BRIDGE_FILTER_SCRIPT,
  BRIDGE_PIN_SCRIPT,
  BRIDGE_AREAS_SCRIPT,
  BRIDGE_UI_BASE_SCRIPT,
  BRIDGE_COLLAPSE_UI_SCRIPT,
  BRIDGE_PANELS_SCRIPT,
  BRIDGE_POPUP_SCRIPT,
  BRIDGE_MARKER_SCRIPT,
  BRIDGE_MESSAGE_SCRIPT,
  BRIDGE_EVENTS_SCRIPT,
  BRIDGE_API_SCRIPT,
  BRIDGE_FINALIZE_SCRIPT,
];

/**
 * HoYoLAB 페이지(main world)에 설치하는 브리지 스크립트.
 * 이 스크립트는 Vue internals를 읽어 Leaflet 지도 중심을 옮기고, 우클릭한 마커를
 * 화면 좌표로 찾아 preload에 point_id를 전달한다. 페이지가 개편되면 setCenter가
 * {ok:false}를 돌려주고 앱은 상태 로그만 남긴다(마커 오표시보다 안전).
 */
export function buildHoyolabPageBridgeScript(): string {
  return `(() => {\n${BRIDGE_SECTIONS.join('\n')}\n})()`;
}
