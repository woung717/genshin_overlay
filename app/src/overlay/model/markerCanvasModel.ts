// MarkerCanvas의 순수 기하·상태 계산. Pixi/DOM 없이 테스트할 수 있게 분리한다.
import type { MarkerItem } from '../../store';
import type { MarkerDetail, MarkerDetailResult } from '../../../electron/map/marker-detail';
import { markerMetrics, minimapMarkerMetrics } from '../../../electron/map/marker-sizing';
import { markerHitBox, nearestMarkerIndexAtPoint } from '../../../electron/map/marker-geometry';
import { nearestMarkerAtPoint, type MarkerHitTarget } from '../../../electron/map/marker-hit';
import { markerAnchorDy } from '../../../electron/map/marker-anchor';
import { insideMinimapCircle } from '../../../electron/map/minimap/pose';
import { DETAIL_TOOLTIP_GAP } from './detailTooltip';

export interface Shift { x: number; y: number }
export interface HoverMarker { marker: MarkerItem; anchor: { x: number; y: number } }
export interface LargeImage { url: string; alt: string }
export type DetailState =
  | { point_id: number; state: 'loading' }
  | { point_id: number; state: 'ready'; detail: MarkerDetail }
  | { point_id: number; state: 'error'; error: string };

export const markerKey = (m: { map_id: number; point_id: number }): string => `${m.map_id}:${m.point_id}`;

/** per-frame shift 이벤트 payload를 검증한다. 유한한 x/y만 통과. */
export function parseMarkersShift(value: unknown): Shift | null {
  const s = value as { x?: unknown; y?: unknown } | null;
  if (typeof s?.x === 'number' && Number.isFinite(s.x) && typeof s.y === 'number' && Number.isFinite(s.y)) {
    return { x: s.x, y: s.y };
  }
  return null;
}

/** 즐겨찾기 → 수집 → 기본 순으로 마커 테두리 색을 고른다. */
export function markerFrameColor(m: Pick<MarkerItem, 'favorite' | 'collected'>): number {
  return m.favorite ? 0xf5ce71 : m.collected ? 0x8b969c : 0xe5efeb;
}

/** 그래픽 프레임을 다시 그려야 하는지 판단하는 스타일 키. */
export function markerStyleKey(size: number, m: Pick<MarkerItem, 'collected' | 'favorite'>, hasTexture: boolean): string {
  return `${size}:${m.collected}:${m.favorite}:${hasTexture}`;
}

/** 지도/미니맵 모드의 마커 반지름·히트 반폭·아이콘 배율. */
export function markerDisplayMetrics(minimap: boolean, markerSize: number, zoomScale: number): { radius: number; hitHalf: number; iconFactor: number } {
  if (minimap) {
    const m = minimapMarkerMetrics(markerSize);
    return { radius: m.radius, hitHalf: m.hitHalf, iconFactor: m.iconFactor };
  }
  const m = markerMetrics(markerSize, zoomScale);
  return { radius: m.radius, hitHalf: m.hitHalf, iconFactor: 1.65 };
}

/** 마커 히트 사각형의 위치·크기(공용 기하). 마커 표시 좌표/크기와 일치시킨다. */
export function markerHitLayout(
  m: MarkerItem,
  minimap: boolean,
  markerSize: number,
  zoomScale: number,
  _mapAnchorRadius?: number,
): { left: number; top: number; width: number; height: number } {
  const box = markerHitBox(m, { minimap, markerSize, zoomScale });
  const size = box.half * 2;
  return { left: box.x - box.half, top: box.y - box.half, width: size, height: size };
}

/** 미니맵 원 안에 완전히 들어오는 마커만 보이게 한다(지도 모드에서는 모두 표시). */
export function computeMarkerVisibility(
  markers: MarkerItem[],
  shift: Shift,
  minimap: boolean,
  circle: { x: number; y: number; radius: number } | null,
  markerSize: number,
): Map<string, boolean> {
  const next = new Map<string, boolean>();
  const metrics = minimap ? minimapMarkerMetrics(markerSize) : null;
  const half = metrics ? Math.max(metrics.radius, metrics.hitHalf) + 1 : 0;
  for (const m of markers) {
    const key = markerKey(m);
    const visible = !minimap || (Boolean(circle) && insideMinimapCircle({ x: m.x + shift.x, y: m.y + shift.y }, circle!, half));
    next.set(key, visible);
  }
  return next;
}

/**
 * 클릭/호버 좌표에서 공용 기하로 가장 가까운 표시 마커를 고른다.
 * 지도 모드는 핀 앵커 보정을, 미니맵은 shift와 원 가시성을 반영한다.
 * 히트박스 안에 후보가 없으면 null(빈 영역 클릭은 동작 없음).
 */
export function pickMarkerAtPoint(
  markers: MarkerItem[],
  minimap: boolean,
  shift: Shift,
  markerSize: number,
  zoomScale: number,
  visibility: ReadonlyMap<string, boolean> | null | undefined,
  point: { x: number; y: number },
): MarkerItem | null {
  if (markers.length === 0) return null;
  const isVisible = (m: MarkerItem): boolean => {
    const key = markerKey(m);
    return minimap ? visibility?.get(key) === true : visibility?.get(key) !== false;
  };
  const index = nearestMarkerIndexAtPoint(
    markers,
    { minimap, markerSize, zoomScale, shift },
    point,
    isVisible,
  );
  return index >= 0 ? markers[index] : null;
}

/**
 * 미니맵에서 클릭 좌표에 가장 가까운 마커를 고른다.
 * (기존 호출부 호환용; 새 지도/미니맵 해석은 pickMarkerAtPoint를 쓴다.)
 */
export function pickClickedMarker(
  clicked: MarkerItem,
  markers: MarkerItem[],
  minimap: boolean,
  shift: Shift,
  markerSize: number,
  visibility: ReadonlyMap<string, boolean>,
  point: { x: number; y: number },
): MarkerItem {
  if (!minimap || markers.length === 0) return clicked;
  const half = minimapMarkerMetrics(markerSize).hitHalf;
  const targets: MarkerHitTarget[] = markers.map((it) => ({
    x: it.x + shift.x,
    y: it.y + shift.y,
    half,
    visible: visibility.get(markerKey(it)) === true,
  }));
  const fallback = markers.findIndex((it) => it.map_id === clicked.map_id && it.point_id === clicked.point_id);
  const index = nearestMarkerAtPoint(targets, point, fallback);
  return index >= 0 ? markers[index] : clicked;
}

const DETAIL_FORMAT_ERROR = 'HoYoLAB 응답 형식 오류';

function isNullableDetailField(value: unknown, allowString: boolean): boolean {
  if (value === null) return true;
  return allowString ? typeof value === 'string' : typeof value === 'number' && Number.isFinite(value);
}

function parseMarkerDetail(raw: Record<string, unknown>): MarkerDetail | null {
  if (!Number.isSafeInteger(raw.point_id) || Number(raw.point_id) <= 0) return null;
  if (!isNullableDetailField(raw.label_id, false)) return null;
  if (!isNullableDetailField(raw.label_name, true) || typeof raw.content !== 'string') return null;
  if (!isNullableDetailField(raw.image_url, true) || !isNullableDetailField(raw.fetched_at, false)) return null;
  return {
    point_id: Number(raw.point_id),
    label_id: raw.label_id === null ? null : Number(raw.label_id),
    label_name: raw.label_name as string | null,
    content: raw.content,
    image_url: raw.image_url as string | null,
    fetched_at: Number(raw.fetched_at),
  };
}

/** hoyolab:detail 응답을 검증하고 성공/실패 계약에 맞게 정규화한다. */
export function sanitizeDetailResult(value: unknown): MarkerDetailResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, error: DETAIL_FORMAT_ERROR };
  const raw = value as Record<string, unknown>;
  if (raw.ok === false) return { ok: false, error: detailErrorText(raw) };
  if (raw.ok !== true) return { ok: false, error: DETAIL_FORMAT_ERROR };
  const detail = parseMarkerDetail(raw);
  if (!detail) return { ok: false, error: DETAIL_FORMAT_ERROR };
  return { ok: true, ...detail };
}

export function detailErrorText(result: { error?: unknown }): string {
  return String(result.error ?? 'HoYoLAB 마커 상세를 읽지 못했습니다.').slice(0, 300);
}

export interface MarkerHoverGeometry {
  markerSize: number;
  zoomScale: number;
}

const DEFAULT_HOVER_GEOMETRY: MarkerHoverGeometry = { markerSize: 1, zoomScale: 1 };

/**
 * 말풍선 기준점. 지도 마커는 핀형(label 2/3)의 배지 중심이 좌표에서
 * 반지름만큼 위로 보정되므로 히트박스/표시 중심과 같은 좌표를 돌려준다.
 */
export function hoverAnchor(
  m: MarkerItem,
  shift: Shift,
  geometry: MarkerHoverGeometry = DEFAULT_HOVER_GEOMETRY,
): { x: number; y: number } {
  const { radius } = markerMetrics(geometry.markerSize, geometry.zoomScale);
  return {
    x: m.x + shift.x,
    y: m.y + shift.y + markerAnchorDy(m.label_id, false, radius),
  };
}

/** 말풍선을 마커 히트박스 바깥에 띄우기 위한 간격(히트박스 반폭 + 여유). */
export function hoverTooltipGap(geometry: MarkerHoverGeometry = DEFAULT_HOVER_GEOMETRY): number {
  const { hitHalf } = markerMetrics(geometry.markerSize, geometry.zoomScale);
  return Math.max(DETAIL_TOOLTIP_GAP, hitHalf + 4);
}

/** 새 마커 목록에서 현재 호버 마커를 찾아 앵커를 갱신한다. 사라졌으면 null. */
export function shiftedHoverMarker(
  current: HoverMarker,
  markers: MarkerItem[],
  shift: Shift,
  geometry: MarkerHoverGeometry = DEFAULT_HOVER_GEOMETRY,
): HoverMarker | null {
  const next = markers.find((m) => m.map_id === current.marker.map_id && m.point_id === current.marker.point_id);
  return next ? { marker: next, anchor: hoverAnchor(next, shift, geometry) } : null;
}

export function tooltipLabel(ready: Pick<MarkerDetail, 'label_name'> | null, labelNames: ReadonlyMap<number, string>, marker: MarkerItem): string {
  return ready?.label_name ?? labelNames.get(marker.label_id) ?? `HoYoLAB 마커 #${marker.point_id}`;
}

export function tooltipImageUrl(ready: Pick<MarkerDetail, 'image_url'> | null, brokenImages: Readonly<Record<string, boolean>>): string | null {
  const url = ready?.image_url;
  return url && !brokenImages[url] ? url : null;
}

export function nextBrokenImages(prev: Record<string, boolean>, url: string): Record<string, boolean> {
  return prev[url] ? prev : { ...prev, [url]: true };
}
