// HoYoLAB 동기화 대기 쓰기 배치 준비 로직 직접 단위 테스트.
import { describe, expect, it, vi } from 'vitest';
import type { Persist } from '../../../electron/data/persist/persist';
import { preparePendingSyncBatch } from '../../../electron/hoyolab/hoyolab-sync-write';

function pendingOp(id: number, mapId: number, pointId: number, action: 'mark' | 'unmark', attempts = 0) {
  return { id, map_id: mapId, point_id: pointId, action, attempts };
}

function makeOwner() {
  const pendingOps = vi.fn();
  const setOpState = vi.fn();
  const setOpAction = vi.fn();
  const getCollected = vi.fn();
  const owner = { pendingOps, setOpState, setOpAction, getCollected } as unknown as Persist;
  return { owner, pendingOps, setOpState, setOpAction, getCollected };
}

describe('preparePendingSyncBatch', () => {
  it('returns null when there are no pending ops', () => {
    const { owner, pendingOps, getCollected } = makeOwner();
    pendingOps.mockReturnValue([]);
    expect(preparePendingSyncBatch(owner, 'acct')).toBeNull();
    expect(pendingOps).toHaveBeenCalledWith('acct', 500);
    expect(getCollected).not.toHaveBeenCalled();
  });

  it('keeps the latest op per point, supersedes older ones, and follows local collected state', () => {
    const { owner, pendingOps, setOpState, setOpAction, getCollected } = makeOwner();
    pendingOps.mockReturnValue([
      pendingOp(1, 2, 10, 'mark'),
      pendingOp(2, 2, 10, 'unmark', 1),
      pendingOp(3, 2, 11, 'mark'),
      pendingOp(4, 7, 20, 'mark'),
    ]);
    getCollected.mockReturnValue(new Set([10]));
    const batch = preparePendingSyncBatch(owner, 'acct');
    expect(setOpState).toHaveBeenCalledWith(1, 'done', '최신 요청으로 대체됨');
    expect(setOpAction).toHaveBeenCalledWith(2, 'mark');
    expect(setOpAction).toHaveBeenCalledWith(3, 'unmark');
    expect(batch).toEqual({
      mapId: 2,
      selected: [
        { id: 2, point_id: 10, action: 'mark', attempts: 1 },
        { id: 3, point_id: 11, action: 'unmark', attempts: 0 },
      ],
      ops: [
        { point_id: 10, action: 'mark' },
        { point_id: 11, action: 'unmark' },
      ],
      counts: { mark: 1, unmark: 1 },
    });
  });

  it('does not rewrite actions that already match local collected state', () => {
    const { owner, pendingOps, setOpAction, getCollected } = makeOwner();
    pendingOps.mockReturnValue([pendingOp(1, 2, 10, 'mark'), pendingOp(2, 2, 11, 'unmark')]);
    getCollected.mockReturnValue(new Set([10]));
    const batch = preparePendingSyncBatch(owner, 'acct');
    expect(setOpAction).not.toHaveBeenCalled();
    expect(batch?.selected).toHaveLength(2);
  });

  it('caps each batch at 100 points', () => {
    const { owner, pendingOps, getCollected } = makeOwner();
    const rows = Array.from({ length: 101 }, (_, index) => pendingOp(index + 1, 2, index + 1, 'mark'));
    pendingOps.mockReturnValue(rows);
    getCollected.mockReturnValue(new Set(rows.map((row) => row.point_id)));
    const batch = preparePendingSyncBatch(owner, 'acct');
    expect(batch?.selected).toHaveLength(100);
    expect(batch?.ops).toHaveLength(100);
    expect(batch?.counts).toEqual({ mark: 100, unmark: 0 });
  });
});
