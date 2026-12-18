// 마커 개수 브로드캐스트와 층 rect/로그 스로틀 캐시.
import fs from 'node:fs';
import path from 'node:path';
import type { FloorRect } from '../../map/marker-visibility';
import { logFailure } from '../../support/errorhandler';
import { broadcast } from '../overlay/broadcast';
import { S } from '../../main-state';

export function broadcastCountsState(): void {
  const mid = S.currentMapId ?? S.manualMapId;
  if (mid != null && !S.markerTotals.has(mid)) S.markerTotals.set(mid, S.persist.markerCountByMap(mid));
  const total = mid == null ? null : S.markerTotals.get(mid);
  const counts = mid == null || total === undefined ? null : { total, collected: S.persist.getCollected(mid).size };
  const signature = JSON.stringify([S.persist.profileId, mid, counts]);
  if (signature === S.countsSignature) return;
  S.countsSignature = signature;
  broadcast('counts:set', counts);
}

let lastFloorRectWarnAt = 0;

function parseFloorRectRow(row: { id?: unknown; rect?: unknown }): [number, FloorRect] | null {
  const id = Number(row?.id);
  const rect = row?.rect;
  if (!Number.isSafeInteger(id) || id <= 0 || !Array.isArray(rect) || rect.length !== 4) return null;
  const vals = rect.map(Number);
  if (!vals.every(Number.isFinite) || vals[2] < vals[0] || vals[3] < vals[1]) return null;
  return [id, [vals[0], vals[1], vals[2], vals[3]]];
}

export function loadFloorRects(): Map<number, FloorRect> {
  if (S.floorRectsById) return S.floorRectsById;
  S.floorRectsById = new Map();
  try {
    const rows = JSON.parse(fs.readFileSync(path.join(S.APP_ROOT, 'game-data', 'data', 'floors.json'), 'utf8')) as Array<{ id?: unknown; rect?: unknown }>;
    for (const row of rows) {
      const parsed = parseFloorRectRow(row);
      if (parsed) S.floorRectsById.set(parsed[0], parsed[1]);
    }
  } catch (error) {
    if (Date.now() - lastFloorRectWarnAt >= S.MARKER_LOG_THROTTLE_MS) {
      lastFloorRectWarnAt = Date.now();
      logFailure(S.db, 'warn', 'minimap', '층 rect 로딩 실패', error);
    }
  }
  return S.floorRectsById;
}

export function isMarkerLogDue(now = Date.now()): boolean {
  return now - S.lastMarkerLogAt >= S.MARKER_LOG_THROTTLE_MS;
}

export function markMarkerLogEmitted(now = Date.now()): void {
  S.lastMarkerLogAt = now;
}
