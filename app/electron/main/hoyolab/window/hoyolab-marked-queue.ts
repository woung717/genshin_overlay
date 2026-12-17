// 검증된 HoYoLAB Pin/Unpin 변경을 지도 페이지 적용 대기열에 넣는다.
import { normalizeHoyolabMarkedChanges, scheduleHoyolabMapMarkedFlush } from '../hoyolab-marked-changes';
import { S } from '../../../main-state';

export function queueHoyolabMapMarkedChanges(mapId: number, rawChanges: unknown): void {
  if (!Number.isSafeInteger(mapId) || mapId <= 0 || S.shuttingDown || S.fixtureMode) return;
  const changes = normalizeHoyolabMarkedChanges(rawChanges);
  if (!changes.length) return;
  let pending = S.hoyolabMapPendingMarked.get(mapId);
  if (!pending) {
    pending = new Map();
    S.hoyolabMapPendingMarked.set(mapId, pending);
  }
  const now = Date.now();
  for (const change of changes) {
    pending.set(change.point_id, {
      change,
      version: ++S.hoyolabMapPendingMarkedVersion,
      at: now,
    });
  }
  scheduleHoyolabMapMarkedFlush(0);
}
