// HoYoLAB 지도 창의 포즈/좌표/지역/방향 계산.
import { atlasCenter, atlasToHoyolab, type FocusPoint } from '../browser-focus';
import type { Affine6 } from '../../map/projection';
import { isFiniteNumber } from '../../data/number-guards';
import {
  HOYOLAB_MAP_DEFAULT_OPACITY,
  HOYOLAB_MAP_KEEPALIVE_MS,
  HOYOLAB_MAP_MAX_OPACITY,
  HOYOLAB_MAP_MIN_DISTANCE,
  HOYOLAB_MAP_MIN_INTERVAL_MS,
  HOYOLAB_MAP_MIN_OPACITY,
  MINIMAP_HEADING_BLEND,
  MINIMAP_HEADING_MIN_MOVE,
} from './constants';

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

/** 캡처 px 점을 atlas로 투영한다. */
export function capturePointToAtlas(affine: Affine6, x: number, y: number): { x: number; y: number } | null {
  if (!affine.every(isFiniteNumber) || !isFiniteNumber(x) || !isFiniteNumber(y)) return null;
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
    if (!isFiniteNumber(input.player?.x) || !isFiniteNumber(input.player?.y)) return null;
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

function isValidAreaId(id: number | null): id is number {
  return id !== null && Number.isSafeInteger(id) && id >= 0;
}

function isValidMapId(mapId: number | null): mapId is number {
  return mapId !== null && Number.isSafeInteger(mapId) && mapId > 0;
}

function readAreaCoords(row: Record<string, unknown>): Pick<HoyolabArea, 'l_x' | 'l_y' | 'r_x' | 'r_y'> | null {
  const lX = finiteNumber(row.l_x);
  const lY = finiteNumber(row.l_y);
  const rX = finiteNumber(row.r_x);
  const rY = finiteNumber(row.r_y);
  if (lX === null || lY === null || rX === null || rY === null) return null;
  if (rX <= lX || rY <= lY) return null;
  return { l_x: lX, l_y: lY, r_x: rX, r_y: rY };
}

function parseAreaRow(item: unknown, seen: Set<number>): HoyolabArea | null {
  if (!item || typeof item !== 'object') return null;
  const row = item as Record<string, unknown>;
  const id = finiteNumber(row.id);
  if (!isValidAreaId(id) || seen.has(id)) return null;
  const mapId = finiteNumber(row.map_id);
  if (!isValidMapId(mapId)) return null;
  const coords = readAreaCoords(row);
  if (!coords) return null;
  const name = typeof row.name === 'string' && row.name ? row.name : `지역 ${id}`;
  return { id, name, map_id: mapId, ...coords };
}

/** 페이지가 돌려준 지역 목록을 검증해 지도별 지역 선택에 쓸 수 있는 형태로 만든다. */
export function parseHoyolabAreas(value: unknown): HoyolabArea[] {
  const source = value && typeof value === 'object' && Array.isArray((value as { areas?: unknown }).areas)
    ? (value as { areas: unknown[] }).areas
    : Array.isArray(value) ? value : [];
  const areas: HoyolabArea[] = [];
  const seen = new Set<number>();
  for (const item of source) {
    const area = parseAreaRow(item, seen);
    if (!area) continue;
    seen.add(area.id);
    areas.push(area);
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
  if (!isFiniteNumber(now) || now < previous.at) return false;
  if (now - previous.at < minIntervalMs) return false;
  if (Math.hypot(next.x - previous.x, next.y - previous.y) >= minDistance) return true;
  return now - previous.at >= keepAliveMs;
}

/**
 * 미니맵 지형 이동량(dx,dy)의 증분에서 캐릭터 방향(위쪽=0°, 시계 방향)을 계산한다.
 * 플레이어는 지형이 움직인 반대 방향으로 이동한다. 정지/미세 떨림이면 null을
 * 돌려 호출부가 마지막 방향을 유지하게 한다.
 */
export function nextMinimapHeading(
  previous: { x: number; y: number } | null,
  dx: number,
  dy: number,
): { vector: { x: number; y: number }; heading: number } | null {
  if (!isFiniteNumber(dx) || !isFiniteNumber(dy)) return null;
  const playerX = -dx;
  const playerY = -dy;
  const magnitude = Math.hypot(playerX, playerY);
  if (!isFiniteNumber(magnitude) || magnitude < MINIMAP_HEADING_MIN_MOVE) return null;
  const next = { x: playerX / magnitude, y: playerY / magnitude };
  let vector = next;
  const previousLength = previous ? Math.hypot(previous.x, previous.y) : 0;
  if (previous && isFiniteNumber(previousLength) && previousLength > 1e-6) {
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
