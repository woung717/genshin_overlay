// IPC 핸들러: 캘리브레이션/수집/즐겨찾기/수동 지도 채널.
import { parseBooleanPanelActionPayload, sanitizePanelSettings } from '../../support/panel-schema';
import { log } from '../../data/db';
import { broadcastMinimapState, minimapStatePayload } from '../minimap/minimap-state-payload';
import { captureCenterAtlas, capturePointAtlas } from '../minimap/minimap-pose-projection';
import { broadcast } from '../overlay/broadcast';
import { minimapDataActive } from '../minimap/minimap-runtime-state';
import { clearMinimapRoster, pushMarkers } from '../minimap/minimap-roster-push';
import { notifyEngineMinimapAnchor } from '../minimap/engine-anchor-sync';
import { clearOverlayInputTargets } from '../overlay/overlay-input-targets';
import { clearCalibrationCaches, ensureCalibrationStamps, rebuildCalibrationField } from '../runtime/calibration/calibration-apply';
import { clearLocation } from '../runtime/calibration/location-apply';
import { clearMinimapAnchor, commitMinimapAnchor } from '../minimap/minimap-anchor-state';
import { clearMinimapCloseVerify } from '../minimap/minimap-state-reset';
import { applyCollected, queueAccount } from '../hoyolab/hoyolab-collection-mutations';
import { calibrationStatePayload } from '../runtime/calibration/calibration-state';
import { panelPreferences } from '../panel/panel-preferences';
import { isOptionalPositiveInt, isRecord, nonNegativeInt, positiveInt } from '../../data/number-guards';
import { S } from '../../main-state';

function panelSettingsHandler(payload: unknown): unknown {
  // slider patch 검증: 하나라도 위반이면 전체 거부(부분 적용 없음) — renderer/저장 방호.
  const s = sanitizePanelSettings(payload);
  if (!s.ok) return { error: s.reason };
  const cur = panelPreferences();
  const next = {
    ...cur,
    opacity: s.patch.opacity ?? cur.opacity,
    markerSize: s.patch.markerSize ?? cur.markerSize,
    hideCollected: s.patch.hideCollected ?? cur.hideCollected,
  };
  S.persist.setSetting('panel', next);
  broadcast('panel:settings', next);
  pushMarkers();
  return next;
}

function applyCollectedBatchPayload(p: { map_id: number; point_ids: number[]; collected: boolean; only_label_ids?: number[] }): unknown {
  const targets: number[] = [];
  for (const id of p.point_ids) {
    if (p.only_label_ids) {
      const m = S.persist.markerById(p.map_id, id);
      if (!m || !p.only_label_ids.includes(m.label_id)) continue;
    }
    targets.push(id);
  }
  return applyCollected(p.map_id, targets.map((point_id) => ({ point_id, collected: Boolean(p.collected) })));
}

function applyFavoriteWithUndo(mapId: number, pointId: number, favorite: boolean): void {
  S.persist.atomic(() => {
    const uh = S.persist.applyFavorites(mapId, [{ point_id: pointId, favorite }]);
    S.persist.pushUndo({ kind: 'favorites', map_id: mapId, entries: uh.previous });
  });
}

function undoCollectedEntries(mapId: number, entries: Array<{ point_id: number; collected: boolean }>): void {
  const collectedRows: Array<{ point_id: number; collected: boolean }> = [];
  const ops: Array<{ point_id: number; action: 'mark' | 'unmark' }> = [];
  for (const e of entries) {
    collectedRows.push({ point_id: e.point_id, collected: e.collected });
    ops.push({ point_id: e.point_id, action: e.collected ? 'mark' : 'unmark' });
  }
  S.persist.applyCollected(mapId, collectedRows);
  S.persist.enqueue(queueAccount(), mapId, ops);
}

function undoFavoriteEntries(mapId: number, entries: Array<{ point_id: number; favorite: boolean; note?: string | null }>): void {
  const favoriteRows = entries.map((e) => ({ point_id: e.point_id, favorite: e.favorite, note: e.note }));
  S.persist.applyFavorites(mapId, favoriteRows);
}

function performUndo(): unknown {
  const result = S.persist.atomic(() => {
    const last = S.persist.popUndo();
    if (!last || !last.entries.length) return { ok: false, reason: '취소 항목 없음' };
    if (last.kind === 'collected') {
      undoCollectedEntries(last.map_id, last.entries);
    } else {
      undoFavoriteEntries(last.map_id, last.entries);
    }
    return { ok: true };
  });
  S.sync.scheduleFlush();
  pushMarkers();
  return result;
}

function handleMapCalibrationSettings(payload: unknown): unknown {
  if (!isRecord(payload)) return { error: '지도 보정 설정 형식 오류' };
  const enabled = payload.enabled;
  if (enabled !== undefined && typeof enabled !== 'boolean') return { error: '지도 보정 사용 값 오류' };
  if (enabled === undefined) return { ok: true, ...calibrationStatePayload() };
  S.persist.setSetting(S.CALIBRATION_ENABLED_KEY, enabled);
  clearCalibrationCaches();
  // 앱 표시뿐 아니라 엔진 검출도 즉시 함께 끈다(재시작 불필요).
  S.engineHandleRef?.client.setMapIcons(enabled);
  if (enabled) {
    ensureCalibrationStamps();
    rebuildCalibrationField(true);
  }
  pushMarkers(true);
  log(S.db, 'info', 'calibration', `지도 아이콘 보정 ${enabled ? '켬' : '끔'} (engine icons ${enabled ? 'on' : 'off'})`);
  return { ok: true, ...calibrationStatePayload() };
}

function parseCalibrationClearMapId(payload: unknown): { error: string } | { mapId: number | undefined } {
  if (payload !== undefined && payload !== null && !isRecord(payload)) return { error: '지도 보정 초기화 형식 오류' };
  const rawMapId = isRecord(payload) ? payload.mapId : undefined;
  if (rawMapId !== undefined && !positiveInt(rawMapId)) return { error: '지도 보정 초기화 지도 ID 오류' };
  return { mapId: rawMapId };
}

function handleMapCalibrationClear(payload: unknown): unknown {
  const parsed = parseCalibrationClearMapId(payload);
  if ('error' in parsed) return { error: parsed.error };
  const mapId = parsed.mapId;
  const removed = S.persist.clearCalibration(mapId);
  clearCalibrationCaches();
  S.calibrationStampsReady = false;
  ensureCalibrationStamps();
  rebuildCalibrationField(true);
  pushMarkers(true);
  log(S.db, 'info', 'calibration', `calibration reset map=${mapId ?? 'all'} pairs=${removed}`);
  return { ok: true, removed, ...calibrationStatePayload() };
}

function handleCollectedSet(payload: unknown): unknown {
  if (!isRecord(payload)) return { error: '수집 상태 형식 오류' };
  if (!isOptionalPositiveInt(payload.map_id) || !nonNegativeInt(payload.point_id) || typeof payload.collected !== 'boolean') {
    return { error: '수집 상태 값 오류' };
  }
  const mapId = (payload.map_id as number | undefined) ?? S.currentMapId ?? S.manualMapId;
  if (!mapId) return { error: '마커 지도가 확인되지 않았다 (수동 지도 선택 필요)' };
  return applyCollected(mapId, [{ point_id: payload.point_id, collected: payload.collected }]);
}

function handleCollectedBatch(payload: unknown): unknown {
  if (!isRecord(payload) || !positiveInt(payload.map_id)
    || !Array.isArray(payload.point_ids) || !payload.point_ids.every(nonNegativeInt)
    || typeof payload.collected !== 'boolean') {
    return { error: '일괄 수집 형식 오류' };
  }
  if (payload.only_label_ids !== undefined && (!Array.isArray(payload.only_label_ids) || !payload.only_label_ids.every(positiveInt))) {
    return { error: '일괄 수집 라벨 형식 오류' };
  }
  return applyCollectedBatchPayload({
    map_id: payload.map_id,
    point_ids: payload.point_ids as number[],
    collected: payload.collected,
    ...(payload.only_label_ids ? { only_label_ids: payload.only_label_ids as number[] } : {}),
  });
}

function handleFavoritesSet(payload: unknown): unknown {
  if (!isRecord(payload) || !nonNegativeInt(payload.point_id) || typeof payload.favorite !== 'boolean' || !isOptionalPositiveInt(payload.map_id)) {
    return { error: '즐겨찾기 형식 오류' };
  }
  const mapId = (payload.map_id as number | undefined) ?? S.currentMapId ?? S.manualMapId;
  if (!mapId) return { error: '마커 지도가 확인되지 않았다' };
  applyFavoriteWithUndo(mapId, payload.point_id, payload.favorite);
  pushMarkers();
  return true;
}

function parseLayerSelection(payload: unknown, field: string): { ok: true; value: number | null } | { ok: false; error: string } {
  if (payload === null) return { ok: true, value: null };
  if (!positiveInt(payload)) {
    return { ok: false, error: `${field} 값이 올바르지 않습니다.` };
  }
  return { ok: true, value: payload };
}

function handleFloorSet(payload: unknown): unknown {
  const parsed = parseLayerSelection(payload, '층');
  if (!parsed.ok) return parsed;
  S.manualFloor = parsed.value;
  S.engineHandleRef?.client.setLayer(S.manualFloor === null ? 'auto' : 'floor', S.manualFloor, S.manualMapId);
  clearLocation('수동 층 변경');
  clearMinimapAnchor();
  broadcastMinimapState();
  return true;
}

function handleMapSelect(payload: unknown): unknown {
  const parsed = parseLayerSelection(payload, '지도');
  if (!parsed.ok) return parsed;
  S.manualMapId = parsed.value;
  S.engineHandleRef?.client.setLayer(S.manualFloor === null ? 'auto' : 'floor', S.manualFloor, S.manualMapId);
  clearLocation('수동 지도 변경');
  clearMinimapAnchor();
  broadcastMinimapState();
  return true;
}

function currentMinimapAnchorPoint(): { ok: false; reason: string } | { ok: true; point: { x: number; y: number }; player: NonNullable<typeof S.latestLocation>['player']; mapId: number } {
  const mapId = S.currentMapId;
  if (!S.mapOpen || !S.mapLocated || !S.latestLocation) return { ok: false, reason: '큰 지도에서 위치를 인식한 뒤 눌러 주세요.' };
  if (mapId === null) return { ok: false, reason: '현재 지도를 확인한 뒤 눌러 주세요.' };
  const player = S.latestLocation.player;
  const point = (player ? capturePointAtlas(S.latestLocation.affine, player.x, player.y) : null) ?? captureCenterAtlas(S.latestLocation.affine);
  if (!point) return { ok: false, reason: '지도 기준 위치를 계산하지 못했습니다.' };
  return { ok: true, point, player, mapId };
}

function handleMinimapAnchorNow(): unknown {
  const resolved = currentMinimapAnchorPoint();
  if (!resolved.ok) return resolved;
  commitMinimapAnchor({
    anchor: { mapId: resolved.mapId, floor: S.lastFloor, x: resolved.point.x, y: resolved.point.y },
    source: resolved.player ? 'player' : 'manual',
    track: { dx: 0, dy: 0 },
  });
  clearMinimapCloseVerify();
  notifyEngineMinimapAnchor(S.minimapAnchorSource, true);
  broadcastMinimapState();
  return { ok: true, ...minimapStatePayload() };
}

export function buildMarkerCalibrationHandlers(): Record<string, (payload: unknown, sender?: Electron.WebContents) => Promise<unknown> | unknown> {
  return {
    'filters:set': (payload) => S.panelActionMap['filters:set'](payload),
    'filters:region': (payload) => S.panelActionMap['filters:region'](payload),
    'filters:set_all': (payload) => {
      const parsed = parseBooleanPanelActionPayload(payload);
      return parsed.ok ? S.panelActionMap['filters:set_all']({ value: parsed.value }) : { error: parsed.reason };
    },
    'panel:collapse': (payload) => {
      const parsed = parseBooleanPanelActionPayload(payload);
      return parsed.ok ? S.panelActionMap['panel:collapse']({ value: parsed.value }) : { error: parsed.reason };
    },
    'panel:settings': panelSettingsHandler,
    'map_calibration:settings': handleMapCalibrationSettings,
    'map_calibration:clear': handleMapCalibrationClear,
    'collected:set': handleCollectedSet,
    'collected:batch': handleCollectedBatch,
    'favorites:set': handleFavoritesSet,
    'undo': performUndo,
    'floor:set': handleFloorSet,
    'map:select': handleMapSelect,
    'minimap:anchor_now': handleMinimapAnchorNow,
  };
}
