// HoYoLAB 지도 창 설정/추적/불투명도/방향 상수.
export const HOYOLAB_MAP_SETTING = 'hoyolab.map_window';
export const HOYOLAB_MAP_TRACK_PLAYER_SETTING = 'hoyolab.map_track_player';
export const HOYOLAB_MAP_BOUNDS_SETTING = 'hoyolab.map_window_bounds';
export const HOYOLAB_MAP_OPACITY_SETTING = 'hoyolab.map_window_opacity';
export const HOYOLAB_MAP_URL = 'https://act.hoyolab.com/ys/app/interactive-map/index.html?lang=ko-kr';
export const HOYOLAB_MAP_PARTITION = 'persist:hoyolab-map';

/** 지도 창 갱신 주기(ms). 미니맵 이동 추적(20fps)과 같은 20Hz로 따라간다. */
export const HOYOLAB_MAP_TICK_MS = 50;
/** 같은 위치라도 페이지 로딩/리사이즈 후 보정을 위해 이 간격마다 한 번 더 보낸다. */
export const HOYOLAB_MAP_KEEPALIVE_MS = 1000;
/** 이 거리(원격 px) 이상 움직였을 때만 지도를 다시 맞춘다. */
export const HOYOLAB_MAP_MIN_DISTANCE = 1;
/** tick이 50ms여도 페이지 호출 왕복 시간 때문에 다음 tick이 조금 일찍 와도 보낸다. */
export const HOYOLAB_MAP_MIN_INTERVAL_MS = 30;

/** 지도 창 불투명도 기본값(1 = 완전 불투명). */
export const HOYOLAB_MAP_DEFAULT_OPACITY = 0.8;
export const HOYOLAB_MAP_MIN_OPACITY = 0.3;
export const HOYOLAB_MAP_MAX_OPACITY = 1;

/** 미니맵 방향을 갱신할 최소 이동량(정규화 벡터 크기). */
export const MINIMAP_HEADING_MIN_MOVE = 0.08;
/** 이전 방향 벡터에 새 방향을 섞는 비율. */
export const MINIMAP_HEADING_BLEND = 0.35;
