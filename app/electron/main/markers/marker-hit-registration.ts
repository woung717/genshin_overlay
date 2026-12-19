// 미니맵/마커 히트 등록 재검증과 공통 마커 변경 적용.
import { isMinimapInputMode, minimapRosterMarkerVisible } from '../minimap/minimap-runtime-state';
import { applyCollected } from '../hoyolab/hoyolab-collection-mutations';
import { pushMarkers } from '../minimap/minimap-roster-push';
import { panelPreferences } from '../panel/panel-preferences';
import { markerHitBox } from '../../map/marker-geometry';
import type { MarkerRow } from '../../main-types';
import { S } from '../../main-state';

export function minimapKey(m: { map_id: number; point_id: number }): string {
  return `${m.map_id}:${m.point_id}`;
}

function mapMarkerByKey(key: string): MarkerRow | undefined {
  const [mapRaw, pointRaw] = key.split(':');
  if (mapRaw === undefined || pointRaw === undefined) return undefined;
  const mapId = Number(mapRaw);
  const pointId = Number(pointRaw);
  if (!Number.isFinite(mapId) || !Number.isFinite(pointId)) return undefined;
  return S.currentMarkers.find((m) => m.map_id === mapId && m.point_id === pointId);
}

function mapMarkerHitGeometryValid(marker: MarkerRow): boolean {
  const box = markerHitBox(marker, {
    minimap: false,
    markerSize: panelPreferences().markerSize,
    zoomScale: S.markerZoomScale,
  });
  return Number.isFinite(box.x) && Number.isFinite(box.y) && Number.isFinite(box.half) && box.half >= 0;
}

/** 미니맵 모드에서 클릭 시점의 마커가 실제로 표시/등록되는지 재검증한다. */
export function minimapMarkerRegistered(key: string): boolean {
  const roster = S.minimapRoster;
  if (!roster) return false;
  const m = roster.markers.find((row) => minimapKey(row) === key);
  return Boolean(m && minimapRosterMarkerVisible(roster, m));
}

/** 지도 모드: 현재 표시 목록(S.currentMarkers)과 공용 기하로 등록 여부를 재검증한다. */
export function mapMarkerHitRegistered(key: string): boolean {
  const marker = mapMarkerByKey(key);
  return Boolean(marker && mapMarkerHitGeometryValid(marker));
}

export function markerHitRegistered(key: string): boolean {
  return isMinimapInputMode() ? minimapMarkerRegistered(key) : mapMarkerHitRegistered(key);
}

export function findDisplayedMarker(mapId: number, pointId: number): MarkerRow | undefined {
  return S.currentMarkers.find((m) => m.map_id === mapId && m.point_id === pointId);
}

export function applyMarkerToggle(mapId: number, pointId: number, marker: MarkerRow, kind: 'collected' | 'favorite'): void {
  if (kind === 'collected') {
    applyCollected(mapId, [{ point_id: pointId, collected: !marker.collected }]);
    return;
  }
  S.persist.atomic(() => {
    const uh = S.persist.applyFavorites(mapId, [{ point_id: pointId, favorite: !marker.favorite }]);
    S.persist.pushUndo({ kind: 'favorites', map_id: mapId, entries: uh.previous });
  });
  pushMarkers();
}
