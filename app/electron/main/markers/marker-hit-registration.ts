// 미니맵/마커 히트 등록 재검증과 공통 마커 변경 적용.
import { isMinimapInputMode, minimapRosterMarkerVisible } from '../minimap/minimap-runtime-state';
import { applyCollected } from '../hoyolab/hoyolab-collection-mutations';
import { pushMarkers } from '../minimap/minimap-roster-push';
import type { MarkerRow } from '../../main-types';
import { S } from '../../main-state';

export function minimapKey(m: { map_id: number; point_id: number }): string {
  return `${m.map_id}:${m.point_id}`;
}

/** 미니맵 모드에서 클릭 시점의 마커가 실제로 표시/등록되는지 재검증한다. */
export function minimapMarkerRegistered(key: string): boolean {
  const roster = S.minimapRoster;
  if (!roster) return false;
  const m = roster.markers.find((row) => minimapKey(row) === key);
  return Boolean(m && minimapRosterMarkerVisible(roster, m));
}

export function markerHitRegistered(key: string): boolean {
  return isMinimapInputMode() ? minimapMarkerRegistered(key) : S.registeredMarkerKeys.has(key);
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
