// 설정 / 필터 / 수집 / 즐겨찾기 / 실행 취소 / 동기화 큐를 SQLite에 영속화하는 상태 레이어.
// 표시 필터는 수집·핀 상태를 절대 변경하지 않는다(SPEC §3).
import { log } from '../db';
import { randomUUID } from 'node:crypto';
import { PersistMarkers } from './persist-markers';
export type { Profile, GameWindowConfig, PanelSettings } from './persist-base';
export type { CalibrationRow } from './persist-calibration';

export class Persist extends PersistMarkers {
  createProfile(name: string): Persist {
    const clean = name?.trim();
    if (!clean || clean.length > 80) throw new Error('프로필 이름은 1~80자');
    const id = randomUUID();
    this.db.prepare("INSERT INTO profiles VALUES (?,?,'local',NULL,?)").run(id, clean, Date.now());
    return new Persist(this.db, id);
  }
  activateProfile(id: string): Persist {
    if (id === 'legacy-quarantine') throw new Error('격리된 기록은 활성화할 수 없음');
    const next = new Persist(this.db, id);
    this.setSetting('profile.active', id);
    return next;
  }
  getCollectedCounts(mapId: number, labelId?: number): { total: number; collected: number } {
    if (labelId !== undefined) {
      const row = this.db
        .prepare(`
          SELECT COUNT(*) total, COALESCE(SUM(c.collected),0) collected
          FROM marker_cache m LEFT JOIN collected_states c
            ON c.profile_id=? AND c.map_id = m.map_id AND c.point_id = m.point_id
          WHERE m.map_id=? AND m.label_id=?
        `)
        .get(this.profileId,mapId, labelId) as { total: number; collected: number };
      return { total: row.total, collected: row.collected };
    }
    const row = this.db
      .prepare(`
        SELECT COUNT(*) total, COALESCE(SUM(c.collected),0) collected
        FROM marker_cache m LEFT JOIN collected_states c ON c.profile_id=? AND c.map_id=m.map_id AND c.point_id=m.point_id
        WHERE m.map_id=?
      `)
      .get(this.profileId,mapId) as { total: number; collected: number };
    return { total: row.total, collected: row.collected };
  }
  // ---- undo ----
  pushUndo(payload: { kind: 'collected' | 'favorites'; map_id: number; entries: Array<{ point_id: number; collected: boolean; favorite: boolean; note?: string | null }> }): number {
    const r = this.db.prepare('INSERT INTO undo_log (profile_id,created_at, payload) VALUES (?,?,?)').run(this.profileId,Date.now(), JSON.stringify(payload));
    // 최대 200개 보관
    this.db.prepare('DELETE FROM undo_log WHERE profile_id=? AND id NOT IN (SELECT id FROM undo_log WHERE profile_id=? ORDER BY id DESC LIMIT 200)').run(this.profileId,this.profileId);
    return Number(r.lastInsertRowid);
  }

  popUndo(): null | { kind: 'collected' | 'favorites'; map_id: number; entries: Array<{ point_id: number; collected: boolean; favorite: boolean; note?: string | null }> } {
    const row = this.db
      .prepare(`
        SELECT id, payload FROM undo_log WHERE profile_id=? ORDER BY id DESC LIMIT 1
      `)
      .get(this.profileId) as { id: number; payload: string } | undefined;
    if (!row) return null;
    this.db.prepare('DELETE FROM undo_log WHERE profile_id=? AND id=?').run(this.profileId,row.id);
    try {
      return JSON.parse(row.payload);
    } catch (error) {
      log(this.db, 'error', 'undo', 'undo payload parse 실패', error);
      return null;
    }
  }
  /** 앱이 마지막으로 닫힐 때 즉시 반영이므로 재시작 후 복원을 여기서 검증한다. */
  hasPersistedSettings(): boolean {
    const row = this.db.prepare('SELECT COUNT(*) c FROM settings').get() as { c: number };
    return row.c > 0;
  }
}
