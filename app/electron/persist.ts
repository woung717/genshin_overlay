// 설정 / 필터 / 수집 / 즐겨찾기 / 실행 취소 / 동기화 큐를 SQLite에 영속화하는 상태 레이어.
// 표시 필터는 수집·핀 상태를 절대 변경하지 않는다(SPEC §3).
import type { Db } from './db';
import { log } from './db';
import type { ProgressDocument } from './progress';
import { randomUUID } from 'node:crypto';

export interface Profile { id: string; name: string; kind: 'local' | 'sync'; account_id: string | null; created_at: number }

/** 지도 아이콘 캘리브레이션 페어. 프로필과 무관한 전역 데이터다. */
export interface CalibrationRow {
  map_id: number;
  floor_key: number;
  point_id: number;
  area_id: number | null;
  kind: string;
  hoyolab_x: number;
  hoyolab_y: number;
  game_x: number;
  game_y: number;
  confidence: number;
  updated_at: number;
}

function finiteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function finiteInteger(value: unknown): number | null {
  return finiteNumber(value) ? Math.trunc(value) : null;
}

export interface GameWindowConfig {
  title?: string;
  pinned?: boolean;
}
export interface PanelSettings {
  collapsed: boolean;
  opacity: number; // 개별 마커 불투명도. 공통 오버레이 레이어의 88%와 별도 적용.
  markerSize: number;
  showCollected: boolean;
  backend?: string;
}

export class Persist {
  readonly profileId: string;
  constructor(private db: Db, profileId?: string) {
    this.profileId = profileId ?? JSON.parse((db.prepare("SELECT value FROM settings WHERE key='profile.active'").get() as { value: string }).value);
    if (!this.profile()) throw new Error('프로필 없음: ' + this.profileId);
  }
  profile(): Profile { return this.db.prepare('SELECT * FROM profiles WHERE id=?').get(this.profileId) as unknown as Profile; }
  profiles(): Profile[] { return this.db.prepare("SELECT * FROM profiles WHERE id != 'legacy-quarantine' ORDER BY created_at,id").all() as unknown as Profile[]; }
  createProfile(name: string): Persist {
    const clean = name?.trim();
    if (!clean || clean.length > 80) throw new Error('프로필 이름은 1~80자');
    const id = randomUUID();
    this.db.prepare("INSERT INTO profiles VALUES (?,?,'local',NULL,?)").run(id, clean, Date.now());
    return new Persist(this.db, id);
  }
  renameProfile(name: string): void {
    const clean = name?.trim();
    if (!clean || clean.length > 80) throw new Error('프로필 이름은 1~80자');
    this.db.prepare('UPDATE profiles SET name=? WHERE id=?').run(clean, this.profileId);
  }
  /** 현재 로컬 프로필을 확인된 HoYoLAB 계정에 연결한다. 기록 자체는 덮어쓰지 않는다. */
  linkProfile(accountId: string): Profile {
    const account = accountId?.trim();
    if (!account || account.length > 128) throw new Error('계정 ID 형식 오류');
    const owner = this.db.prepare('SELECT id FROM profiles WHERE account_id=?').get(account) as { id: string } | undefined;
    if (owner && owner.id !== this.profileId) throw new Error('이 HoYoLAB 계정은 다른 프로필에 이미 연결되어 있습니다.');
    if (this.profile().kind === 'sync' && this.profile().account_id !== account) {
      throw new Error('이미 다른 계정에 연결된 프로필입니다. 새 로컬 프로필을 만든 뒤 연결해 주세요.');
    }
    this.db.prepare("UPDATE profiles SET kind='sync',account_id=? WHERE id=?").run(account, this.profileId);
    return this.profile();
  }
  activateProfile(id: string): Persist {
    if (id === 'legacy-quarantine') throw new Error('격리된 기록은 활성화할 수 없음');
    const next = new Persist(this.db, id);
    this.setSetting('profile.active', id);
    return next;
  }
  /** Nested operations use SAVEPOINT so state, undo and queue either all commit or all roll back. */
  atomic<T>(fn: () => T): T {
    this.db.exec('SAVEPOINT profile_mutation');
    try { const result = fn(); this.db.exec('RELEASE profile_mutation'); return result; }
    catch (error) { this.db.exec('ROLLBACK TO profile_mutation; RELEASE profile_mutation'); throw error; }
  }
  private scopedSetting(key: string): boolean { return key === 'panel' || key === 'panel.collapsed'; }


  exportProfile(): ProgressDocument {
    const collected = this.db.prepare('SELECT map_id,point_id,collected FROM collected_states WHERE profile_id=? ORDER BY map_id,point_id').all(this.profileId) as Array<{map_id:number;point_id:number;collected:number}>;
    const favorites = this.db.prepare('SELECT map_id,point_id,favorite,note FROM favorite_states WHERE profile_id=? ORDER BY map_id,point_id').all(this.profileId) as Array<{map_id:number;point_id:number;favorite:number;note:string|null}>;
    return { format: 'genshin-overlay-progress', version: 2, name: this.profile().name,
      collected: collected.map(r => ({...r,collected:r.collected === 1})),
      favorites: favorites.map(r => ({map_id:r.map_id,point_id:r.point_id,favorite:r.favorite === 1,...(r.note == null ? {} : {note:r.note})})),
      filters: Object.fromEntries(this.getLabelFilters()),
      display: {...this.getSetting('panel',{opacity:0.9,markerSize:1,hideCollected:false}),collapsed:this.getSetting('panel.collapsed',false)} };
  }

  // ---- settings ----
  getSetting<T>(key: string, fallback: T, parse = JSON.parse): T {
    const row = (this.scopedSetting(key)
      ? this.db.prepare('SELECT value FROM profile_settings WHERE profile_id=? AND key=?').get(this.profileId, key)
      : this.db.prepare('SELECT value FROM settings WHERE key=?').get(key)) as { value: string } | undefined;
    if (!row) return fallback;
    try {
      return parse(row.value) as T;
    } catch {
      return fallback;
    }
  }

  setSetting(key: string, value: unknown): void {
    if (this.scopedSetting(key)) {
      this.db.prepare(`INSERT INTO profile_settings VALUES (?,?,?,?) ON CONFLICT(profile_id,key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`)
        .run(this.profileId, key, JSON.stringify(value), Date.now());
      return;
    }
    this.db
      .prepare(`
        INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at
      `)
      .run(key, JSON.stringify(value), Date.now());
  }

  // ---- map calibration (전역: 지도 정합 데이터는 프로필과 무관) ----
  upsertCalibrationPairs(rows: Array<Omit<CalibrationRow, 'updated_at'> & { updated_at?: number }>): void {
    const ins = this.db.prepare(`
      INSERT INTO map_calibration (
        map_id, floor_key, point_id, area_id, kind,
        hoyolab_x, hoyolab_y, game_x, game_y, confidence, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(map_id,floor_key,point_id) DO UPDATE SET
        area_id=excluded.area_id, kind=excluded.kind,
        hoyolab_x=excluded.hoyolab_x, hoyolab_y=excluded.hoyolab_y,
        game_x=excluded.game_x, game_y=excluded.game_y,
        confidence=excluded.confidence, updated_at=excluded.updated_at
    `);
    const fallbackNow = Date.now();
    this.atomic(() => {
      for (const r of rows) {
        if (!r) continue;
        const mapId = finiteInteger(r.map_id);
        const pointId = finiteInteger(r.point_id);
        // floor_id는 null 대신 -1로 저장해 PK의 NULL 중복 문제를 피한다.
        const floorKey = r.floor_key == null ? -1 : finiteInteger(r.floor_key);
        const areaId = r.area_id == null ? null : finiteInteger(r.area_id);
        const kind = typeof r.kind === 'string' ? r.kind.trim() : '';
        if (mapId === null || pointId === null || floorKey === null || kind.length === 0) continue;
        if (r.area_id != null && areaId === null) continue;
        if (!finiteNumber(r.hoyolab_x) || !finiteNumber(r.hoyolab_y)) continue;
        if (!finiteNumber(r.game_x) || !finiteNumber(r.game_y)) continue;
        if (!finiteNumber(r.confidence)) continue;
        const updatedAt = finiteNumber(r.updated_at) ? Math.trunc(r.updated_at) : fallbackNow;
        const confidence = Math.min(1, Math.max(0, r.confidence));
        ins.run(
          mapId, floorKey, pointId, areaId, kind,
          r.hoyolab_x, r.hoyolab_y, r.game_x, r.game_y, confidence, updatedAt,
        );
      }
    });
  }

  /** floorId null은 저장 키 -1(지표)로 조회한다. */
  calibrationPairs(mapId: number, floorId: number | null): CalibrationRow[] {
    return this.db.prepare(`
      SELECT map_id, floor_key, point_id, area_id, kind,
             hoyolab_x, hoyolab_y, game_x, game_y, confidence, updated_at
      FROM map_calibration WHERE map_id=? AND floor_key=?
      ORDER BY point_id
    `).all(mapId, floorId ?? -1) as unknown as CalibrationRow[];
  }

  allCalibrationPairs(): CalibrationRow[] {
    return this.db.prepare(`
      SELECT map_id, floor_key, point_id, area_id, kind,
             hoyolab_x, hoyolab_y, game_x, game_y, confidence, updated_at
      FROM map_calibration ORDER BY map_id, floor_key, point_id
    `).all() as unknown as CalibrationRow[];
  }

  calibrationSummary(): {
    pairs: number;
    maps: Array<{ mapId: number; floorId: number | null; pairs: number; updatedAt: number }>;
  } {
    const rows = this.db.prepare(`
      SELECT map_id, floor_key, COUNT(*) AS pairs, MAX(updated_at) AS updated_at
      FROM map_calibration GROUP BY map_id, floor_key ORDER BY map_id, floor_key
    `).all() as Array<{ map_id: number; floor_key: number; pairs: number; updated_at: number }>;
    const maps = rows.map((r) => ({
      mapId: r.map_id,
      floorId: r.floor_key === -1 ? null : r.floor_key,
      pairs: r.pairs,
      updatedAt: r.updated_at,
    }));
    return { pairs: maps.reduce((sum, m) => sum + m.pairs, 0), maps };
  }

  /** mapId가 없으면 전체 페어+메타를 지운다. 맵별 초기화는 전역 스탬프를 보존한다. */
  clearCalibration(mapId?: number): number {
    return this.atomic(() => {
      if (mapId === undefined) {
        const info = this.db.prepare('DELETE FROM map_calibration').run();
        this.db.prepare('DELETE FROM map_calibration_meta').run();
        return Number(info.changes ?? 0);
      }
      const info = this.db.prepare('DELETE FROM map_calibration WHERE map_id=?').run(mapId);
      return Number(info.changes ?? 0);
    });
  }

  getCalibrationMeta(name: string): string | null {
    const row = this.db.prepare('SELECT value FROM map_calibration_meta WHERE name=?').get(name) as
      | { value: string }
      | undefined;
    return row?.value ?? null;
  }

  setCalibrationMeta(name: string, value: string): void {
    this.db.prepare(`
      INSERT INTO map_calibration_meta (name, value) VALUES (?,?)
      ON CONFLICT(name) DO UPDATE SET value=excluded.value
    `).run(name, value);
  }

  // ---- label filters ----
  getLabelFilters(): Map<number, boolean> {
    const rows = this.db.prepare('SELECT label_id, enabled FROM label_filters WHERE profile_id=?').all(this.profileId) as { label_id: number; enabled: number }[];
    return new Map(rows.map((r) => [r.label_id, r.enabled === 1]));
  }

  setLabelFilter(labelId: number, enabled: boolean): void {
    this.db
      .prepare(`
        INSERT INTO label_filters (profile_id,label_id, enabled, updated_at) VALUES (?,?,?,?)
        ON CONFLICT(profile_id,label_id) DO UPDATE SET enabled=excluded.enabled, updated_at=excluded.updated_at
      `)
      .run(this.profileId, labelId, enabled ? 1 : 0, Date.now());
  }

  /** 라벨과 그 자식들을 한 번에 설정. 존재하지 않은 label들도 row를 만든다(빈 DB '전체 끄기'가 동작). */
  /** 라벨과 그 자식들을 한 번에 설정. 자식 label 아이디 조회는 label_meta에 기반한다. */
  childLabelIds(labelId: number): number[] {
    return (this.db.prepare('SELECT label_id FROM label_meta WHERE parent_id=?').all(labelId) as Array<{ label_id: number }>).map((r) => r.label_id);
  }

  setAllLabelFilters(enabled: boolean): void {
    // 모든 label_meta로 row를 확정해 존재한 것뿐 이닌 무기한 필터 업데이트가 동작하도록 한다.
    this.db
      .prepare(`
        INSERT INTO label_filters (profile_id,label_id, enabled, updated_at)
        SELECT ?,label_id, ?, ? FROM label_meta WHERE true
        ON CONFLICT(profile_id,label_id) DO UPDATE SET enabled=excluded.enabled, updated_at=excluded.updated_at
      `)
      .run(this.profileId, enabled ? 1 : 0, Date.now());
  }

  // ---- collected ----
  getCollected(mapId: number): Set<number> {
    const rows = this.db.prepare('SELECT point_id FROM collected_states WHERE profile_id=? AND map_id=? AND collected=1').all(this.profileId,mapId) as {
      point_id: number;
    }[];
    return new Set(rows.map((r) => r.point_id));
  }

  /** 지도 무관 조회: atlas는 4개 지도(map 2/7/9/34)가 하나의 좌표계를 공유하므로 bbox로만 쿼리한다. */
  markersInBBoxAnyMap(floorId: number | null, bbox: { x0: number; y0: number; x1: number; y1: number }): Array<{
    map_id: number;
    point_id: number;
    label_id: number;
    area_id: number;
    x: number;
    y: number;
    floor_id: number | null;
  }> {
    return this.db
      .prepare(`
        SELECT map_id, point_id, label_id, area_id, x, y, floor_id FROM marker_cache
        WHERE x BETWEEN ? AND ? AND y BETWEEN ? AND ?
      `)
      .all(bbox.x0, bbox.x1, bbox.y0, bbox.y1) as Array<{
      map_id: number;
      point_id: number;
      label_id: number;
      area_id: number;
      x: number;
      y: number;
      floor_id: number | null;
    }>;
  }

  getFavorites(mapId: number): Set<number> {
    const rows = this.db.prepare('SELECT point_id FROM favorite_states WHERE profile_id=? AND map_id=? AND favorite=1').all(this.profileId,mapId) as {
      point_id: number;
    }[];
    return new Set(rows.map((r) => r.point_id));
  }

  /** 캐시된 마커 총 개수(지도별) — 패널 수집 카운트 표시용. */
  markerCountByMap(mapId: number): number {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM marker_cache WHERE map_id=?').get(mapId) as { n: number };
    return row?.n ?? 0;
  }

  /** 변경된 포인트들의 이전 값을 반환하는 트랜잭션. undo 보관용. 상태+undo+큐의 원자성을 위해 트랜잭션으로 감싼다. */
  applyCollected(mapId: number, updates: Array<{ point_id: number; collected: boolean; source?: string; accountId?: string }>): {
    previous: Array<{ point_id: number; collected: boolean; favorite: boolean; note?: string | null }>;
  } {
    const setCollected = this.db.prepare(`
      INSERT INTO collected_states (profile_id,map_id, point_id, collected, updated_at, source, account_id)
      VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(profile_id,map_id, point_id) DO UPDATE SET collected=excluded.collected,
        updated_at=excluded.updated_at, source=excluded.source, account_id=excluded.account_id
    `);
    const getPrevC = this.db.prepare('SELECT collected FROM collected_states WHERE profile_id=? AND map_id=? AND point_id=?');
    const prevs: Array<{ point_id: number; collected: boolean; favorite: boolean; note?: string | null }> = [];
    this.db.exec('SAVEPOINT apply_collected');
    try {
      for (const u of updates) {
        const prevRow = getPrevC.get(this.profileId,mapId, u.point_id) as { collected: number } | undefined;
        prevs.push({ point_id: u.point_id, collected: (prevRow?.collected ?? 0) === 1, favorite: this.getFavorite(mapId, u.point_id) });
        setCollected.run(this.profileId,mapId, u.point_id, u.collected ? 1 : 0, Date.now(), u.source ?? 'local', u.accountId ?? null);
      }
      this.db.exec('RELEASE apply_collected');
    } catch (e) {
      this.db.exec('ROLLBACK TO apply_collected; RELEASE apply_collected');
      throw e;
    }
    return { previous: prevs };
  }

  private getFavorite(mapId: number, pointId: number): boolean {
    const row = this.db.prepare('SELECT favorite FROM favorite_states WHERE profile_id=? AND map_id=? AND point_id=?').get(this.profileId,mapId, pointId) as
      | { favorite: number }
      | undefined;
    return (row?.favorite ?? 0) === 1;
  }

  private setFavorite(mapId: number, pointId: number, favorite: boolean, note?: string | null): void {
    this.db
      .prepare(`
        INSERT INTO favorite_states (profile_id,map_id, point_id, favorite, updated_at, note)
        VALUES (?,?,?,?,?,?)
        ON CONFLICT(profile_id,map_id, point_id) DO UPDATE SET favorite=excluded.favorite,
          updated_at=excluded.updated_at, note=excluded.note
      `)
      .run(this.profileId,mapId, pointId, favorite ? 1 : 0, Date.now(), note === undefined ? ((this.db.prepare('SELECT note FROM favorite_states WHERE profile_id=? AND map_id=? AND point_id=?').get(this.profileId,mapId,pointId) as {note:string|null}|undefined)?.note ?? null) : note);
  }

  applyFavorites(mapId: number, updates: Array<{ point_id: number; favorite: boolean; note?: string | null }>): {
    previous: Array<{ point_id: number; collected: boolean; favorite: boolean; note?: string | null }>;
  } {
    const prevs: Array<{ point_id: number; collected: boolean; favorite: boolean; note?: string | null }> = [];
    const getPrevC = this.db.prepare('SELECT collected FROM collected_states WHERE profile_id=? AND map_id=? AND point_id=?');
    return this.atomic(() => {
    for (const u of updates) {
      const prevRow = getPrevC.get(this.profileId,mapId, u.point_id) as { collected: number } | undefined;
      prevs.push({
        point_id: u.point_id,
        collected: (prevRow?.collected ?? 0) === 1,
        favorite: this.getFavorite(mapId, u.point_id),
        note: (this.db.prepare('SELECT note FROM favorite_states WHERE profile_id=? AND map_id=? AND point_id=?').get(this.profileId,mapId,u.point_id) as {note?:string|null} | undefined)?.note ?? null,
      });
      this.setFavorite(mapId, u.point_id, u.favorite, u.note);
    }
    return { previous: prevs };
    });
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

  // ---- sync queue ----
  enqueue(accountId: string | null, mapId: number, ops: Array<{ point_id: number; action: 'mark' | 'unmark' }>): number[] {
    const profile = this.profile();
    if (!accountId || profile.kind !== 'sync' || profile.account_id !== accountId) return []; // verified profile/account ownership required
    const ins = this.db
      .prepare(`
        INSERT INTO sync_queue (profile_id,account_id, map_id, point_id, action, state, created_at, updated_at)
        VALUES (?,?,?,?,?, 'pending', ?, ?)
      `);
    // 같은 포인트를 연달아 토글하면 이전 대기/실패 작업은 최신 의도로 대체한다.
    // 이렇게 하지 않으면 mark/unmark가 한 배치에 함께 들어가 재조회 검증이
    // 영원히 실패하고, 그 항목이 다시 pending으로 돌아와 큐 전체를 막는다.
    const supersede = this.db
      .prepare(`
        UPDATE sync_queue SET state='done', last_error='최신 요청으로 대체됨', updated_at=?
        WHERE profile_id=? AND account_id=? AND map_id=? AND point_id=? AND state IN ('pending','error')
      `);
    const ids: number[] = [];
    const now = Date.now();
    // 대량 push는 수천 op×2 문을 낸다. 행마다 커밋하면 main 루프가 오래 멈추므로 묶는다.
    this.atomic(() => {
      for (const op of ops) {
        supersede.run(now, this.profileId, accountId, mapId, op.point_id);
        const r = ins.run(this.profileId,accountId, mapId, op.point_id, op.action, now, now);
        ids.push(Number(r.lastInsertRowid));
      }
    });
    return ids;
  }

  pendingOps(accountId: string, limit = 100): Array<{ id: number; map_id: number; point_id: number; action: 'mark' | 'unmark'; attempts: number }> {
    return this.db
      .prepare(`
        SELECT id, map_id, point_id, action, attempts FROM sync_queue
        WHERE profile_id=? AND account_id=? AND state='pending' ORDER BY id LIMIT ?
      `)
      .all(this.profileId,accountId, limit) as Array<{ id: number; map_id: number; point_id: number; action: 'mark' | 'unmark'; attempts: number }>;
  }

  setOpState(id: number, state: 'pending' | 'inflight' | 'done' | 'error' | 'conflict', error?: string, requestId?: string): void {
    this.db
      .prepare('UPDATE sync_queue SET state=?, last_error=?, request_id=?, updated_at=? WHERE profile_id=? AND id=?')
      .run(state, error ?? null, requestId ?? null, Date.now(), this.profileId,id);
  }

  /**
   * 사이트 페이지에서 직접 바뀐 포인트와 같은 대기/오류 작업을 완료 처리한다.
   * 이미 서버에 반영된 변경이므로 다시 보내지 않고, 반대 의도의 오래된 작업이
   * 뒤늦게 전송되어 페이지·서버 상태를 덮어쓰지 않게 한다.
   */
  supersedePendingOps(accountId: string | null, mapId: number, pointIds: number[], reason = '최신 요청으로 대체됨'): number {
    if (!accountId || this.profile().kind !== 'sync' || this.profile().account_id !== accountId) return 0;
    const upd = this.db.prepare(`
      UPDATE sync_queue SET state='done', last_error=?, updated_at=?
      WHERE profile_id=? AND account_id=? AND map_id=? AND point_id=? AND state IN ('pending','error')
    `);
    let changed = 0;
    this.atomic(() => {
      const now = Date.now();
      for (const pointId of pointIds) {
        const info = upd.run(reason, now, this.profileId, accountId, mapId, pointId);
        changed += Number(info.changes ?? 0);
      }
    });
    return changed;
  }

  setOpAction(id: number, action: 'mark' | 'unmark'): void {
    this.db
      .prepare('UPDATE sync_queue SET action=?, updated_at=? WHERE profile_id=? AND id=?')
      .run(action, Date.now(), this.profileId, id);
  }

  /** 쓰기 요청에 포함된 행을 한 번에 in-flight로 표시하고 시도 횟수를 올린다. */
  markOpsInflight(ids: number[], requestId: string): void {
    if (!ids.length) return;
    const upd = this.db.prepare(`
      UPDATE sync_queue SET state='inflight', attempts=attempts+1, request_id=?, updated_at=?
      WHERE profile_id=? AND id=?
    `);
    this.atomic(() => {
      const now = Date.now();
      for (const id of ids) upd.run(requestId, now, this.profileId, id);
    });
  }

  setErrorOpsBackToPending(accountId: string): void {
    this.db
      .prepare(`UPDATE sync_queue SET state='pending', updated_at=? WHERE profile_id=? AND account_id=? AND state IN ('error','inflight')`)
      .run(Date.now(), this.profileId,accountId);
  }

  /** 연결 유실·재시작으로 in-flight 멈춘 작업을 재충전한다. */
  requeueStaleInflight(olderThanMs: number): void {
    this.db
      .prepare(`UPDATE sync_queue SET state='pending', updated_at=? WHERE profile_id=? AND state='inflight' AND updated_at < ?`)
      .run(Date.now(), this.profileId,Date.now() - olderThanMs);
  }

  /** 사용자가 '지금 동기화'를 누르면 반복 실패한 항목도 시도 횟수를 초기화해 다시 보낸다. */
  retryErrorOps(accountId: string): number {
    const info = this.db
      .prepare(`UPDATE sync_queue SET state='pending', attempts=0, updated_at=? WHERE profile_id=? AND account_id=? AND state='error'`)
      .run(Date.now(), this.profileId, accountId);
    return Number(info.changes ?? 0);
  }

  // ---- remote snapshot ----
  putRemoteSnapshot(mapId: number, accountId: string, pointIds: number[], complete: boolean): void {
    if (this.profile().kind !== 'sync' || this.profile().account_id !== accountId) return;
    const del = this.db.prepare('DELETE FROM remote_snapshot WHERE profile_id=? AND map_id=? AND account_id=?');
    const ins = this.db.prepare('INSERT INTO remote_snapshot (profile_id,map_id, account_id, point_id, marked, fetched_at) VALUES (?,?,?,?,?,?) ON CONFLICT(profile_id,map_id,account_id,point_id) DO UPDATE SET marked=excluded.marked,fetched_at=excluded.fetched_at');
    // 트랜잭션 없이는 행마다 커밋된다. NTFS+백신 환경에서 fsync가 건당 수~수십 ms라
    // 수천 포인트를 쓰는 동안 Electron main 루프가 통째로 멈춰(타이머·IPC·로그 전부
    // 정지) '응답 대기 중'이 60초를 넘겼다. 반드시 한 트랜잭션에 묶는다.
    this.atomic(() => {
      if (complete) del.run(this.profileId,mapId, accountId); // 완전 스냅샷일 때만 기존 목록을 교체한다.
      for (const p of pointIds) ins.run(this.profileId,mapId, accountId, p, 1, Date.now());
    });
  }

  remoteSnapshotPoints(mapId: number, accountId: string): Set<number> {
    const rows = this.db.prepare('SELECT point_id FROM remote_snapshot WHERE profile_id=? AND map_id=? AND account_id=? AND marked=1').all(this.profileId,mapId, accountId) as {
      point_id: number;
    }[];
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
    const previous = updates.length
      ? this.applyCollected(mapId, updates.map((u) => ({ ...u, source: 'remote', accountId }))).previous
      : [];
    return { previous, changed: updates.length };
  }

  // ---- marker cache ----
  upsertMarkers(rows: Array<{ map_id: number; point_id: number; label_id: number; area_id: number; x: number; y: number; floor_id: number | null; group_id: number | null; source?: string }>): void {
    const ins = this.db
      .prepare(`
        INSERT INTO marker_cache (map_id, point_id, label_id, area_id, x, y, floor_id, group_id, source, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(map_id, point_id) DO UPDATE SET label_id=excluded.label_id, area_id=excluded.area_id,
          x=excluded.x, y=excluded.y, floor_id=excluded.floor_id, group_id=excluded.group_id,
          source=excluded.source, updated_at=excluded.updated_at
          WHERE excluded.source != 'bundled' OR marker_cache.source = 'bundled'
      `);
    const now = Date.now();
    // 같은 이유로 한 트랜잭션에 묶는다 — bbox 갱신은 수천 행을 한 번에 쓴다.
    this.atomic(() => {
      for (const r of rows) ins.run(r.map_id, r.point_id, r.label_id, r.area_id, r.x, r.y, r.floor_id, r.group_id, r.source ?? 'bundled', now);
    });
  }

  markersInBBox(mapId: number, floorId: number | null, bbox: { x0: number; y0: number; x1: number; y1: number }): Array<{
    point_id: number;
    label_id: number;
    area_id: number;
    x: number;
    y: number;
    floor_id: number | null;
  }> {
    return this.db
      .prepare(`
        SELECT point_id, label_id, area_id, x, y, floor_id FROM marker_cache
        WHERE map_id=? AND x BETWEEN ? AND ? AND y BETWEEN ? AND ?
      `)
      .all(mapId, bbox.x0, bbox.x1, bbox.y0, bbox.y1) as Array<{
      point_id: number;
      label_id: number;
      area_id: number;
      x: number;
      y: number;
      floor_id: number | null;
    }>;
  }

  markerById(mapId: number, pointId: number): { label_id: number; x: number; y: number } | null {
    const row = this.db
      .prepare('SELECT label_id, x, y FROM marker_cache WHERE map_id=? AND point_id=?')
      .get(mapId, pointId) as { label_id: number; x: number; y: number } | undefined;
    return row ?? null;
  }

  upsertLabelMeta(rows: Array<{ label_id: number; name: string; parent_id: number; icon?: string; map_id?: number }>): void {
    const ins = this.db
      .prepare(`
        INSERT INTO label_meta (label_id, name, parent_id, icon, map_id)
        VALUES (?,?,?,?,?)
        ON CONFLICT(label_id) DO UPDATE SET name=excluded.name, parent_id=excluded.parent_id,
          icon=excluded.icon, map_id=excluded.map_id
      `);
    this.atomic(() => {
      for (const r of rows) ins.run(r.label_id, r.name, r.parent_id, r.icon ?? null, r.map_id ?? null);
    });
  }

  labelNames(): Map<number, { name: string; parent_id: number; icon?: string }> {
    const rows = this.db.prepare('SELECT label_id, name, parent_id, icon FROM label_meta').all() as Array<{
      label_id: number;
      name: string;
      parent_id: number;
      icon: string | null;
    }>;
    return new Map(rows.map((r) => [r.label_id, { name: r.name, parent_id: r.parent_id, icon: r.icon ?? undefined }]));
  }

  /** 앱이 마지막으로 닫힐 때 즉시 반영이므로 재시작 후 복원을 여기서 검증한다. */
  hasPersistedSettings(): boolean {
    const row = this.db.prepare('SELECT COUNT(*) c FROM settings').get() as { c: number };
    return row.c > 0;
  }
}
