// SQLite 재시작 영속성 + 실행 취소 + 필터/collected 분리 검증.
import { describe, expect, it, beforeEach } from 'vitest';
import { openDb } from '../electron/db';
import { Persist } from '../electron/persist';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = mkdtempSync(path.join(os.tmpdir(), 'genshin-overlay-db-'));

beforeEach(() => {
  for (const f of ['genshin-overlay.sqlite3']) {
    const p = path.join(TMP, f);
    if (rmSafe(p)) void 0;
  }
});
function rmSafe(p: string): boolean {
  try { rmSync(p, { force: true }); return true; } catch { return false; }
}

describe('SQLite persistence', () => {
  it('재시작 후 필터·설정·collected·undo가 유지된다', () => {
    const db1 = openDb(TMP, 'test-app-root');
    const p1 = new Persist(db1);
    p1.setLabelFilter(13, false);
    p1.setSetting('panel', { opacity: 0.85, markerSize: 1.3, hideCollected: true });
    p1.upsertMarkers([{ map_id: 2, point_id: 107135, label_id: 46, area_id: 16, x: 10300, y: 4680, floor_id: null, group_id: null, source: 'bundled' }]);
    const r = p1.applyCollected(2, [{ point_id: 107135, collected: true, source: 'local' }]);
    p1.pushUndo({ kind: 'collected', map_id: 2, entries: r.previous });
    p1.setAllLabelFilters(false);
    expect(Array.from(p1.getLabelFilters().entries()).filter(([, v]) => v)).toHaveLength(0);
    db1.close();

    // 재오픈 → 동일 파일에서 읽기를 재개한다
    const db2 = openDb(TMP, 'test-app-root');
    const p2 = new Persist(db2);
    expect(p2.getLabelFilters().get(13)).toBe(false);
    expect(p2.getCollected(2).has(107135)).toBe(true);
    expect(p2.getSetting<{ opacity: number }>('panel', null).opacity).toBe(0.85);
    const undo = p2.popUndo();
    expect(undo?.kind).toBe('collected');
    expect(undo?.entries[0]).toMatchObject({ point_id: 107135, collected: false });
    // undo 적용 → 수집 상태 복원
    p2.applyCollected(2, undo!.entries.map((e) => ({ point_id: e.point_id, collected: e.collected })));
    expect(p2.getCollected(2).has(107135)).toBe(false);
  });

  it('일괄 해제 후 실행 취소가 개별+일괄을 되돌린다', () => {
    const db = openDb(TMP + '_batch.sqlite3', 'test-app-root');
    const p = new Persist(db);
    const pts = [1, 2, 3, 4];
    p.upsertMarkers(pts.map((id) => ({ map_id: 2, point_id: id, label_id: 13, area_id: 1, x: 100, y: 100, floor_id: null, group_id: null, source: 'bundled' })));
    const r1 = p.applyCollected(2, pts.map((point_id) => ({ point_id, collected: true })));
    p.pushUndo({ kind: 'collected', map_id: 2, entries: r1.previous });
    expect(p.getCollected(2).size).toBe(4);
    const undo = p.popUndo();
    p.applyCollected(2, undo!.entries.map((e) => ({ point_id: e.point_id, collected: e.collected })));
    expect(p.getCollected(2).size).toBe(0);
  });

  it('필터 변경은 collected·즐겨찾기를 절대 수정하지 않는다', () => {
    const db = openDb(TMP + '_filter.sqlite3', 'test-app-root');
    const p = new Persist(db);
    p.upsertMarkers([{ map_id: 2, point_id: 5, label_id: 46, area_id: 1, x: 1, y: 1, floor_id: null, group_id: null, source: 'bundled' }]);
    p.applyCollected(2, [{ point_id: 5, collected: true }]);
    p.applyFavorites(2, [{ point_id: 5, favorite: true }]);
    p.setLabelFilter(46, false);
    p.setAllLabelFilters(false);
    p.setLabelFilter(46, true);
    expect(p.getCollected(2).has(5)).toBe(true);
    expect(p.getFavorites(2).has(5)).toBe(true);
  });

  it('sync_queue 상태 전이와 재시도 복구를 검증한다', () => {
    const db = openDb(TMP + '_sync.sqlite3', 'test-app-root');
    const p = new Persist(db);
    db.prepare("UPDATE profiles SET kind='sync',account_id='acct-1' WHERE id=?").run(p.profileId); // mock verified link
    const ids = p.enqueue('acct-1', 2, [{ point_id: 7, action: 'mark' }, { point_id: 8, action: 'unmark' }]);
    expect(ids.length).toBe(2);
    const pending = p.pendingOps('acct-1');
    expect(pending).toHaveLength(2);
    p.setOpState(ids[0], 'inflight');
    p.setOpState(ids[1], 'error', '서버 500');
    p.setErrorOpsBackToPending('acct-1');
    expect(p.pendingOps('acct-1')).toHaveLength(2);
  });

  it('계정 미식별(enqueue account null)은 큐에 넣지 않는다', () => {
    const db = openDb(TMP + '_acct.sqlite3', 'test-app-root');
    const p = new Persist(db);
    p.enqueue(null, 2, [{ point_id: 1, action: 'mark' }]);
    expect(p.pendingOps('nonexistent')).toHaveLength(0);
  });

  it('명시적 동기화는 반복 실패한 작업의 시도 횟수를 초기화해 다시 대기시킨다', () => {
    const db = openDb(TMP + '_retry-error.sqlite3', 'test-app-root');
    const p = new Persist(db);
    db.prepare("UPDATE profiles SET kind='sync',account_id='acct-retry' WHERE id=?").run(p.profileId);
    const [id] = p.enqueue('acct-retry', 2, [{ point_id: 9, action: 'mark' }]);
    p.setOpState(id, 'error', '재조회 검증 실패');
    expect(p.pendingOps('acct-retry')).toHaveLength(0);
    expect(p.retryErrorOps('acct-retry')).toBe(1);
    const pending = p.pendingOps('acct-retry');
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ point_id: 9, attempts: 0 });
  });

  it('같은 포인트의 이전 pending/error 작업은 최신 토글로 대체한다', () => {
    const db = openDb(TMP + '_supersede.sqlite3', 'test-app-root');
    const p = new Persist(db);
    db.prepare("UPDATE profiles SET kind='sync',account_id='acct-supersede' WHERE id=?").run(p.profileId);
    p.enqueue('acct-supersede', 2, [{ point_id: 7, action: 'mark' }]);
    const [first] = p.pendingOps('acct-supersede');
    p.setOpState(first.id, 'error', '일시 오류');
    p.enqueue('acct-supersede', 2, [{ point_id: 7, action: 'unmark' }]);
    // mark/unmark가 둘 다 남아 한 배치에서 서로를 취소하면 재조회 검증이
    // 영원히 실패한다. 최신 의도 하나만 pending으로 남아야 한다.
    const pending = p.pendingOps('acct-supersede');
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ point_id: 7, action: 'unmark', attempts: 0 });
    const rows = db
      .prepare('SELECT action,state,last_error FROM sync_queue ORDER BY id')
      .all() as Array<{ action: string; state: string; last_error: string | null }>;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ action: 'mark', state: 'done', last_error: '최신 요청으로 대체됨' });
    expect(rows[1]).toMatchObject({ action: 'unmark', state: 'pending' });
  });
});

describe('대량 쓰기는 한 트랜잭션에 묶인다 (Windows main 루프 정지 방지)', () => {
  // 트랜잭션 없이 행마다 커밋하면 NTFS+백신 환경에서 fsync가 행당 수~수십 ms 걸려
  // 수천 포인트 동안 Electron main 루프가 멈췄다(타이머·IPC·로그 전부 정지).
  // 루프 중간에 throw를 넣어 앞 행이 롤백되는지로 단일 트랜잭션 여부를 검증한다.
  const BAD = undefined as unknown as number;

  it('putRemoteSnapshot: 도중 실패 시 앞 행도 롤백된다', () => {
    const db = openDb(TMP + '_remote.sqlite3', 'test-app-root');
    const p = new Persist(db);
    p.linkProfile('acct');
    expect(() => p.putRemoteSnapshot(2, 'acct', [1, 2, BAD], true)).toThrow();
    expect(p.remoteSnapshotPoints(2, 'acct').size).toBe(0);
    // 이후 같은 계정 스냅샷을 다시 쓰면 정상적으로 들어간다.
    p.putRemoteSnapshot(2, 'acct', [3, 4], true);
    expect(Array.from(p.remoteSnapshotPoints(2, 'acct')).sort()).toEqual([3, 4]);
    db.close();
  });

  it('upsertMarkers: 도중 실패 시 앞 행도 롤백된다', () => {
    const db = openDb(TMP + '_markers.sqlite3', 'test-app-root');
    const p = new Persist(db);
    expect(() => p.upsertMarkers([
      { map_id: 2, point_id: 1, label_id: 46, area_id: 16, x: 1, y: 1, floor_id: null, group_id: null, source: 'bundled' },
      { map_id: 2, point_id: BAD, label_id: 46, area_id: 16, x: 2, y: 2, floor_id: null, group_id: null, source: 'bundled' },
    ])).toThrow();
    expect(p.markerById(2, 1)).toBeNull();
    db.close();
  });

  it('enqueue: 도중 실패 시 앞 작업도 롤백된다', () => {
    const db = openDb(TMP + '_enqueue.sqlite3', 'test-app-root');
    const p = new Persist(db);
    p.linkProfile('acct');
    expect(() => p.enqueue('acct', 2, [
      { point_id: 1, action: 'mark' },
      { point_id: BAD, action: 'mark' },
    ])).toThrow();
    expect(p.pendingOps('acct')).toHaveLength(0);
    db.close();
  });

  it('upsertLabelMeta: 도중 실패 시 앞 행도 롤백된다', () => {
    const db = openDb(TMP + '_labels.sqlite3', 'test-app-root');
    const p = new Persist(db);
    expect(() => p.upsertLabelMeta([
      { label_id: 1, name: '첫 번째', parent_id: 0 },
      { label_id: BAD, name: '깨진 값', parent_id: 0 },
    ])).toThrow();
    expect(p.labelNames().has(1)).toBe(false);
    db.close();
  });
});
