// HoYoLAB 지도 페이지의 핀/즐겨찾기 입력 이벤트 처리.
import { log } from '../../../data/db';
import { invalidateMarkerDataCaches, pushMarkers } from '../../minimap/minimap-roster-push';
import { queueAccount } from '../hoyolab-collection-mutations';
import { hoyolabWebContents } from '../hoyolab-page-bridge';
import { logFailure } from '../../../support/errorhandler';
import { S } from '../../../main-state';


function sendHoyolabMarkerState(wc: Electron.WebContents, payload: Record<string, unknown>): void {
  try { wc.send('hoyolab_map:marker_state', payload); } catch { /* page may be navigating */ }
}

interface HoyolabPinChange {
  mapId: number;
  pointId: number;
  marked: boolean;
}

function parseHoyolabPinChange(payload: unknown): HoyolabPinChange | null {
  const p = payload as {
    type?: unknown; map_id?: unknown; point_id?: unknown; marked?: unknown;
  } | null;
  if (!p || p.type !== 'pin_changed') return null;
  const mapId = Number(p.map_id);
  const pointId = Number(p.point_id);
  if (!Number.isSafeInteger(mapId) || mapId <= 0) return null;
  if (!Number.isSafeInteger(pointId) || pointId <= 0) return null;
  if (typeof p.marked !== 'boolean') return null;
  return { mapId, pointId, marked: p.marked };
}

function logMissingHoyolabPinMarker(mapId: number, pointId: number, marked: boolean): void {
  log(S.db, 'info', 'hoyolab-map', `지도 창 핀 동기화 건너뜀(앱 마커 없음) map=${mapId} point=${pointId} marked=${marked}`);
}

export function handleHoyolabPinChanged(payload: unknown, sender: Electron.WebContents | null): void {
  const wc = hoyolabWebContents();
  if (!wc || sender !== wc) return;
  const change = parseHoyolabPinChange(payload);
  if (!change) return;
  const { mapId, pointId, marked } = change;
  const marker = S.persist.markerById(mapId, pointId);
  if (!marker) {
    logMissingHoyolabPinMarker(mapId, pointId, marked);
    return;
  }
  if (S.persist.getCollected(mapId).has(pointId) === marked) return;
  try {
    S.persist.atomic(() => {
      const account = queueAccount();
      const uh = S.persist.applyCollected(mapId, [{
        point_id: pointId,
        collected: marked,
        source: 'remote',
        ...(account ? { accountId: account } : {}),
      }]);
      S.persist.pushUndo({ kind: 'collected', map_id: mapId, entries: uh.previous });
      // 사이트가 이미 서버에 반영했으므로 같은 포인트의 반대 대기 작업만 정리한다.
      S.persist.supersedePendingOps(account, mapId, [pointId], 'HoYoLAB 지도에서 직접 변경됨');
    });
  } catch (error) {
    logFailure(S.db, 'warn', 'hoyolab-map', '지도 창 핀 동기화 실패', error);
    return;
  }
  invalidateMarkerDataCaches();
  S.countsSignature = '';
  pushMarkers();
  log(S.db, 'info', 'hoyolab-map', `지도 창 핀 동기화(수집 ${marked ? '추가' : '해제'}) map=${mapId} point=${pointId}`);
}

export function handleHoyolabMapMarkerInput(payload: unknown, sender: Electron.WebContents | null): void {
  const wc = hoyolabWebContents();
  if (!wc || sender !== wc) return;
  const p = payload as { type?: unknown; map_id?: unknown; point_id?: unknown } | null;
  if (!p || p.type !== 'marker_context') return;
  const mapId = Number(p.map_id);
  const pointId = Number(p.point_id);
  if (!Number.isSafeInteger(mapId) || mapId <= 0 || !Number.isSafeInteger(pointId) || pointId <= 0) return;
  const marker = S.persist.markerById(mapId, pointId);
  if (!marker) {
    sendHoyolabMarkerState(wc, { type: 'marker_state', point_id: pointId, favorite: false, error: 'not_found' });
    return;
  }
  const favorite = !S.persist.getFavorites(mapId).has(pointId);
  try {
    S.persist.atomic(() => {
      const uh = S.persist.applyFavorites(mapId, [{ point_id: pointId, favorite }]);
      S.persist.pushUndo({ kind: 'favorites', map_id: mapId, entries: uh.previous });
    });
  } catch (error) {
    logFailure(S.db, 'warn', 'hoyolab-map', '지도 창 즐겨찾기 변경 실패', error);
    return;
  }
  pushMarkers();
  sendHoyolabMarkerState(wc, { type: 'marker_state', point_id: pointId, favorite });
  log(S.db, 'info', 'hoyolab-map', `지도 창 즐겨찾기 ${favorite ? '추가' : '해제'} map=${mapId} point=${pointId}`);
}

