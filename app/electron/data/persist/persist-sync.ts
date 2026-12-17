// 동기화 큐와 원격 스냅샷 저장.
import { PersistCalibration } from './persist-calibration';

export class PersistSync extends PersistCalibration {
  // ---- sync queue ----
  enqueue(accountId: string | null, mapId: number, ops: Array<{ point_id: number; action: 'mark' | 'unmark' }>): number[] {
    const profile = this.profile();
    if (!accountId || profile.kind !== 'sync' || profile.account_id !== accountId) return []; // verified profile/account ownership required
    const ins = this.db.prepare(`
      INSERT INTO sync_queue (profile_id,account_id, map_id, point_id, action, state, created_at, updated_at)
      VALUES (:profile_id, :account_id, :map_id, :point_id, :action, 'pending', :created_at, :updated_at)
    `);
    // 같은 포인트를 연달아 토글하면 이전 대기/실패 작업은 최신 의도로 대체한다.
    // 이렇게 하지 않으면 mark/unmark가 한 배치에 함께 들어가 재조회 검증이
    // 영원히 실패하고, 그 항목이 다시 pending으로 돌아와 큐 전체를 막는다.
    const supersede = this.db.prepare(`
      UPDATE sync_queue SET state='done', last_error='최신 요청으로 대체됨', updated_at=:updated_at
      WHERE profile_id=:profile_id AND account_id=:account_id AND map_id=:map_id
        AND point_id=:point_id AND state IN ('pending','error')
    `);
    const ids: number[] = [];
    const now = Date.now();
    // 대량 push는 수천 op×2 문을 낸다. 행마다 커밋하면 main 루프가 오래 멈추므로 묶는다.
    this.atomic(() => {
      for (const op of ops) {
        supersede.run({
          updated_at: now,
          profile_id: this.profileId,
          account_id: accountId,
          map_id: mapId,
          point_id: op.point_id,
        });
        const r = ins.run({
          profile_id: this.profileId,
          account_id: accountId,
          map_id: mapId,
          point_id: op.point_id,
          action: op.action,
          created_at: now,
          updated_at: now,
        });
        ids.push(Number(r.lastInsertRowid));
      }
    });
    return ids;
  }

  pendingOps(accountId: string, limit = 100): Array<{ id: number; map_id: number; point_id: number; action: 'mark' | 'unmark'; attempts: number }> {
    return this.db
      .prepare(`
        SELECT id, map_id, point_id, action, attempts FROM sync_queue
        WHERE profile_id=:profile_id AND account_id=:account_id AND state='pending'
        ORDER BY id LIMIT :limit
      `)
      .all({ profile_id: this.profileId, account_id: accountId, limit }) as Array<{
        id: number;
        map_id: number;
        point_id: number;
        action: 'mark' | 'unmark';
        attempts: number;
      }>;
  }

  setOpState(id: number, state: 'pending' | 'inflight' | 'done' | 'error' | 'conflict', error?: string, requestId?: string): void {
    this.db
      .prepare(`
        UPDATE sync_queue
        SET state=:state, last_error=:last_error, request_id=:request_id, updated_at=:updated_at
        WHERE profile_id=:profile_id AND id=:id
      `)
      .run({
        state,
        last_error: error ?? null,
        request_id: requestId ?? null,
        updated_at: Date.now(),
        profile_id: this.profileId,
        id,
      });
  }

  /**
   * 사이트 페이지에서 직접 바뀐 포인트와 같은 대기/오류 작업을 완료 처리한다.
   * 이미 서버에 반영된 변경이므로 다시 보내지 않고, 반대 의도의 오래된 작업이
   * 뒤늦게 전송되어 페이지·서버 상태를 덮어쓰지 않게 한다.
   */
  supersedePendingOps(accountId: string | null, mapId: number, pointIds: number[], reason = '최신 요청으로 대체됨'): number {
    if (!accountId || this.profile().kind !== 'sync' || this.profile().account_id !== accountId) return 0;
    const upd = this.db.prepare(`
      UPDATE sync_queue SET state='done', last_error=:reason, updated_at=:updated_at
      WHERE profile_id=:profile_id AND account_id=:account_id AND map_id=:map_id
        AND point_id=:point_id AND state IN ('pending','error')
    `);
    let changed = 0;
    this.atomic(() => {
      const now = Date.now();
      for (const pointId of pointIds) {
        const info = upd.run({
          reason,
          updated_at: now,
          profile_id: this.profileId,
          account_id: accountId,
          map_id: mapId,
          point_id: pointId,
        });
        changed += Number(info.changes ?? 0);
      }
    });
    return changed;
  }

  setOpAction(id: number, action: 'mark' | 'unmark'): void {
    this.db
      .prepare('UPDATE sync_queue SET action=:action, updated_at=:updated_at WHERE profile_id=:profile_id AND id=:id')
      .run({ action, updated_at: Date.now(), profile_id: this.profileId, id });
  }

  /** 쓰기 요청에 포함된 행을 한 번에 in-flight로 표시하고 시도 횟수를 올린다. */
  markOpsInflight(ids: number[], requestId: string): void {
    if (!ids.length) return;
    const upd = this.db.prepare(`
      UPDATE sync_queue SET state='inflight', attempts=attempts+1, request_id=:request_id, updated_at=:updated_at
      WHERE profile_id=:profile_id AND id=:id
    `);
    this.atomic(() => {
      const now = Date.now();
      for (const id of ids) {
        upd.run({ request_id: requestId, updated_at: now, profile_id: this.profileId, id });
      }
    });
  }

  setErrorOpsBackToPending(accountId: string): void {
    this.db
      .prepare(`
        UPDATE sync_queue SET state='pending', updated_at=:updated_at
        WHERE profile_id=:profile_id AND account_id=:account_id AND state IN ('error','inflight')
      `)
      .run({ updated_at: Date.now(), profile_id: this.profileId, account_id: accountId });
  }

  /** 연결 유실·재시작으로 in-flight 멈춘 작업을 재충전한다. */
  requeueStaleInflight(olderThanMs: number): void {
    this.db
      .prepare(`
        UPDATE sync_queue SET state='pending', updated_at=:updated_at
        WHERE profile_id=:profile_id AND state='inflight' AND updated_at < :cutoff
      `)
      .run({ updated_at: Date.now(), profile_id: this.profileId, cutoff: Date.now() - olderThanMs });
  }

  /** 사용자가 '지금 동기화'를 누르면 반복 실패한 항목도 시도 횟수를 초기화해 다시 보낸다. */
  retryErrorOps(accountId: string): number {
    const info = this.db
      .prepare(`
        UPDATE sync_queue SET state='pending', attempts=0, updated_at=:updated_at
        WHERE profile_id=:profile_id AND account_id=:account_id AND state='error'
      `)
      .run({ updated_at: Date.now(), profile_id: this.profileId, account_id: accountId });
    return Number(info.changes ?? 0);
  }

  // ---- remote snapshot ----
  putRemoteSnapshot(mapId: number, accountId: string, pointIds: number[], complete: boolean): void {
    if (this.profile().kind !== 'sync' || this.profile().account_id !== accountId) return;
    const del = this.db.prepare('DELETE FROM remote_snapshot WHERE profile_id=:profile_id AND map_id=:map_id AND account_id=:account_id');
    const ins = this.db.prepare(`
      INSERT INTO remote_snapshot (profile_id,map_id, account_id, point_id, marked, fetched_at)
      VALUES (:profile_id, :map_id, :account_id, :point_id, :marked, :fetched_at)
      ON CONFLICT(profile_id,map_id,account_id,point_id) DO UPDATE SET
        marked=excluded.marked, fetched_at=excluded.fetched_at
    `);
    // 트랜잭션 없이는 행마다 커밋된다. NTFS+백신 환경에서 fsync가 건당 수~수십 ms라
    // 수천 포인트를 쓰는 동안 Electron main 루프가 통째로 멈춰(타이머·IPC·로그 전부
    // 정지) '응답 대기 중'이 60초를 넘겼다. 반드시 한 트랜잭션에 묶는다.
    this.atomic(() => {
      if (complete) del.run({ profile_id: this.profileId, map_id: mapId, account_id: accountId }); // 완전 스냅샷일 때만 기존 목록을 교체한다.
      const fetchedAt = Date.now();
      for (const pointId of pointIds) {
        ins.run({
          profile_id: this.profileId,
          map_id: mapId,
          account_id: accountId,
          point_id: pointId,
          marked: 1,
          fetched_at: fetchedAt,
        });
      }
    });
  }

  remoteSnapshotPoints(mapId: number, accountId: string): Set<number> {
    const rows = this.db
      .prepare('SELECT point_id FROM remote_snapshot WHERE profile_id=:profile_id AND map_id=:map_id AND account_id=:account_id AND marked=1')
      .all({ profile_id: this.profileId, map_id: mapId, account_id: accountId }) as Array<{ point_id: number }>;
    return new Set(rows.map((r) => r.point_id));
  }

  /** 명시적 HoYoLAB → 앱 덮어쓰기. 로컬 collected만 바꾸고 즐겨찾기·설정은 보존한다. */
  replaceCollectedFromRemote(mapId: number, accountId: string, pointIds: number[]): {
    previous: Array<{ point_id: number; collected: boolean; favorite: boolean; note?: string | null }>;
    changed: number;
  } {
    const remote = new Set(pointIds);
    const current = this.getCollected(mapId);
    const ids = new Set<number>([...remote, ...current]);
    const updates: Array<{ point_id: number; collected: boolean }> = [];
    for (const pointId of ids) {
      const wanted = remote.has(pointId);
      if (current.has(pointId) !== wanted) updates.push({ point_id: pointId, collected: wanted });
    }
    const previous = updates.length === 0
      ? []
      : this.applyCollected(mapId, updates.map((u) => ({ ...u, source: 'remote', accountId }))).previous;
    return { previous, changed: updates.length };
  }
}
