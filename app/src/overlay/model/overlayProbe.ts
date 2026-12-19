// selftest/DOM probe: store + 기하 마커 히트박스 + Pixi renderer 상태 요약.
// 마커별 DOM 히트 요소가 없어졌으므로 현재 store 마커 목록과 공용 기하/크기/
// shift/가시성/뷰포트로 화면 안쪽 마커 히트박스를 계산한다.
import type { AppState } from '../../store';
import { markerHitTargets } from '../../../electron/map/marker-geometry';
import { computeMarkerVisibility, markerKey } from './markerCanvasModel';

export interface ProbeRect { x: number; y: number; w: number; h: number }
export interface ProbeMarkerRect extends ProbeRect { pointId: number; mapId: number }

export interface MarkerProbeGeometry {
  shift?: { x: number; y: number };
  visibility?: ReadonlyMap<string, boolean>;
}

export interface PixiStateView {
  cssW: number; cssH: number; backingW: number; backingH: number; resolution: number;
  rendererName?: string; rendererType?: number; tickerStarted?: boolean;
  children: Array<{ x: number; y: number }>;
}

export interface PublishStatsView {
  rects: number; markerKeys: number; occludedMarkers: number; offscreenMarkers: number;
  scrollClippedTargets: number; viewportClippedTargets: number; ok: boolean;
}

export interface OverlayProbeInput {
  /** 선택적 사전 계산 기하 박스(테스트/호환용). 없으면 store 마커+기하로 계산한다. */
  domMarkers?: ProbeMarkerRect[];
  markerGeometry?: MarkerProbeGeometry;
  domTargets: ProbeRect[];
  pixiState: PixiStateView | null;
  published: PublishStatsView | null;
  viewport: { width: number; height: number };
}

export function isVisibleProbeRect(r: ProbeRect, viewport: { width: number; height: number }): boolean {
  const inScreen = (v: number): boolean => Number.isFinite(v);
  return r.w > 0 && r.h > 0 && inScreen(r.x) && inScreen(r.y)
    && r.x >= -r.w * 0.5 && r.y >= -r.h * 0.5 && r.x < viewport.width && r.y < viewport.height;
}

export function countPixiVisible(pixiState: PixiStateView | null): number {
  if (!pixiState) return -1;
  return pixiState.children.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y)
    && p.x >= 0 && p.y >= 0 && p.x < pixiState.cssW && p.y < pixiState.cssH).length;
}

/** store 마커 + 표시 배율/핀 앵커/shift/가시성으로 기하 히트박스 목록을 만든다. */
export function buildProbeMarkerRects(
  s: Pick<AppState, 'markers' | 'panel' | 'map' | 'minimap'>,
  geometry: MarkerProbeGeometry = {},
): ProbeMarkerRect[] {
  const minimap = Boolean(s.minimap?.active);
  const markerSize = Number.isFinite(s.panel?.markerSize) && s.panel.markerSize > 0 ? s.panel.markerSize : 1;
  const zoomScale = Number.isFinite(s.map?.marker_zoom_scale) ? Number(s.map.marker_zoom_scale) : 1;
  const shift = geometry.shift ?? { x: 0, y: 0 };
  const visibility = geometry.visibility ?? computeMarkerVisibility(
    s.markers,
    shift,
    minimap,
    minimap ? s.minimap.circle ?? null : null,
    markerSize,
  );
  const targets = markerHitTargets(
    s.markers,
    { minimap, markerSize, zoomScale, shift },
    (m) => {
      const key = markerKey(m);
      return minimap ? visibility.get(key) === true : visibility.get(key) !== false;
    },
  );
  return targets.flatMap((t, index) => {
    if (!t.visible) return [];
    return [{
      x: t.x - t.half,
      y: t.y - t.half,
      w: t.half * 2,
      h: t.half * 2,
      pointId: s.markers[index].point_id,
      mapId: s.markers[index].map_id,
    }];
  });
}

function visibleMarkerRects(markerRects: ProbeMarkerRect[], viewport: { width: number; height: number }): ProbeMarkerRect[] {
  return markerRects.filter((r) => isVisibleProbeRect(r, viewport));
}

function visibleDomTargets(input: OverlayProbeInput): ProbeRect[] {
  return input.domTargets
    .map((r) => ({ x: r.x, y: r.y, w: r.w, h: r.h }))
    .filter((r) => Math.min(r.w, r.h) > 0);
}

function findMarkerAtFirstDom(
  markers: { point_id: number; map_id: number }[],
  firstDom: ProbeMarkerRect | null,
): { point_id: number; map_id: number } | null {
  if (!firstDom) return null;
  for (const marker of markers) {
    if (marker.point_id === firstDom.pointId && marker.map_id === firstDom.mapId) return marker;
  }
  return null;
}

interface PixiStateSummary {
  canvasCss: { w: number; h: number } | null;
  canvasBacking: { w: number; h: number; resolution: number } | null;
  pixiRenderer: { name: string | null; type: number | null; tickerStarted: boolean | null } | null;
}

function sumPixiState(pixiState: PixiStateView | null): PixiStateSummary {
  if (!pixiState) return { canvasCss: null, canvasBacking: null, pixiRenderer: null };
  return {
    canvasCss: { w: pixiState.cssW, h: pixiState.cssH },
    canvasBacking: { w: pixiState.backingW, h: pixiState.backingH, resolution: pixiState.resolution },
    pixiRenderer: {
      name: pixiState.rendererName ?? null,
      type: pixiState.rendererType ?? null,
      tickerStarted: pixiState.tickerStarted ?? null,
    },
  };
}

function buildProbeIdentityFields(
  s: AppState,
  domMarkers: ProbeMarkerRect[],
  domTargets: ProbeRect[],
  pixiState: PixiStateView | null,
): Record<string, unknown> {
  return {
    profileId: s.profile?.id ?? null,
    collectedCount: s.counts?.collected ?? null,
    markerCount: s.markers.length,
    screenMarkerCount: domMarkers.length,
    pixiVisible: countPixiVisible(pixiState),
    domAllTargets: domTargets.length,
  };
}

function buildProbePrimaryMarkerFields(s: AppState, domMarkers: ProbeMarkerRect[]): Record<string, unknown> {
  const firstDomMarker = domMarkers[0] ?? null;
  const firstMarker = s.markers[0] ?? null;
  return {
    firstMarker,
    firstDomMarker,
    markerAtFirstDom: findMarkerAtFirstDom(s.markers, firstDomMarker),
    firstDomPointId: firstDomMarker?.pointId ?? null,
    firstDomMapId: firstDomMarker?.mapId ?? null,
  };
}

function buildProbeMapFields(s: AppState, input: OverlayProbeInput): Record<string, unknown> {
  const pixiState = sumPixiState(input.pixiState);
  return {
    mapOpen: s.map.open,
    located: s.map.located,
    mapId: s.map.map_id,
    floor: s.map.floor,
    zoom: s.map.zoom,
    engineState: s.engine.state,
    engineDetail: s.engine.detail,
    collapsed: s.collapsed,
    panelTab: s.panelTab,
    panelOpacity: s.panel.opacity,
    markerSize: s.panel.markerSize,
    markerZoomScale: s.map.marker_zoom_scale ?? 1,
    armed: s.armed,
    minimapActive: s.minimap.active,
    minimapCircle: s.minimap.circle,
    minimapScale: s.minimap.scale,
    canvasCss: pixiState.canvasCss,
    canvasBacking: pixiState.canvasBacking,
    pixiRenderer: pixiState.pixiRenderer,
  };
}

/** probe()가 반환하는 진단 스냅샷. 키 순서와 의미는 기존 selftest 계약을 유지한다. */
export function buildOverlayProbe(s: AppState, input: OverlayProbeInput): Record<string, unknown> {
  const markerRects = input.domMarkers ?? buildProbeMarkerRects(s, input.markerGeometry);
  const domMarkers = visibleMarkerRects(markerRects, input.viewport);
  const domTargets = visibleDomTargets(input);
  return {
    ...buildProbeIdentityFields(s, domMarkers, domTargets, input.pixiState),
    ...buildProbePrimaryMarkerFields(s, domMarkers),
    publishedStats: input.published,
    ...buildProbeMapFields(s, input),
  };
}
