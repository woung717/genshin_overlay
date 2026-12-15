// HoYoLAB 지도 창의 순수 계산/검증 로직.
// - 게임 미니맵/큰 지도 포즈(atlas)를 HoYoLAB 원격 좌표로 바꾼다.
// - 캐릭터가 움직일 때만 최대 20Hz로 지도 중심을 갱신한다.
// - 저장된 창 위치가 화면 밖으로 사라지지 않게 검증한다.
// 실제 BrowserWindow/페이지 제어는 main.ts가 담당하고, 이 파일은 Electron 없이 테스트 가능하다.
import { atlasCenter, atlasToHoyolab, type FocusPoint } from './browser-focus';
import type { Affine6 } from './projection';

export const HOYOLAB_MAP_SETTING = 'hoyolab.map_window';
export const HOYOLAB_MAP_FOLLOW_SETTING = 'hoyolab.map_window_follow';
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

/** 저장/입력된 불투명도를 안전 범위로 맞춘다. */
export function sanitizeHoyolabMapOpacity(value: unknown): number {
  const numeric = typeof value === 'number' && Number.isFinite(value)
    ? value
    : HOYOLAB_MAP_DEFAULT_OPACITY;
  const clamped = Math.min(HOYOLAB_MAP_MAX_OPACITY, Math.max(HOYOLAB_MAP_MIN_OPACITY, numeric));
  return Math.round(clamped * 100) / 100;
}

export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface HoyolabMapVisibilityInput {
  enabled: boolean;
  captureStarted: boolean;
  /** 사용자가 이번 세션에 지도 창 열기를 눌렀는가. */
  explicitOpen: boolean;
  mapOpen: boolean;
  /** 크기 슬라이더 조절 중 임시 표시. */
  preview: boolean;
  /** 게임 창이 최소화되어 캡처 화면이 없으면 오버레이 지도도 숨긴다. */
  gameMinimized?: boolean;
}

/** 지도 창 표시 규칙: 시작 시에는 숨김, 열기 버튼·캡처 시작·크기 미리보기만 표시한다. */
export function shouldShowHoyolabMapWindow(input: HoyolabMapVisibilityInput): boolean {
  // 게임이 최소화되면 그 위에 붙는 오버레이 지도도 의미가 없다(미리보기 포함).
  if (input.gameMinimized) return false;
  if (input.preview) return true;
  if (!input.enabled || input.mapOpen) return false;
  return input.captureStarted || input.explicitOpen;
}

export interface HoyolabMapPoseInput {
  mapId: number;
  mode: 'map' | 'minimap';
  /** 미니맵: 플레이어 atlas 좌표. */
  player?: { x: number; y: number } | null;
  /** 큰 지도: 캡처 → atlas affine. */
  affine?: Affine6 | null;
  /** 큰 지도: 캡처 px 기준 플레이어 마커. 없으면 화면 중심을 쓴다. */
  playerCapture?: { x: number; y: number } | null;
  captureWidth: number;
  captureHeight: number;
}

function finite(x: unknown): x is number {
  return typeof x === 'number' && Number.isFinite(x);
}

/** 캡처 px 점을 atlas로 투영한다. */
export function capturePointToAtlas(affine: Affine6, x: number, y: number): { x: number; y: number } | null {
  if (!affine.every(finite) || !finite(x) || !finite(y)) return null;
  const [a00, a01, tx, a10, a11, ty] = affine;
  const ax = a00 * x + a01 * y + tx;
  const ay = a10 * x + a11 * y + ty;
  return Number.isFinite(ax) && Number.isFinite(ay) ? { x: ax, y: ay } : null;
}

/** 현재 포즈에서 HoYoLAB 지도 중심 좌표를 계산한다. 지원하지 않는 지도/좌표는 null. */
export function hoyolabMapTarget(input: HoyolabMapPoseInput): FocusPoint | null {
  if (!Number.isSafeInteger(input.mapId) || input.mapId <= 0) return null;
  let atlas: { x: number; y: number } | null = null;
  if (input.mode === 'minimap') {
    if (!finite(input.player?.x) || !finite(input.player?.y)) return null;
    atlas = { x: input.player.x, y: input.player.y };
  } else if (input.affine) {
    atlas = input.playerCapture
      ? capturePointToAtlas(input.affine, input.playerCapture.x, input.playerCapture.y)
      : atlasCenter(input.affine, input.captureWidth, input.captureHeight);
  }
  if (!atlas) return null;
  const remote = atlasToHoyolab(input.mapId, atlas);
  return remote ? { mapId: input.mapId, x: remote.x, y: remote.y } : null;
}

export interface HoyolabMapFocusPoint extends FocusPoint {
  at: number;
}

/** HoYoLAB 지도 페이지의 지역(area) 선택 항목. 좌표는 페이지 Leaflet 좌표계다. */
export interface HoyolabArea {
  id: number;
  name: string;
  map_id: number;
  l_x: number;
  l_y: number;
  r_x: number;
  r_y: number;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** 페이지가 돌려준 지역 목록을 검증해 지도별 지역 선택에 쓸 수 있는 형태로 만든다. */
export function parseHoyolabAreas(value: unknown): HoyolabArea[] {
  const source = value && typeof value === 'object' && Array.isArray((value as { areas?: unknown }).areas)
    ? (value as { areas: unknown[] }).areas
    : Array.isArray(value) ? value : [];
  const areas: HoyolabArea[] = [];
  const seen = new Set<number>();
  for (const item of source) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const id = finiteNumber(row.id);
    const mapId = finiteNumber(row.map_id);
    const lX = finiteNumber(row.l_x);
    const lY = finiteNumber(row.l_y);
    const rX = finiteNumber(row.r_x);
    const rY = finiteNumber(row.r_y);
    if (id === null || !Number.isSafeInteger(id) || id < 0 || seen.has(id)) continue;
    if (mapId === null || !Number.isSafeInteger(mapId) || mapId <= 0) continue;
    if (lX === null || lY === null || rX === null || rY === null) continue;
    if (rX <= lX || rY <= lY) continue;
    seen.add(id);
    areas.push({
      id,
      name: typeof row.name === 'string' && row.name ? row.name : `지역 ${id}`,
      map_id: mapId,
      l_x: lX,
      l_y: lY,
      r_x: rX,
      r_y: rY,
    });
  }
  return areas;
}

/**
 * 지도 전체를 뜻하는 지역(id 0, 예: 티바트 전체)을 찾는다.
 * 지도 창의 지역 선택은 좌표로 자동 전환하지 않고 이 전체 지역으로 고정한다.
 * 전체 지역이 없는 지도(지역이 하나뿐인 지도 등)는 null을 돌려 페이지 기본 선택을 둔다.
 */
export function findWholeMapArea(
  areas: readonly HoyolabArea[],
  mapId: number,
): HoyolabArea | null {
  if (!Number.isSafeInteger(mapId) || mapId <= 0) return null;
  return areas.find((area) => area.map_id === mapId && area.id === 0) ?? null;
}

/** 너무 잦은 setView를 막고, 실제로 움직였거나 keepalive 시간이 지났을 때만 보낸다. */
export function shouldCenterHoyolabMap(
  previous: HoyolabMapFocusPoint | null,
  next: FocusPoint,
  now: number,
  minIntervalMs = HOYOLAB_MAP_MIN_INTERVAL_MS,
  minDistance = HOYOLAB_MAP_MIN_DISTANCE,
  keepAliveMs = HOYOLAB_MAP_KEEPALIVE_MS,
): boolean {
  if (!previous) return true;
  if (previous.mapId !== next.mapId) return true;
  if (!finite(now) || now < previous.at) return false;
  if (now - previous.at < minIntervalMs) return false;
  if (Math.hypot(next.x - previous.x, next.y - previous.y) >= minDistance) return true;
  return now - previous.at >= keepAliveMs;
}

/** 미니맵 이동 벡터에서 캐릭터 방향(위쪽=0°, 시계 방향)을 계산한다. */
export const MINIMAP_HEADING_MIN_MOVE = 0.08;
export const MINIMAP_HEADING_BLEND = 0.35;

/**
 * 미니맵 지형 이동량(dx,dy)의 증분에서 플레이어 이동 방향을 구한다.
 * 플레이어는 지형이 움직인 반대 방향으로 이동한다. 정지/미세 떨림이면 null을
 * 돌려 호출부가 마지막 방향을 유지하게 한다.
 */
export function nextMinimapHeading(
  previous: { x: number; y: number } | null,
  dx: number,
  dy: number,
): { vector: { x: number; y: number }; heading: number } | null {
  if (!finite(dx) || !finite(dy)) return null;
  const playerX = -dx;
  const playerY = -dy;
  const magnitude = Math.hypot(playerX, playerY);
  if (!finite(magnitude) || magnitude < MINIMAP_HEADING_MIN_MOVE) return null;
  const next = { x: playerX / magnitude, y: playerY / magnitude };
  let vector = next;
  const previousLength = previous ? Math.hypot(previous.x, previous.y) : 0;
  if (previous && finite(previousLength) && previousLength > 1e-6) {
    const old = { x: previous.x / previousLength, y: previous.y / previousLength };
    const dot = old.x * next.x + old.y * next.y;
    // 반대 방향으로 꺾으면 중간 각도로 돌지 않고 새 방향으로 바로 전환한다.
    const blend = dot < -0.2 ? 1 : MINIMAP_HEADING_BLEND;
    const vx = old.x * (1 - blend) + next.x * blend;
    const vy = old.y * (1 - blend) + next.y * blend;
    const length = Math.hypot(vx, vy);
    if (length > 1e-6) vector = { x: vx / length, y: vy / length };
  }
  return {
    vector,
    heading: (Math.atan2(vector.y, vector.x) * 180 / Math.PI + 90 + 360) % 360,
  };
}

/** 기본 창 크기. 이전 520×720/468×648보다 한 단계 더 줄인 값. */
export const HOYOLAB_MAP_DEFAULT_WIDTH = 432;
export const HOYOLAB_MAP_DEFAULT_HEIGHT = 600;
/** 접힌 상태 접기 버튼 높이/폭(DIP). */
export const HOYOLAB_MAP_COLLAPSED_BUTTON_HEIGHT = 44;
/** 접힌 셸 폭(DIP). 버튼 폭과 같게 줄여 버튼 오른쪽 게임 클릭이 창에 막히지 않게 한다. */
export const HOYOLAB_MAP_COLLAPSED_WIDTH = 18;
/** 접힌 셸의 위아래 투명 여백(DIP). macOS 창 모서리 둥글림이 버튼 테두리를 자르지 않게 한다. */
export const HOYOLAB_MAP_COLLAPSED_MARGIN = 14;
/** 접힌 오버레이 셸 높이(DIP). 버튼 높이 + 위아래 투명 여백. */
export const HOYOLAB_MAP_COLLAPSED_HEIGHT = HOYOLAB_MAP_COLLAPSED_BUTTON_HEIGHT + HOYOLAB_MAP_COLLAPSED_MARGIN * 2;
/** 크기 슬라이더 범위(DIP). 높이는 기본 비율(432:600)을 유지한다. */
export const HOYOLAB_MAP_MIN_WIDTH = 320;
export const HOYOLAB_MAP_MAX_WIDTH = 720;
export const HOYOLAB_MAP_SIZE_STEP = 4;
export const HOYOLAB_MAP_ASPECT = HOYOLAB_MAP_DEFAULT_WIDTH / HOYOLAB_MAP_DEFAULT_HEIGHT;

export interface HoyolabMapSize {
  width: number;
  height: number;
}

/**
 * 가로 폭 기준으로 기본 비율을 유지한 창 크기를 계산한다.
 * 화면 작업 영역이 작으면 높이가 넘치지 않도록 폭도 함께 줄인다.
 */
export function hoyolabMapSizeForWidth(
  requestedWidth: number,
  workArea?: { width: number; height: number } | null,
): HoyolabMapSize {
  const maxByWidth = workArea && workArea.width > 0 ? workArea.width - 24 : HOYOLAB_MAP_MAX_WIDTH;
  const maxByHeight = workArea && workArea.height > 0
    ? (workArea.height - 24) * HOYOLAB_MAP_ASPECT
    : HOYOLAB_MAP_MAX_WIDTH;
  const maxWidth = Math.max(
    HOYOLAB_MAP_MIN_WIDTH,
    Math.min(HOYOLAB_MAP_MAX_WIDTH, maxByWidth, maxByHeight),
  );
  const base = Number.isFinite(requestedWidth) ? requestedWidth : HOYOLAB_MAP_DEFAULT_WIDTH;
  const stepped = Math.round(Math.max(HOYOLAB_MAP_MIN_WIDTH, Math.min(maxWidth, base)) / HOYOLAB_MAP_SIZE_STEP) * HOYOLAB_MAP_SIZE_STEP;
  const width = Math.max(HOYOLAB_MAP_MIN_WIDTH, Math.min(maxWidth, stepped));
  return { width: Math.round(width), height: Math.round(width / HOYOLAB_MAP_ASPECT) };
}

/** 이전 기본 크기를 그대로 저장한 사용자 설정을 한 번만 줄인다. */
const LEGACY_HOYOLAB_MAP_SIZES: ReadonlyArray<readonly [number, number]> = [
  [520, 720],
  [468, 648],
];

/** 기본 창 위치: 화면 왼쪽에 완전히 붙이고 세로 중앙에 둔다. */
export function defaultHoyolabMapBounds(workArea: WindowBounds): WindowBounds {
  const margin = 8;
  const width = Math.max(320, Math.min(HOYOLAB_MAP_DEFAULT_WIDTH, workArea.width));
  const height = Math.max(280, Math.min(HOYOLAB_MAP_DEFAULT_HEIGHT, workArea.height - margin * 2));
  return {
    x: Math.round(workArea.x),
    y: Math.round(workArea.y + Math.max(0, (workArea.height - height) / 2)),
    width: Math.round(width),
    height: Math.round(height),
  };
}

/** 이전 기본 크기(520×720, 468×648)만 현재 기본 크기로 줄인다. 사용자가 직접 맞춘 크기는 유지. */
export function shrinkLegacyHoyolabMapBounds(bounds: WindowBounds): WindowBounds {
  if (LEGACY_HOYOLAB_MAP_SIZES.some(([w, h]) => bounds.width === w && bounds.height === h)) {
    return { ...bounds, width: HOYOLAB_MAP_DEFAULT_WIDTH, height: HOYOLAB_MAP_DEFAULT_HEIGHT };
  }
  return { ...bounds };
}

function overlap(a: WindowBounds, b: WindowBounds): { x: number; y: number } {
  return {
    x: Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)),
    y: Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)),
  };
}

/** 저장된 창 위치가 최소 일부라도 화면 안에 있는지 검증한다. 아니면 기본값으로 되돌린다. */
export function sanitizeHoyolabMapBounds(
  value: unknown,
  workAreas: WindowBounds[],
  fallback: WindowBounds,
  minVisible = 96,
): WindowBounds {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ...fallback };
  const v = value as Partial<WindowBounds>;
  const x = v.x, y = v.y, rawWidth = v.width, rawHeight = v.height;
  if (!finite(x) || !finite(y) || !finite(rawWidth) || !finite(rawHeight)) return { ...fallback };
  if (rawWidth < 320 || rawHeight < 240) return { ...fallback };
  const width = Math.round(Math.min(rawWidth, 1800));
  const height = Math.round(Math.min(rawHeight, 1400));
  const candidate: WindowBounds = { x: Math.round(x), y: Math.round(y), width, height };
  const visible = workAreas.some((area) => {
    const o = overlap(candidate, area);
    return o.x >= minVisible && o.y >= minVisible;
  });
  return visible ? candidate : { ...fallback };
}

export interface HoyolabMapPlacementInput {
  /** 게임 콘텐츠 화면 영역(DIP). */
  game: WindowBounds;
  mapOpen: boolean;
  /** 현재 창 크기(사용자가 조절한 크기를 유지한다). */
  size: { width: number; height: number };
  /** 창이 완전히 벗어나지 않도록 클램프할 디스플레이 작업 영역. */
  workArea?: WindowBounds | null;
  margin?: number;
}

/**
 * 게임 화면 기준으로 지도 창 위치를 계산한다.
 * - 월드에서는 게임 화면 왼쪽 가장자리에 완전히 붙인다.
 * - 큰 지도가 열려 있으면(지도 창을 숨기기 전) 게임 지도 영역 중앙.
 * - 크기는 유지하고, 작업 영역 안으로 클램프한다.
 */
export function placeHoyolabMapWindow(input: HoyolabMapPlacementInput): WindowBounds | null {
  const { game, size } = input;
  if (![game.x, game.y, game.width, game.height, size.width, size.height].every(finite)) return null;
  if (game.width < 64 || game.height < 64) return null;
  const width = Math.max(320, Math.min(size.width, 1800));
  const height = Math.max(240, Math.min(size.height, 1400));
  const margin = finite(input.margin) ? Math.max(0, input.margin) : 0;
  let x: number;
  let y: number;
  if (input.mapOpen) {
    x = game.x + (game.width - width) / 2;
    y = game.y + (game.height - height) / 2;
  } else {
    // 왼쪽에 완전히 붙이고 세로로만 게임 화면 중앙에 맞춘다.
    x = game.x + margin;
    y = game.y + (game.height - height) / 2;
  }
  if (input.workArea) {
    const wa = input.workArea;
    const maxX = wa.x + Math.max(0, wa.width - width);
    const maxY = wa.y + Math.max(8, wa.height - height - 8);
    // 왼쪽은 화면 경계에 여백 없이 붙일 수 있게 한다.
    x = Math.min(Math.max(x, wa.x), maxX);
    y = Math.min(Math.max(y, wa.y + 8), maxY);
  }
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

/** HoYoLAB 로그인/지도 페이지에서 허용할 HTTPS 도메인. */
export function isAllowedHoyolabUrl(value: unknown): boolean {
  if (typeof value !== 'string' || value.length > 4096) return false;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:') return false;
    return /(^|\.)(hoyolab\.com|hoyoverse\.com|mihoyo\.com)$/i.test(url.hostname);
  } catch {
    return false;
  }
}

/** HoYoLAB 로그인 페이지가 여는 외부 OAuth 제공자. 지도/관리 창의 로그인 팝업에만 쓴다. */
export function isAllowedHoyolabAuthUrl(value: unknown): boolean {
  if (typeof value !== 'string' || value.length > 4096) return false;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:') return false;
    return /(^|\.)(google\.com|googleusercontent\.com|apple\.com|facebook\.com|twitter\.com|x\.com)$/i.test(url.hostname);
  } catch {
    return false;
  }
}

/**
 * HoYoLAB 페이지(main world)에 설치하는 브리지 스크립트.
 * 이 스크립트는 Vue internals를 읽어 Leaflet 지도 중심을 옮기고, 우클릭한 마커를
 * 화면 좌표로 찾아 preload에 point_id를 전달한다. 페이지가 개편되면 setCenter가
 * {ok:false}를 돌려주고 앱은 상태 로그만 남긴다(마커 오표시보다 안전).
 */
export function buildHoyolabPageBridgeScript(): string {
  return String.raw`(() => {
  const KEY = '__genshinOverlayHoyolab';
  if (window[KEY]) {
    if (window[KEY].version === 21) return true;
    // 구버전 브리지는 이벤트 리스너를 깔끔히 제거할 수 없다. 페이지를 다시
    // 읽어 새 브리지만 설치되게 한다(앱은 로드 후 다시 주입한다).
    try { location.reload(); } catch (e) {}
    return false;
  }
  const post = (payload) => {
    try { window.postMessage(Object.assign({ __genshinOverlayHoyolab: true }, payload), location.origin); } catch (e) {}
  };
  // 숨김 로딩된 지도 창에서도 마커 말풍선 상세를 읽을 수 있게 공개 상세 API를
  // 페이지 컨텍스트에서 호출한다. 쿠키/토큰은 페이지 밖으로 내보내지 않는다.
  const DETAIL_API_BASE = 'https://sg-public-api-static.hoyolab.com/common/map_user/ys_obc';
  const DETAIL_APP_SN = 'ys_obc';
  const DETAIL_LANG = 'ko-kr';
  const DETAIL_CACHE_TTL_MS = 5 * 60 * 1000;
  const DETAIL_CACHE_MAX = 300;
  const detailCache = new Map();
  const fetchPointDetail = async (pointId) => {
    const cached = detailCache.get(pointId);
    if (cached && Date.now() - cached.at < DETAIL_CACHE_TTL_MS) return cached.value;
    const url = DETAIL_API_BASE + '/v1/map/point/info?app_sn=' + DETAIL_APP_SN
      + '&lang=' + DETAIL_LANG + '&point_id=' + encodeURIComponent(String(pointId));
    const controller = new AbortController();
    const timer = setTimeout(() => { try { controller.abort(); } catch (e) {} }, 6000);
    try {
      const response = await window.fetch(url, { credentials: 'include', signal: controller.signal });
      if (!response || !response.ok) throw new Error('HoYoLAB HTTP ' + (response ? response.status : 'error'));
      const data = await response.json();
      if (!data || data.retcode !== 0) throw new Error('HoYoLAB ' + (data ? data.retcode : 'error'));
      const info = data.data && data.data.info;
      if (!info || typeof info !== 'object' || Number(info.id) !== pointId) {
        throw new Error('HoYoLAB 마커 상세 응답이 비어 있음');
      }
      const labelId = Number(info.label_id);
      const content = typeof info.content === 'string' ? info.content.slice(0, 20000) : '';
      const rawImg = typeof info.img === 'string' ? info.img.trim() : '';
      const img = rawImg.length > 0 && rawImg.length <= 2048 && rawImg.toLowerCase().startsWith('https://')
        ? rawImg : null;
      const value = {
        point_id: pointId,
        label_id: Number.isSafeInteger(labelId) && labelId > 0 ? labelId : null,
        content,
        img,
        last_update_time: typeof data.data.last_update_time === 'string'
          ? data.data.last_update_time.slice(0, 80) : null,
      };
      detailCache.set(pointId, { at: Date.now(), value });
      if (detailCache.size > DETAIL_CACHE_MAX) {
        const oldest = detailCache.keys().next().value;
        if (oldest !== undefined) detailCache.delete(oldest);
      }
      return value;
    } finally {
      clearTimeout(timer);
    }
  };
  const detail = async (pointIdInput) => {
    const pointId = Number(pointIdInput);
    try {
      if (!Number.isSafeInteger(pointId) || pointId <= 0) throw new Error('마커 ID 오류');
      const value = await fetchPointDetail(pointId);
      return Object.assign({ ok: true }, value);
    } catch (error) {
      return {
        ok: false,
        ...(Number.isSafeInteger(pointId) && pointId > 0 ? { point_id: pointId } : {}),
        content: '',
        img: null,
        error: String(error),
      };
    }
  };
  const findRoot = () => {
    for (const selector of ['#root', '#app']) {
      const el = document.querySelector(selector);
      if (el && el.__vue__) return el.__vue__;
    }
    return null;
  };
  const routeMapId = (root) => {
    const route = Number(root && root.$router && root.$router.currentRoute && root.$router.currentRoute.params && root.$router.currentRoute.params.mapId);
    if (Number.isSafeInteger(route) && route > 0) return route;
    if (!root) return null;
    const queue = [root];
    const seen = new Set();
    let budget = 4000;
    while (queue.length && budget-- > 0) {
      const node = queue.shift();
      if (!node || typeof node !== 'object' || seen.has(node)) continue;
      seen.add(node);
      const id = Number(node.currentMapId);
      if (Number.isSafeInteger(id) && id > 0) return id;
      for (const child of node.$children || []) queue.push(child);
    }
    return null;
  };
  const findMapComponent = (root, mapId) => {
    if (!root) return null;
    const wildcard = !Number.isSafeInteger(mapId) || mapId <= 0;
    const queue = [root];
    const seen = new Set();
    const route = routeMapId(root);
    const routeMatches = route === mapId || wildcard;
    let fallback = null;
    let budget = 4000;
    while (queue.length && budget-- > 0) {
      const node = queue.shift();
      if (!node || typeof node !== 'object' || seen.has(node)) continue;
      seen.add(node);
      if (node.map && typeof node.map.setView === 'function') {
        if (wildcard) return node;
        if (Number(node.currentMapId) === mapId) return node;
        if (!fallback && routeMatches) fallback = node;
      }
      for (const child of node.$children || []) queue.push(child);
    }
    return fallback;
  };
  const findMarkerComponent = (root, mapId) => {
    if (!root) return null;
    const wildcard = !Number.isSafeInteger(mapId) || mapId <= 0;
    const queue = [root];
    const seen = new Set();
    const route = routeMapId(root);
    let best = null;
    let bestScore = -Infinity;
    let budget = 5000;
    while (queue.length && budget-- > 0) {
      const node = queue.shift();
      if (!node || typeof node !== 'object' || seen.has(node)) continue;
      seen.add(node);
      if (Array.isArray(node.markerList) && node.markerList.length > 0) {
        let score = 0;
        const current = Number(node.currentMapId);
        if (wildcard && node.map) score += 100;
        else if (current === mapId) score += 100;
        else if (route === mapId && node.map) score += 20;
        score += Math.min(node.markerList.length, 8000) / 10000;
        if (score > bestScore) { best = node; bestScore = score; }
      }
      for (const child of node.$children || []) queue.push(child);
    }
    return best;
  };
  const findFilterPanelComponent = (root) => {
    if (!root) return null;
    const queue = [root];
    const seen = new Set();
    let best = null;
    let bestScore = -Infinity;
    let budget = 4000;
    while (queue.length && budget-- > 0) {
      const node = queue.shift();
      if (!node || typeof node !== 'object' || seen.has(node)) continue;
      seen.add(node);
      if (Array.isArray(node.filteredMarkerTypesData) && typeof node.toggleLayer === 'function') {
        let score = node.filteredMarkerTypesData.length > 0 ? 1 : 0;
        if (node.$el && node.$el.isConnected === false) score -= 10;
        if (score > bestScore) { best = node; bestScore = score; }
      }
      for (const child of node.$children || []) queue.push(child);
    }
    return best;
  };
  const readFilterLabels = (component) => {
    if (!component || !Array.isArray(component.filteredMarkerTypesData)) return null;
    const labels = [];
    const groups = [];
    for (const group of component.filteredMarkerTypesData) {
      if (!group || typeof group !== 'object') continue;
      let groupVisible = null;
      let leafCount = 0;
      for (const child of Array.isArray(group.children) ? group.children : []) {
        if (!child || typeof child !== 'object') continue;
        const id = Number(child.id);
        if (!Number.isSafeInteger(id) || id <= 0) continue;
        if (typeof child.layerVisible !== 'boolean') continue;
        if (labels.length >= 4000) break;
        labels.push({ label_id: id, visible: child.layerVisible, name: typeof child.name === 'string' ? child.name.slice(0, 80) : null });
        groupVisible = groupVisible === null ? child.layerVisible : groupVisible && child.layerVisible;
        leafCount += 1;
      }
      const groupId = Number(group.id);
      if (leafCount > 0 && groupVisible !== null && Number.isSafeInteger(groupId) && groupId > 0) {
        groups.push({ label_id: groupId, visible: groupVisible, name: typeof group.name === 'string' ? group.name.slice(0, 80) : null });
      }
    }
    return labels.length ? { labels, groups } : null;
  };
  // 표시 선택 변경 이벤트 훅: 패널의 토글 메서드를 감싸 변경이 있을 때만 메인에 알린다.
  // $watch deep은 쓰지 않는다. leaf 노드의 group2(Leaflet 마커 배열)까지 traverse하면
  // Vue 스케줄러가 멈춰 팝업 렌더링이 끊길 수 있다(브라우저 팝업에서 실제로 관찰됨).
  // 훅 설치 직후 베이스라인을 한 번 보내고 이후에는 실제 변경(서명 변화)만 보낸다.
  let hookedFilterPanel = null;
  let lastEmittedFilterSignature = null;
  let lastFilterEnsureAt = 0;
  let filterEmitTimer = null;
  let filterPanelObserver = null;
  const emitFilterLabelsChanged = () => {
    let root = null;
    let snapshot = null;
    try {
      root = findRoot();
      snapshot = root ? readFilterLabels(findFilterPanelComponent(root)) : null;
    } catch (e) { return false; }
    if (!root || !snapshot) return false;
    const signature = snapshot.labels.map((row) => row.label_id + ':' + (row.visible ? 1 : 0)).join(',');
    if (signature === lastEmittedFilterSignature) return true;
    const payload = { type: 'labels_changed', labels: snapshot.labels, groups: snapshot.groups, page_map_id: routeMapId(root) };
    if (lastEmittedFilterSignature === null) payload.baseline = true;
    lastEmittedFilterSignature = signature;
    post(payload);
    return true;
  };
  const scheduleEmitFilterLabelsChanged = () => {
    if (filterEmitTimer !== null) clearTimeout(filterEmitTimer);
    filterEmitTimer = setTimeout(() => { filterEmitTimer = null; emitFilterLabelsChanged(); }, 80);
  };
  const stopFilterPanelObserver = () => {
    if (!filterPanelObserver) return;
    try { filterPanelObserver.disconnect(); } catch (e) {}
    filterPanelObserver = null;
  };
  // 패널이 아직 없을 때 DOM 등장을 지켜본다. 설치에 성공하면 관찰을 멈춘다.
  const startFilterPanelObserver = () => {
    if (filterPanelObserver || typeof MutationObserver !== 'function') return;
    try {
      filterPanelObserver = new MutationObserver(() => {
        try {
          if (!document.querySelector('.filter-panel')) return;
        } catch (e) { return; }
        if (ensureFilterPanelHook()) stopFilterPanelObserver();
      });
      filterPanelObserver.observe(document.documentElement, { childList: true, subtree: true });
    } catch (e) { filterPanelObserver = null; }
  };
  const wrapFilterToggleMethods = (panel) => {
    const wrap = (name) => {
      const original = panel[name];
      if (typeof original !== 'function') return;
      panel[name] = async function wrappedToggle() {
        const result = await original.apply(panel, arguments);
        scheduleEmitFilterLabelsChanged();
        return result;
      };
    };
    wrap('toggleLayer');
    wrap('toggleLayerById');
    wrap('toggleLayerWithoutChangingQuery');
  };
  const ensureFilterPanelHook = () => {
    // 설치/이벤트 경로에서 호출되므로 예외를 밖으로 내보내지 않는다(브리지 설치 중단 방지).
    try {
      if (hookedFilterPanel) {
        try {
          const el = document.querySelector('.filter-panel');
          if (el && el.__vue__ === hookedFilterPanel) {
            stopFilterPanelObserver();
            return true;
          }
        } catch (e) {}
      }
      const root = findRoot();
      if (!root) return false;
      const component = findFilterPanelComponent(root);
      if (!component) return false;
      if (hookedFilterPanel === component) {
        stopFilterPanelObserver();
        return true;
      }
      hookedFilterPanel = component;
      lastEmittedFilterSignature = null;
      lastFilterEnsureAt = Date.now();
      wrapFilterToggleMethods(component);
      emitFilterLabelsChanged();
      stopFilterPanelObserver();
      return true;
    } catch (e) { return false; }
  };
  // 사이트 핀/언핀(수집 marked) 변경 훅: Vuex markPointList 커밋을 구독해
  // 추가/제거된 point_id만 메인에 알린다(앱 수집 기록 동기화 및 다른 페이지 반영용).
  // 설치 시점 목록은 베이스라인으로 삼아 보내지 않는다. 앱이 적용한 변경은 suppress로 제외한다.
  let pinWatchStore = null;
  let pinSnapshot = null;
  let suppressPinWatch = false;
  let lastUserInputAt = 0;
  const snapshotPinRecords = (list) => {
    const map = new Map();
    if (Array.isArray(list)) {
      for (const row of list) {
        if (!row || typeof row !== 'object') continue;
        const id = Number(row.point_id);
        if (!Number.isSafeInteger(id) || id <= 0) continue;
        const labelId = Number(row.label_id);
        const recordId = Number(row.id);
        map.set(id, {
          point_id: id,
          ...(Number.isSafeInteger(labelId) && labelId > 0 ? { label_id: labelId } : {}),
          ...(Number.isSafeInteger(recordId) && recordId > 0 ? { id: recordId } : {}),
        });
      }
    }
    return map;
  };
  // 팝업을 닫기 전에 Leaflet 마커의 marked 상태를 직접 반영한다. 사이트의 팝업
  // 컴포넌트는 marked 변경을 watch해서 아이콘 투명도를 바꾸는데, 커밋 직후 팝업을
  // 닫아 버리면 컴포넌트가 파괴되어 watch가 실행되지 않고 마커가 불투명하게 남는다.
  const applyPinMarkerState = (root, next) => {
    try {
      const mapId = routeMapId(root);
      const component = findMarkerComponent(root, mapId === null ? 0 : mapId);
      if (!component || !Array.isArray(component.markerList)) return;
      const getters = root && root.$store && root.$store.getters;
      const markedOpacity = Number(getters && getters.markedMarkerOpacity);
      const layers = new Set();
      for (const item of component.markerList) {
        const marker = item && item.marker;
        if (!marker || typeof marker.setMarkedState !== 'function') continue;
        const pointId = Number(item && item.id);
        const row = next.get(pointId);
        if (row) {
          const recordId = Number(row.id) || 1;
          if (!marker.marked) marker.setMarkedState('marked', recordId);
          // 팝업이 열린 마커는 selected 상태라 setMarkedState가 투명도를 미루므로
          // 팝업을 닫기 전에 직접 반영해 사용자가 즉시 변화를 볼 수 있게 한다.
          if (Number.isFinite(markedOpacity) && typeof marker.setOpacity === 'function') marker.setOpacity(markedOpacity);
        } else if (marker.marked) {
          marker.setMarkedState('default');
          if (typeof marker.setOpacity === 'function') marker.setOpacity(1);
        }
        const map = marker._map || (component && component.map);
        if (map && map.ciLayer && typeof map.ciLayer.throttleReset === 'function') layers.add(map.ciLayer);
      }
      if (component.ciLayer && typeof component.ciLayer.throttleReset === 'function') layers.add(component.ciLayer);
      for (const layer of layers) layer.throttleReset();
    } catch (e) {}
  };
  const closeMarkerPopup = (root) => {
    // 핀/언핀 버튼은 마커 말풍선 안에 있다. 사이트가 상태를 갱신하면 말풍선이
    // 지도를 가리지 않도록 Leaflet 팝업을 닫는다(모바일 팝업도 popupclose에서 정리됨).
    try {
      const mapId = routeMapId(root);
      const component = findMapComponent(root, mapId === null ? 0 : mapId);
      const markerComponent = findMarkerComponent(root, mapId === null ? 0 : mapId);
      const map = (markerComponent && markerComponent.map) || (component && component.map) || null;
      if (map && typeof map.closePopup === 'function') {
        map.closePopup();
        return;
      }
      const list = (markerComponent && Array.isArray(markerComponent.markerList))
        ? markerComponent.markerList
        : (component && Array.isArray(component.markerList) ? component.markerList : []);
      for (const item of list) {
        const marker = item && item.marker;
        if (!marker || typeof marker.closePopup !== 'function') continue;
        try {
          if (typeof marker.isPopupOpen === 'function' && !marker.isPopupOpen()) continue;
          marker.closePopup();
        } catch (e) {}
      }
    } catch (e) {}
  };
  const emitPinDiff = (root, next) => {
    if (!pinSnapshot) { pinSnapshot = next; return; }
    const mapId = routeMapId(root);
    if (!Number.isSafeInteger(mapId) || mapId <= 0) { pinSnapshot = next; return; }
    // 초기 지도 로딩/재조회로 전체 목록이 들어오는 커밋은 사용자 핀 변경이 아니다.
    const recentInput = lastUserInputAt > 0 && Date.now() - lastUserInputAt < 15000;
    if (!recentInput) { pinSnapshot = next; return; }
    let changed = false;
    for (const [id, row] of next) {
      if (!pinSnapshot.has(id)) {
        changed = true;
        post({
          type: 'pin_changed', map_id: mapId, point_id: id, marked: true,
          ...(row.label_id ? { label_id: row.label_id } : {}),
          ...(row.id ? { record_id: row.id } : {}),
        });
      }
    }
    for (const id of pinSnapshot.keys()) {
      if (!next.has(id)) {
        changed = true;
        post({ type: 'pin_changed', map_id: mapId, point_id: id, marked: false });
      }
    }
    pinSnapshot = next;
    if (changed) {
      applyPinMarkerState(root, next);
      closeMarkerPopup(root);
    }
  };
  const ensurePinWatch = () => {
    // 필터 훅과 같은 이유로 예외를 밖으로 내보내지 않는다.
    try {
      const root = findRoot();
      if (!root) return false;
      const store = root.$store;
      if (!store || typeof store.subscribe !== 'function') return false;
      if (pinWatchStore === store) return true;
      pinWatchStore = store;
      pinSnapshot = Array.isArray(store.state && store.state.markPointList)
        ? snapshotPinRecords(store.state.markPointList) : null;
      store.subscribe((mutation, state) => {
        try {
          if (!mutation || mutation.type !== 'updateMarkPointList') return;
          const list = state && state.markPointList;
          const next = snapshotPinRecords(list);
          if (suppressPinWatch || window.__genshinOverlaySuppressPinWatch === true) { pinSnapshot = next; return; }
          emitPinDiff(findRoot(), next);
        } catch (e) {}
      });
      return true;
    } catch (e) { return false; }
  };
  // 페이지 번들이 비동기로 Vue를 마운트하면 설치 시점에는 #root.__vue__가 없을 수
  // 있다. 그 상태로 두면 사용자가 핀/언핀을 눌러도 구독이 없어 앱에 전달되지 않으므로,
  // 루트가 나타날 때까지 짧게 재시도한다(약 60초 후에는 상호작용 경로가 다시 시도).
  let pinWatchRetryTimer = 0;
  let pinWatchRetryCount = 0;
  const ensurePinWatchSoon = () => {
    if (ensurePinWatch()) {
      if (pinWatchRetryTimer) { clearTimeout(pinWatchRetryTimer); pinWatchRetryTimer = 0; }
      return true;
    }
    if (pinWatchRetryTimer || pinWatchRetryCount >= 80) return false;
    pinWatchRetryTimer = setTimeout(() => {
      pinWatchRetryTimer = 0;
      pinWatchRetryCount += 1;
      ensurePinWatchSoon();
    }, 750);
    return false;
  };
  const findAreaComponent = (root) => {
    if (!root) return null;
    const queue = [root];
    const seen = new Set();
    let budget = 5000;
    while (queue.length && budget-- > 0) {
      const node = queue.shift();
      if (!node || typeof node !== 'object' || seen.has(node)) continue;
      seen.add(node);
      const methods = node.$options && node.$options.methods;
      if (methods && typeof methods.switchArea === 'function' && Array.isArray(node.areaList)) return node;
      for (const child of node.$children || []) queue.push(child);
    }
    return null;
  };
  const currentArea = (root, component) => {
    let area = component && component.activeArea;
    if (!area) {
      const state = root && root.$store && root.$store.state;
      area = state && state.areaInfo;
    }
    if (!area) area = component && component.$store && component.$store.state && component.$store.state.areaInfo;
    if (!area || !Number.isSafeInteger(Number(area.id))) return null;
    return {
      id: Number(area.id),
      name: typeof area.name === 'string' ? area.name : null,
      map_id: Number.isSafeInteger(Number(area.map_id)) ? Number(area.map_id) : null,
    };
  };
  const areaPayload = (area) => ({
    id: Number(area.id),
    name: typeof area.name === 'string' ? area.name : null,
    map_id: Number(area.map_id),
    l_x: Number(area.l_x),
    l_y: Number(area.l_y),
    r_x: Number(area.r_x),
    r_y: Number(area.r_y),
  });
  const state = () => {
    const root = findRoot();
    if (!root) return null;
    ensurePinWatch();
    const mapId = routeMapId(root);
    const component = findMapComponent(root, mapId === null ? 0 : mapId);
    const markerComponent = findMarkerComponent(root, mapId === null ? 0 : mapId);
    const map = (markerComponent && markerComponent.map) || (component && component.map) || null;
    if (map) ensurePopupHook(map);
    disablePopupAutoPan(markerComponent);
    collapseFilterPanelOnce({ root, component, markerComponent });
    return { root, mapId, component, markerComponent, map };
  };
  let pauseUntil = 0;
  let markerContainer = null;
  let popupOpen = false;
  let popupHookMap = null;
  let popupHookRetryTimer = 0;
  let popupHookRetryCount = 0;
  let popupAutoPanDisabled = false;
  let imageViewer = null;
  let filterCollapseDone = false;
  // HoYoLAB 데스크톱 필터 패널의 고정 폭(px). 창이 이보다 좁으면 같은 비율로
  // 줄여 항목이 잘리지 않게 하고, 넓을 때는 사이트 원래 크기를 유지한다.
  const PANEL_BASE_WIDTH = 415;
  const pause = () => { pauseUntil = Date.now() + 1200; };
  const toast = (text) => {
    try {
      const id = 'genshin-overlay-hoyolab-toast';
      let el = document.getElementById(id);
      if (!el) {
        el = document.createElement('div');
        el.id = id;
        el.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:2147483647;padding:8px 14px;border-radius:8px;background:rgba(15,18,22,.92);color:#e7f2ee;font:13px system-ui;border:1px solid rgba(125,238,192,.5);pointer-events:none;transition:opacity .2s;';
        (document.body || document.documentElement).appendChild(el);
      }
      el.textContent = text;
      el.style.opacity = '1';
      if (el.__hideTimer) clearTimeout(el.__hideTimer);
      el.__hideTimer = setTimeout(() => { el.style.opacity = '0'; }, 1600);
    } catch (e) {}
  };
  // 오버레이 지도 창 위쪽의 반투명 접기/펼치기 버튼. 창은 위쪽 가장자리를
  // 유지한 채 높이만 접히고 페이지 뷰는 펼친 크기를 유지하므로, 이 버튼은
  // 접힌 동안에도 화면 맨 위에 남아 다시 펼칠 수 있다.
  let collapseState = { collapsed: false, hidden: false };
  let collapseButton = null;
  const installCollapseButton = () => {
    try {
      if (!document.getElementById('genshin-overlay-map-collapse-style')) {
        const style = document.createElement('style');
        style.id = 'genshin-overlay-map-collapse-style';
        // 접힌 동안에는 페이지(지도/패널/배경)를 완전히 숨기고 맨 위 버튼만 남긴다.
        // visibility만 바꿔 레이아웃/지도 상태는 유지한다(펼칠 때 재계산 없음).
        // body 자체를 hidden으로 두면 shadow DOM·중첩 루트까지 한 번에 가려진다.
        style.textContent = ''
          + 'html.genshin-overlay-map-collapsed,html.genshin-overlay-map-collapsed body{background:transparent!important;}'
          + 'html.genshin-overlay-map-collapsed body{visibility:hidden!important;}'
          + 'html.genshin-overlay-map-collapsed body::before,html.genshin-overlay-map-collapsed body::after{visibility:hidden!important;content:none!important;}'
          // visibility는 자손이 visible로 덮어쓸 수 있으므로, 루트 컴포넌트 전체를
          // opacity:0으로도 확실히 가린다(자손 opacity로는 되돌릴 수 없다).
          + 'html.genshin-overlay-map-collapsed body>*:not(#genshin-overlay-map-collapse){visibility:hidden!important;opacity:0!important;pointer-events:none!important;}'
          // 펼친 창에서는 왼쪽 가장자리 정중앙의 세로 탭으로 붙어 있고, 접힌
          // 셸에서도 같은 세로 탭이 유지되게 한다. 셸 위아래에 투명 여백(14px)을
          // 두어 창 모서리 둥글림이 버튼 테두리를 자르지 않게 하고, 버튼 자체는
          // 왼쪽이 평평하고 오른쪽 모서리만 둥글게 유지한다.
          + 'html.genshin-overlay-map-collapsed>body>#genshin-overlay-map-collapse,html.genshin-overlay-map-collapsed #genshin-overlay-map-collapse{visibility:visible!important;opacity:1!important;pointer-events:auto!important;top:14px!important;transform:none!important;border-left:0!important;border-right:1px solid rgba(125,238,192,.45)!important;border-radius:0 7px 7px 0!important;}';
        (document.head || document.documentElement).appendChild(style);
      }
      if (collapseButton && collapseButton.isConnected !== false) return collapseButton;
      const id = 'genshin-overlay-map-collapse';
      let el = document.getElementById(id);
      if (!el) {
        el = document.createElement('button');
        el.id = id;
        el.type = 'button';
        el.style.cssText = 'position:fixed;top:50%;left:0;transform:translateY(-50%);z-index:2147483645;display:flex;align-items:center;justify-content:center;box-sizing:border-box;width:18px;height:44px;padding:0;border:1px solid rgba(125,238,192,.45);border-left:0;border-radius:0 7px 7px 0;background:rgba(15,18,22,.5);color:#e7f2ee;font:10px/1 system-ui;cursor:pointer;backdrop-filter:blur(4px);opacity:.8;';
        el.setAttribute('aria-label', '지도 창 접기');
        el.title = '지도 창 접기';
        el.textContent = '◀';
        if (typeof el.addEventListener === 'function') {
          el.addEventListener('click', (event) => {
            try { event.preventDefault(); event.stopPropagation(); } catch (e) {}
            if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
            post({ type: 'collapse_toggle' });
          });
          el.addEventListener('pointerdown', (event) => {
            try { event.stopPropagation(); } catch (e) {}
          });
        }
        (document.body || document.documentElement).appendChild(el);
      }
      collapseButton = el;
      return el;
    } catch (e) { return null; }
  };
  const applyCollapseState = (next) => {
    try {
      if (next && typeof next === 'object') {
        collapseState = {
          collapsed: next.collapsed === true,
          hidden: next.hidden === true,
        };
      }
      const el = installCollapseButton();
      if (!el) return;
      const collapsed = collapseState.collapsed && !collapseState.hidden;
      el.style.display = collapseState.hidden ? 'none' : 'flex';
      el.textContent = collapsed ? '▶' : '◀';
      const label = collapsed ? '지도 창 펼치기' : '지도 창 접기';
      el.setAttribute('aria-label', label);
      el.title = label;
      const root = document.documentElement;
      if (root && root.classList) {
        if (collapsed) root.classList.add('genshin-overlay-map-collapsed');
        else root.classList.remove('genshin-overlay-map-collapsed');
      }
    } catch (e) {}
  };
  const installPopupStyle = () => {
    try {
      if (document.getElementById('genshin-overlay-map-popup-style')) return;
      const style = document.createElement('style');
      style.id = 'genshin-overlay-map-popup-style';
      style.textContent = ''
        + '.genshin-overlay-map-popup{max-width:calc(100vw - 8px)!important;}'
        + '.genshin-overlay-map-popup .leaflet-popup-content-wrapper{max-height:calc(100vh - 20px);overflow:hidden;}'
        + '.genshin-overlay-map-popup .leaflet-popup-content{max-width:calc(100vw - 36px)!important;max-height:calc(100vh - 64px);overflow-y:auto;overflow-x:hidden;margin:8px 6px!important;}'
        + '.genshin-overlay-map-popup .map-popup{width:min(310px,calc(100vw - 52px))!important;font-size:12px!important;padding:8px 10px!important;}'
        + '.genshin-overlay-map-popup .map-popup h4{font-size:14px;line-height:18px;}'
        + '.genshin-overlay-map-popup .map-popup__desc{font-size:12px;line-height:17px;}'
        + '.genshin-overlay-map-popup .map-popup__content{height:auto!important;max-height:28vh;overflow-y:auto;}'
        + '.genshin-overlay-map-popup .map-popup__img{max-width:100%!important;max-height:140px!important;width:auto!important;height:auto!important;display:block;margin:0 auto;cursor:zoom-in;}'
        + '.genshin-overlay-map-popup .map-popup__desc{white-space:pre-wrap;}'
        + '.genshin-overlay-map-popup .leaflet-popup-close-button{display:block!important;}'
        + '#genshin-overlay-image-viewer{position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;background:rgba(6,8,10,.9);cursor:zoom-out;}'
        + '#genshin-overlay-image-viewer img{max-width:96vw;max-height:92vh;width:auto;height:auto;object-fit:contain;box-shadow:0 8px 32px rgba(0,0,0,.6);}'
        + '#genshin-overlay-image-viewer button{position:absolute;top:8px;right:10px;width:32px;height:32px;border:1px solid rgba(125,238,192,.6);border-radius:16px;background:rgba(15,18,22,.85);color:#e7f2ee;font:20px/30px system-ui;cursor:pointer;}';
      (document.head || document.documentElement).appendChild(style);
    } catch (e) {}
  };
  const installPanelScaleStyle = () => {
    try {
      if (document.getElementById('genshin-overlay-map-layout-style')) return;
      const style = document.createElement('style');
      style.id = 'genshin-overlay-map-layout-style';
      // zoom은 레이아웃과 클릭 좌표를 함께 축소하므로 패널 안의 항목/스크롤이
      // 그대로 동작한다. 높이는 역수로 늘려 축소 후에도 창 높이를 채운다.
      // 펼친 패널의 접기 탭은 사이트 기본값(오른쪽 바깥)이면 좁은 창에서
      // 화면 밖으로 나가므로, 펼친 동안만 패널 안쪽으로 옮긴다. 접힌 상태의
      // 좁은 탭은 원래 위치가 창 안에 들어오므로 건드리지 않는다.
      style.textContent = ''
        + ':root{--genshin-overlay-panel-scale:1;--genshin-overlay-panel-inverse:1;}'
        + '.filter-panel{zoom:var(--genshin-overlay-panel-scale)!important;height:calc(100vh * var(--genshin-overlay-panel-inverse))!important;}'
        + '.filter-panel:not(.filter-panel--hidden) .filter-panel__fold{right:0!important;z-index:2!important;}';
      (document.head || document.documentElement).appendChild(style);
    } catch (e) {}
  };
  let lastPanelViewportWidth = 0;
  const applyPanelScale = () => {
    try {
      const raw = Number(window.innerWidth);
      const width = Number.isFinite(raw) && raw > 0 ? raw : 432;
      if (width === lastPanelViewportWidth) return;
      lastPanelViewportWidth = width;
      const ratio = Math.max(0.6, Math.min(1, width / PANEL_BASE_WIDTH));
      const root = document.documentElement;
      if (!root || !root.style || typeof root.style.setProperty !== 'function') return;
      // rAF는 숨겨진 지도 창에서 스로틀링되어 크기 변경을 놓칠 수 있다. resize
      // 이벤트는 브라우저가 이미 합쳐서 보내므로 CSS 변수 두 개는 바로 쓴다.
      root.style.setProperty('--genshin-overlay-panel-scale', String(ratio));
      root.style.setProperty('--genshin-overlay-panel-inverse', String(1 / ratio));
    } catch (e) {}
  };
  const closeImageViewer = () => {
    if (imageViewer && imageViewer.parentNode) imageViewer.parentNode.removeChild(imageViewer);
    imageViewer = null;
  };
  const showImageViewer = (src) => {
    if (!src) return;
    closeImageViewer();
    const viewer = document.createElement('div');
    viewer.id = 'genshin-overlay-image-viewer';
    const img = document.createElement('img');
    img.alt = '';
    img.src = src;
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = '×';
    close.setAttribute('aria-label', '닫기');
    viewer.appendChild(img);
    viewer.appendChild(close);
    viewer.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.target === viewer || event.target === close) closeImageViewer();
    }, true);
    document.addEventListener('keydown', function onKey(event) {
      if (event.key === 'Escape') {
        closeImageViewer();
        document.removeEventListener('keydown', onKey, true);
      }
    }, true);
    (document.body || document.documentElement).appendChild(viewer);
    imageViewer = viewer;
  };
  const adjustPopup = (popup) => {
    if (!popup || !popup.options) return;
    try {
      installPopupStyle();
      popup.options.offset = { x: 0, y: 7 };
      popup.options.minWidth = Math.min(310, Math.max(220, window.innerWidth - 52));
      popup.options.maxWidth = Math.max(240, Math.min(330, window.innerWidth - 44));
      // 지도 중심을 팝업에 맞춰 pan하면 클릭할 때마다 화면이 밀린다.
      // autoPan을 끄고 팝업 요소만 창 안으로 이동시킨다.
      popup.options.autoPan = false;
      popup.options.className = 'genshin-overlay-map-popup';
      // popupopen 리스너가 사이트의 팝업 내용 마운트보다 먼저 실행될 수 있다.
      // 그때 한 번만 확인하고 포기하면 좁은 창에서 사이트 CSS가 Leaflet 팝업을
      // 숨긴 채로 남아 말풍선이 보이지 않는다. 내용이 준비될 때까지 짧게 재시도한다.
      const applyPopupLayout = (attempt) => {
        try {
          const container = popup._container;
          if (typeof popup.isOpen === 'function' && !popup.isOpen()) return;
          if (!container || container.isConnected === false) {
            if (attempt < 20) setTimeout(() => applyPopupLayout(attempt + 1), 50);
            return;
          }
          // 좁은 화면에서는 사이트가 Leaflet 팝업을 CSS로 숨기고 모바일 팝업을
          // 따로 띄운다. 모바일 팝업이 있으면 그쪽을 그대로 쓰고, 데스크톱
          // 팝업만 있으면 현재 창 크기에 맞춰 표시한다.
          if (document.querySelector('.mhy-map-popup-mobile')) return;
          if (!container.querySelector('.map-popup')) {
            if (attempt < 20) setTimeout(() => applyPopupLayout(attempt + 1), 50);
            return;
          }
          container.classList.add('genshin-overlay-map-popup');
          container.style.setProperty('display', 'block', 'important');
          if (typeof popup.update === 'function') popup.update();
          clampPopup(container);
          // 상세 정보(이미지/설명)가 비동기로 채워지면 높이가 달라진다. 한 번 더
          // 맞춰 팝업이 창 밖으로 나가지 않게 한다.
          setTimeout(() => {
            try {
              if (container.isConnected === false) return;
              if (typeof popup.isOpen === 'function' && !popup.isOpen()) return;
              if (typeof popup.update === 'function') popup.update();
              clampPopup(container);
            } catch (e) {}
          }, 500);
        } catch (e) {}
      };
      setTimeout(() => applyPopupLayout(0), 0);
    } catch (e) {}
  };
  const clampPopup = (container) => {
    try {
      if (!container || container.isConnected === false) return;
      container.style.transform = '';
      const rect = container.getBoundingClientRect();
      const width = window.innerWidth || 432;
      const height = window.innerHeight || 600;
      // 좌우의 지도 도구/필터 UI를 피하고, 세로로만 창 가장자리에 붙인다.
      const marginX = width >= 420 ? 44 : 8;
      const marginY = 8;
      let dx = 0;
      let dy = 0;
      if (rect.left < marginX) dx = marginX - rect.left;
      else if (rect.right > width - marginX) dx = width - marginX - rect.right;
      if (rect.top < marginY) dy = marginY - rect.top;
      else if (rect.bottom > height - marginY) dy = height - marginY - rect.bottom;
      if (dx || dy) container.style.transform = 'translate(' + Math.round(dx) + 'px,' + Math.round(dy) + 'px)';
    } catch (e) {}
  };
  const ensurePopupHook = (map) => {
    if (!map) return false;
    if (popupHookMap === map) return true;
    try {
      map.on('popupopen', (event) => {
        popupOpen = true;
        if (event && event.popup) adjustPopup(event.popup);
      });
      map.on('popupclose', () => { popupOpen = false; });
      popupHookMap = map;
      if (popupHookRetryTimer) {
        clearTimeout(popupHookRetryTimer);
        popupHookRetryTimer = 0;
      }
      return true;
    } catch (e) { return false; }
  };
  const disablePopupAutoPan = (markerComponent) => {
    if (popupAutoPanDisabled) return;
    try {
      const list = markerComponent && Array.isArray(markerComponent.markerList) ? markerComponent.markerList : [];
      let popup = null;
      for (const item of list) {
        const marker = item && item.marker;
        if (!marker || typeof marker.getPopup !== 'function') continue;
        const candidate = marker.getPopup();
        if (candidate) { popup = candidate; break; }
      }
      const leaflet = window.L;
      if (!popup && leaflet && leaflet.Popup && leaflet.Popup.prototype) {
        if (typeof leaflet.Popup.prototype._adjustPan === 'function') {
          leaflet.Popup.prototype._adjustPan = function() {};
          popupAutoPanDisabled = true;
        }
        return;
      }
      if (!popup) return;
      const proto = Object.getPrototypeOf(popup);
      if (!proto || typeof proto._adjustPan !== 'function') return;
      // 사이트는 마커 클릭 직전에 autoPan을 true로 다시 켠다. 옵션을 끄는 것만으로는
      // Leaflet이 팝업을 화면에 맞추려고 지도를 pan하므로, pan 단계 자체를 막는다.
      proto._adjustPan = function() {};
      popupAutoPanDisabled = true;
    } catch (e) {}
  };
  let filterCollapseAttempts = 0;
  let filterCollapseRetryPending = false;
  const collapseFilterPanelOnce = (s) => {
    if (filterCollapseDone) return;
    try {
      let vm = null;
      for (const parent of s ? [s.markerComponent, s.component, s.root] : []) {
        const refs = parent && parent.$refs;
        if (!refs) continue;
        const candidate = refs.filterPanelPC || refs.filterPanel;
        if (candidate && typeof candidate.togglePanel === 'function' && typeof candidate.folded === 'boolean') {
          vm = candidate;
          break;
        }
      }
      if (!vm) {
        const elements = document.querySelectorAll('.filter-panel');
        for (const el of elements) {
          const candidate = el.__vue__;
          if (!candidate || typeof candidate.togglePanel !== 'function' || typeof candidate.folded !== 'boolean') continue;
          try {
            if (window.getComputedStyle(el).position !== 'fixed') continue;
          } catch (e) {}
          vm = candidate;
          break;
        }
      }
      if (!vm) {
        // 브리지가 Vue 마운트 전에 주입되면 패널을 아직 찾지 못한다. 첫 표시
        // 접기는 한 번만 적용해야 하므로, 성공할 때까지 잠깐만 다시 찾는다.
        if (!filterCollapseRetryPending && filterCollapseAttempts < 20) {
          filterCollapseRetryPending = true;
          filterCollapseAttempts += 1;
          setTimeout(() => {
            filterCollapseRetryPending = false;
            try { collapseFilterPanelOnce({ root: findRoot() }); } catch (e) {}
          }, 500);
        }
        return;
      }
      filterCollapseDone = true;
      // 지도 창은 좁아 펼친 필터 패널이 지도 대부분을 가린다. 첫 표시에서만
      // 접어 두고, 이후 사용자가 펼치는 동작은 건드리지 않는다.
      if (!vm.folded) vm.togglePanel('menu');
    } catch (e) {}
  };
  // 브리지가 페이지 마운트 전에 주입되면 설치 시점의 state()가 지도를 찾지 못한다.
  // 미니맵 좌표가 없어 setPlayerMarker(false)만 반복되는 동안에도 팝업 훅은
  // 반드시 설치되어야 하므로(좁은 창에서 사이트 CSS가 Leaflet 팝업을 숨김)
  // 지도 컴포넌트가 준비될 때까지 짧게 재시도한다.
  const ensurePopupHookForCurrentPage = () => {
    try {
      const root = findRoot();
      if (!root) return false;
      const mapId = routeMapId(root);
      const component = findMapComponent(root, mapId === null ? 0 : mapId);
      const markerComponent = findMarkerComponent(root, mapId === null ? 0 : mapId);
      const map = (markerComponent && markerComponent.map) || (component && component.map) || null;
      if (!map) return false;
      const hooked = ensurePopupHook(map);
      disablePopupAutoPan(markerComponent);
      collapseFilterPanelOnce({ root, component, markerComponent });
      return hooked;
    } catch (e) { return false; }
  };
  const ensurePopupHookSoon = () => {
    if (ensurePopupHookForCurrentPage()) return true;
    if (popupHookRetryTimer || popupHookRetryCount >= 120) return false;
    popupHookRetryTimer = setTimeout(() => {
      popupHookRetryTimer = 0;
      popupHookRetryCount += 1;
      ensurePopupHookSoon();
    }, 500);
    return false;
  };
  const playerMarker = (heading, visible) => {
    try {
      const id = 'genshin-overlay-player-marker';
      let el = document.getElementById(id);
      if (visible === false) {
        if (el) el.style.display = 'none';
        ensurePopupHookSoon();
        return { ok: true, hidden: true };
      }
      if (Date.now() < pauseUntil) {
        if (el) el.style.display = 'none';
        return { ok: true, paused: true };
      }
      if (!markerContainer || markerContainer.isConnected === false) {
        const s = state();
        const map = s && s.map;
        markerContainer = map && typeof map.getContainer === 'function' ? map.getContainer() : null;
      }
      const target = markerContainer;
      if (!target || typeof target.getBoundingClientRect !== 'function') {
        if (el) el.style.display = 'none';
        return { ok: false, reason: 'no-map' };
      }
      if (!el) {
        el = document.createElement('div');
        el.id = id;
        // 0×0 요소에 translate(-50%,-50%)를 걸면 변환량이 0이라 SVG가 중심에서
        // 오른쪽 아래로 밀린다. 컨테이너를 SVG와 같은 크기로 두어 정확히 중심에 놓는다.
        el.style.cssText = 'position:fixed;left:0;top:0;width:38px;height:38px;pointer-events:none;z-index:2147483646;transform:translate(-50%,-50%);filter:drop-shadow(0 0 6px rgba(125,238,192,.85));display:none;';
        el.innerHTML = '<svg width="38" height="38" viewBox="-19 -19 38 38" aria-hidden="true" style="display:block;overflow:visible">'
          + '<circle cx="0" cy="0" r="13" fill="rgba(10,18,16,.82)" stroke="#7deec0" stroke-width="2"/>'
          + '<path data-arrow d="M0,-11 L6,7 L0,3 L-6,7 Z" fill="#7deec0"/>'
          + '<circle cx="0" cy="0" r="2.2" fill="#0b1210"/>'
          + '</svg>';
        (document.body || document.documentElement).appendChild(el);
      }
      const box = target.getBoundingClientRect();
      const width = Number(target.clientWidth) || Number(box.width) || 0;
      const height = Number(target.clientHeight) || Number(box.height) || 0;
      if (width <= 0 || height <= 0) {
        markerContainer = null;
        if (el) el.style.display = 'none';
        return { ok: false, reason: 'no-map' };
      }
      el.style.left = (Number(box.left) + width / 2) + 'px';
      el.style.top = (Number(box.top) + height / 2) + 'px';
      el.style.display = 'block';
      const arrow = el.querySelector ? el.querySelector('[data-arrow]') : null;
      const degrees = Number.isFinite(Number(heading)) ? Number(heading) : 0;
      if (arrow && typeof arrow.setAttribute === 'function') {
        arrow.setAttribute('transform', 'rotate(' + degrees.toFixed(1) + ')');
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, reason: String(e) };
    }
  };
  const markerHit = (clientX, clientY) => {
    const s = state();
    if (!s || !s.map || !s.markerComponent) return null;
    const map = s.map;
    const container = typeof map.getContainer === 'function' ? map.getContainer() : null;
    if (!container || typeof map.latLngToContainerPoint !== 'function') return null;
    const rect = typeof container.getBoundingClientRect === 'function' ? container.getBoundingClientRect() : { left: 0, top: 0 };
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    const width = Number(container.clientWidth) || 0;
    const height = Number(container.clientHeight) || 0;
    if (px < 0 || py < 0 || (width > 0 && px > width) || (height > 0 && py > height)) return null;
    let best = null;
    let bestD = 22 * 22;
    const list = Array.isArray(s.markerComponent.markerList) ? s.markerComponent.markerList : [];
    for (const item of list) {
      const marker = item && item.marker;
      if (!marker || typeof marker.getLatLng !== 'function') continue;
      let ll = null;
      try { ll = marker.getLatLng(); } catch (e) {}
      if (!ll) continue;
      let p = null;
      try { p = map.latLngToContainerPoint(ll); } catch (e) {}
      if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
      const dx = p.x - px;
      const dy = p.y - py;
      const d = dx * dx + dy * dy;
      if (d < bestD) { bestD = d; best = item; }
    }
    if (!best) return null;
    const pointId = Number(best.id);
    if (!Number.isSafeInteger(pointId) || pointId <= 0) return null;
    return { map_id: s.mapId, point_id: pointId };
  };
  document.addEventListener('contextmenu', (event) => {
    const hit = markerHit(event.clientX, event.clientY);
    if (!hit) return;
    event.preventDefault();
    event.stopPropagation();
    post(Object.assign({ type: 'marker_context' }, hit));
  }, true);
  document.addEventListener('click', (event) => {
    const target = event.target;
    if (!target || !target.closest) return;
    if (imageViewer && imageViewer.contains(target)) return;
    const img = target.closest('.map-popup__img');
    if (!img) return;
    const large = img.getAttribute('large');
    const src = large || img.currentSrc || img.src;
    if (!src) return;
    event.preventDefault();
    event.stopPropagation();
    if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
    showImageViewer(src);
  }, true);
  window.addEventListener('message', (event) => {
    if (!event || event.origin !== location.origin || event.source !== window) return;
    const data = event.data || {};
    if (data.__genshinOverlayHoyolab !== true) return;
    if (data.type === 'collapse_state') applyCollapseState(data);
    if (data.type === 'marker_state') toast(data.error === 'not_found' ? '앱 마커를 찾지 못했습니다' : (data.favorite ? '즐겨찾기 추가' : '즐겨찾기 해제'));
  });
  const isCollapseButtonTarget = (target) => {
    try {
      return Boolean(target && typeof target.closest === 'function' && target.closest('#genshin-overlay-map-collapse'));
    } catch (e) { return false; }
  };
  const onPointerDown = (event) => {
    if (isCollapseButtonTarget(event && event.target)) return;
    lastUserInputAt = Date.now();
    // 핀/언핀 버튼을 누르기 직전(이벤트 캡처 단계)에 구독을 보장한다.
    ensurePinWatchSoon();
    ensurePopupHookSoon();
    pause();
    // 창이 숨겨진 동안 크기가 바뀌어 resize 이벤트를 놓쳤을 수 있다.
    // 사용자가 패널을 건드리는 시점에 한 번 더 현재 폭으로 맞춘다.
    applyPanelScale();
    if (Date.now() - lastFilterEnsureAt >= 300) {
      lastFilterEnsureAt = Date.now();
      if (!ensureFilterPanelHook()) startFilterPanelObserver();
    }
  };
  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('click', (event) => {
    if (isCollapseButtonTarget(event && event.target)) return;
    lastUserInputAt = Date.now();
    ensurePinWatchSoon();
    ensurePopupHookSoon();
    if (Date.now() - lastFilterEnsureAt >= 300) {
      lastFilterEnsureAt = Date.now();
      if (!ensureFilterPanelHook()) startFilterPanelObserver();
    }
  }, true);
  document.addEventListener('wheel', pause, { capture: true, passive: true });
  installPanelScaleStyle();
  applyPanelScale();
  try { window.addEventListener('resize', applyPanelScale, { passive: true }); } catch (e) {}
  try {
    window.addEventListener('hashchange', () => {
      hookedFilterPanel = null;
      lastEmittedFilterSignature = null;
      lastFilterEnsureAt = 0;
      if (!ensureFilterPanelHook()) startFilterPanelObserver();
    });
  } catch (e) {}
  ensurePinWatch();
  if (!ensureFilterPanelHook()) startFilterPanelObserver();
  try { document.addEventListener('visibilitychange', applyPanelScale, true); } catch (e) {}
  try {
    if (typeof ResizeObserver === 'function' && document.documentElement) {
      new ResizeObserver(applyPanelScale).observe(document.documentElement);
    }
  } catch (e) {}
  applyCollapseState({ collapsed: false, hidden: false });
  window[KEY] = {
    version: 21,
    detail,
    areas() {
      ensurePinWatchSoon();
      const root = findRoot();
      if (!root) return { ok: false, reason: 'no-root' };
      const component = findAreaComponent(root);
      if (!component) return { ok: false, reason: 'no-area' };
      const list = Array.isArray(component.areaList)
        ? component.areaList
        : (root.$store && root.$store.state && Array.isArray(root.$store.state.areaList) ? root.$store.state.areaList : null);
      if (!list) return { ok: false, reason: 'no-area-list' };
      return {
        ok: true,
        current: currentArea(root, component),
        areas: list.map(areaPayload),
      };
    },
    async setArea(areaId) {
      if (!Number.isSafeInteger(areaId) || areaId < 0) return { ok: false, reason: 'invalid-area' };
      ensurePinWatchSoon();
      if (Date.now() < pauseUntil) return { ok: true, paused: true };
      if (popupOpen) return { ok: true, paused: true };
      const root = findRoot();
      if (!root) return { ok: false, reason: 'no-root' };
      const component = findAreaComponent(root);
      if (!component) return { ok: false, reason: 'no-area' };
      const list = component.areaList;
      if (!Array.isArray(list)) return { ok: false, reason: 'no-area-list' };
      const area = list.find((item) => item && Number(item.id) === areaId);
      if (!area) return { ok: false, reason: 'unknown-area' };
      const mapId = routeMapId(root);
      if (mapId !== null && Number(area.map_id) !== mapId) {
        return { ok: false, reason: 'map-mismatch', current: currentArea(root, component) };
      }
      const before = currentArea(root, component);
      if (before && before.id === areaId) {
        return { ok: true, changed: false, area: areaPayload(area), current: before };
      }
      // 지역 선택은 사이트가 fitBounds까지 수행한다. 좁은 창에서는 추적 중심/배율이
      // 지역 전체로 튀므로, switchArea가 부르는 fitBounds만 잠시 무력화한다.
      const map = component.map;
      const originalFitBounds = map && typeof map.fitBounds === 'function' ? map.fitBounds : null;
      if (map && originalFitBounds) {
        map.fitBounds = function fitBoundsSuppressed() { return map; };
      }
      try {
        if (typeof component.switchArea === 'function') await component.switchArea(area);
        const after = currentArea(root, component);
        return { ok: true, changed: true, area: areaPayload(area), current: after };
      } finally {
        if (map && originalFitBounds) map.fitBounds = originalFitBounds;
      }
    },
    labels() {
      ensurePinWatchSoon();
      const root = findRoot();
      if (!root) return { ok: false, reason: 'no-root', labels: [], groups: [], page_map_id: null };
      const component = findFilterPanelComponent(root);
      if (!component || !Array.isArray(component.filteredMarkerTypesData)) {
        return { ok: false, reason: 'no-filter-panel', labels: [], groups: [], page_map_id: routeMapId(root) };
      }
      ensureFilterPanelHook();
      const snapshot = readFilterLabels(component);
      if (!snapshot) return { ok: false, reason: 'no-labels', labels: [], groups: [], page_map_id: routeMapId(root) };
      return { ok: true, labels: snapshot.labels, groups: snapshot.groups, page_map_id: routeMapId(root) };
    },
    async setLabels(filters) {
      ensurePinWatchSoon();
      const wanted = new Map();
      for (const row of Array.isArray(filters) ? filters : []) {
        if (!row || typeof row !== 'object') return { ok: false, reason: 'invalid-filters', considered: 0, changed: 0, page_map_id: routeMapId(findRoot()) };
        const id = Number(row.label_id);
        if (!Number.isSafeInteger(id) || id <= 0 || typeof row.visible !== 'boolean') {
          return { ok: false, reason: 'invalid-filters', considered: 0, changed: 0, page_map_id: routeMapId(findRoot()) };
        }
        wanted.set(id, row.visible);
      }
      if (!wanted.size) return { ok: false, reason: 'invalid-filters', considered: 0, changed: 0, page_map_id: routeMapId(findRoot()) };
      const root = findRoot();
      if (!root) return { ok: false, reason: 'no-root', considered: 0, changed: 0, page_map_id: null };
      const component = findFilterPanelComponent(root);
      if (!component || !Array.isArray(component.filteredMarkerTypesData) || typeof component.toggleLayer !== 'function') {
        return { ok: false, reason: 'no-filter-panel', considered: 0, changed: 0, page_map_id: routeMapId(root) };
      }
      ensureFilterPanelHook();
      let considered = 0;
      let changed = 0;
      for (const group of component.filteredMarkerTypesData) {
        if (!group || typeof group !== 'object') continue;
        for (const child of Array.isArray(group.children) ? group.children : []) {
          if (!child || typeof child !== 'object') continue;
          const id = Number(child.id);
          if (!Number.isSafeInteger(id) || id <= 0) continue;
          if (!wanted.has(id)) continue;
          const desired = wanted.get(id) === true;
          // layerVisible가 아직 없는 종류는 사이트에서 한 번도 켠 적 없는(숨김)
          // 항목이다. 켜기 요청도 toggleLayer로 전달해야 처음으로 마커가 로드된다.
          const current = child.layerVisible === true;
          considered += 1;
          if (current === desired) continue;
          try { await component.toggleLayer(child, desired); changed += 1; } catch (e) {}
        }
      }
      return { ok: true, considered, changed, page_map_id: routeMapId(root) };
    },
    applyMarkedChanges(mapId, changesInput) {
      if (!Number.isSafeInteger(mapId) || mapId <= 0) return { ok: false, reason: 'invalid-map' };
      if (!Array.isArray(changesInput) || changesInput.length > 5000) return { ok: false, reason: 'invalid-changes' };
      const changes = [];
      for (const raw of changesInput) {
        if (!raw || typeof raw !== 'object') return { ok: false, reason: 'invalid-changes' };
        const pointId = Number(raw.point_id);
        if (!Number.isSafeInteger(pointId) || pointId <= 0 || typeof raw.marked !== 'boolean') {
          return { ok: false, reason: 'invalid-changes' };
        }
        const recordId = Number(raw.id);
        const labelId = Number(raw.label_id);
        changes.push({
          point_id: pointId,
          marked: raw.marked,
          ...(Number.isSafeInteger(recordId) && recordId > 0 ? { id: recordId } : {}),
          ...(Number.isSafeInteger(labelId) && labelId > 0 ? { label_id: labelId } : {}),
        });
      }
      try {
        const root = findRoot();
        if (!root) return { ok: false, reason: 'no-root', page_map_id: null };
        const pageMapId = routeMapId(root);
        if (pageMapId !== null && pageMapId !== mapId) {
          return { ok: false, reason: 'map-mismatch', page_map_id: pageMapId };
        }
        const component = findMarkerComponent(root, mapId);
        const store = (component && component.$store) || root.$store;
        if (!store || typeof store.commit !== 'function' || !Array.isArray(store.state && store.state.markPointList)) {
          return { ok: false, reason: 'no-store', page_map_id: pageMapId };
        }
        ensurePinWatch();
        const byPoint = snapshotPinRecords(store.state.markPointList);
        for (const change of changes) {
          if (!change.marked) { byPoint.delete(change.point_id); continue; }
          const existing = byPoint.get(change.point_id);
          const markerItem = component && Array.isArray(component.markerList)
            ? component.markerList.find((item) => Number(item && item.id) === change.point_id)
            : null;
          const markerLabel = Number(markerItem && markerItem.label_id);
          const labelId = change.label_id !== undefined
            ? change.label_id
            : (existing && existing.label_id !== undefined
              ? existing.label_id
              : (Number.isSafeInteger(markerLabel) && markerLabel > 0 ? markerLabel : undefined));
          const recordId = change.id !== undefined ? change.id : (existing && existing.id !== undefined ? existing.id : 1);
          byPoint.set(change.point_id, {
            point_id: change.point_id,
            ...(labelId !== undefined ? { label_id: labelId } : {}),
            id: recordId,
          });
        }
        const next = Array.from(byPoint.values());
        suppressPinWatch = true;
        try {
          store.commit('updateMarkPointList', next);
        } finally {
          suppressPinWatch = false;
          pinSnapshot = snapshotPinRecords(store.state && store.state.markPointList);
        }
        const marked = new Map();
        for (const row of next) {
          const pointId = Number(row.point_id);
          if (Number.isSafeInteger(pointId) && pointId > 0) marked.set(pointId, Number(row.id) || 1);
        }
        const markerList = component && Array.isArray(component.markerList) ? component.markerList : [];
        for (const item of markerList) {
          const marker = item && item.marker;
          if (!marker || typeof marker.setMarkedState !== 'function') continue;
          const pointId = Number(item.id);
          if (marked.has(pointId)) {
            if (!marker.marked) marker.setMarkedState('marked', marked.get(pointId));
          } else if (marker.marked) {
            marker.setMarkedState('default');
          }
        }
        if (component && component.ciLayer && typeof component.ciLayer.throttleReset === 'function') component.ciLayer.throttleReset();
        const gemit = (component && component.$gemit) || root.$gemit;
        if (typeof gemit === 'function') gemit('updateMarkerCount');
        return { ok: true, applied: changes.length, markers: markerList.length, page_map_id: pageMapId };
      } catch (e) {
        return { ok: false, reason: String(e).slice(0, 160), page_map_id: routeMapId(findRoot()) };
      }
    },
    setCenter(mapId, x, y) {
      if (!Number.isSafeInteger(mapId) || mapId <= 0 || !Number.isFinite(x) || !Number.isFinite(y)) {
        return { ok: false, reason: 'invalid-target' };
      }
      // 추적 tick마다 호출되는 경로라 페이지가 늦게 마운트되어도 구독이 곧 설치된다.
      ensurePinWatchSoon();
      if (Date.now() < pauseUntil) return { ok: true, paused: true };
      // 팝업을 읽는 동안 20Hz 중심 이동이 팝업을 화면 밖으로 밀지 않게 한다.
      if (popupOpen) return { ok: true, paused: true };
      const root = findRoot();
      if (!root) return { ok: false, reason: 'no-root' };
      const current = routeMapId(root);
      const router = root.$router;
      if (current !== null && current !== mapId && router && typeof router.replace === 'function') {
        const route = router.currentRoute || {};
        try {
          router.replace({ path: '/map/' + mapId, query: Object.assign({}, route.query || {}, { center: y + ',' + x }) });
        } catch (e) {
          return { ok: false, reason: 'router-failed' };
        }
        markerContainer = null;
        return { ok: true, via: 'router', switched: true };
      }
      const component = findMapComponent(root, mapId);
      if (!component || !component.map || typeof component.map.setView !== 'function') {
        return { ok: false, reason: 'no-map' };
      }
      const map = component.map;
      const zoom = typeof map.getZoom === 'function' ? map.getZoom() : undefined;
      map.setView([y, x], Number.isFinite(zoom) ? zoom : undefined, { animate: false });
      return { ok: true, via: 'map' };
    },
    mapInfo() {
      const s = state();
      if (!s) return null;
      return { map_id: s.mapId, has_map: !!s.map };
    },
    setPlayerMarker: playerMarker,
    markerHit,
  };
  // 설치 직후 팝업 pan 방지/필터 접기 훅을 먼저 걸어 첫 클릭부터 적용되게 한다.
  try { state(); } catch (e) {}
  ensurePopupHookSoon();
  ensurePinWatchSoon();
  return true;
})()`;
}
