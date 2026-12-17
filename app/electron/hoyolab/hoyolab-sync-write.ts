// HoYoLAB 동기화 대기 쓰기 배치 정리.
import type { Persist } from '../data/persist/persist';

export interface SyncWriteSelectedOp {
  id: number;
  point_id: number;
  action: 'mark' | 'unmark';
  attempts: number;
}

export interface PreparedSyncWriteBatch {
  mapId: number;
  selected: SyncWriteSelectedOp[];
  ops: Array<{ point_id: number; action: 'mark' | 'unmark' }>;
  counts: { mark: number; unmark: number };
}

export function preparePendingSyncBatch(owner: Persist, account: string): PreparedSyncWriteBatch | null {
  const pending = owner.pendingOps(account, 500);
  if (!pending.length) return null;
  const mapId = pending[0].map_id;
  const latest = new Map<number, { id: number; map_id: number; point_id: number; action: 'mark' | 'unmark'; attempts: number }>();
  const superseded: number[] = [];
  for (const op of pending) {
    if (op.map_id !== mapId) continue;
    const previous = latest.get(op.point_id);
    if (previous) superseded.push(previous.id);
    latest.set(op.point_id, op);
  }
  for (const id of superseded) owner.setOpState(id, 'done', '최신 요청으로 대체됨');
  if (!latest.size) return null;

  // 큐의 action보다 현재 로컬 수집 상태를 우선한다. 예전 큐가 로컬과
  // 어긋난 채 남아 있어도 지도 아이콘과 앱 상태가 다시 갈라지지 않는다.
  const collected = owner.getCollected(mapId);
  const selected: SyncWriteSelectedOp[] = [];
  for (const op of latest.values()) {
    const action = collected.has(op.point_id) ? 'mark' : 'unmark';
    if (action !== op.action) owner.setOpAction(op.id, action);
    selected.push({ id: op.id, point_id: op.point_id, action, attempts: op.attempts });
    if (selected.length >= 100) break;
  }
  const ops = selected.map((op) => ({ point_id: op.point_id, action: op.action }));
  const counts = ops.reduce(
    (out, op) => { out[op.action] += 1; return out; },
    { mark: 0, unmark: 0 },
  );
  return { mapId, selected, ops, counts };
}
