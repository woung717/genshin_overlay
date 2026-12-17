// selftest/DOM probe: store + 실제 DOM 히트타깃 + Pixi renderer 상태 요약.
// 화면(오버레이 창) 안쪽 rect만 표시 마커로 센다.
import type { AppState } from '../../store';

export interface ProbeRect { x: number; y: number; w: number; h: number }
export interface ProbeMarkerRect extends ProbeRect { pointId: number; mapId: number }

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
  domMarkers: ProbeMarkerRect[];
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

function visibleDomMarkers(input: OverlayProbeInput): ProbeMarkerRect[] {
  return input.domMarkers.filter((r) => isVisibleProbeRect(r, input.viewport));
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
  const domMarkers = visibleDomMarkers(input);
  const domTargets = visibleDomTargets(input);
  return {
    ...buildProbeIdentityFields(s, domMarkers, domTargets, input.pixiState),
    ...buildProbePrimaryMarkerFields(s, domMarkers),
    publishedStats: input.published,
    ...buildProbeMapFields(s, input),
  };
}
