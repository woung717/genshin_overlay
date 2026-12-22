// SQLite 재시작 영속성 + 필터/collected 분리 검증.
import { describe, expect, it, beforeEach } from 'vitest';
import { openDb } from '../../electron/data/db';
import { Persist } from '../../electron/data/persist/persist';
import { isPanelSettingsPartial } from '../../electron/data/persist/persist-base';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = mkdtempSync(path.join(os.tmpdir(), 'genshin-overlay-db-'));
const CALIBRATION_POINT_ID = 100673;
const EMPTY_CALIBRATION_OVERRIDES: Record<string, unknown> = {};

beforeEach(() => {
  for (const f of ['genshin-overlay.sqlite3']) {
    rmSafe(path.join(TMP, f));
  }
});
function rmSafe(p: string): void {
  try { rmSync(p, { force: true }); } catch { /* 파일이 이미 없음 */ }
}

describe('SQLite persistence', () => {
  it('재시작 후 필터·설정·collected가 유지된다', () => {
    const db1 = openDb(TMP, 'test-app-root');
    const p1 = new Persist(db1);
    p1.setLabelFilter(13, false);
    p1.setSetting('panel', { opacity: 0.85, markerSize: 1.3, hideCollected: true });
    p1.upsertMarkers([{ map_id: 2, point_id: 107135, label_id: 46, area_id: 16, x: 10300, y: 4680, floor_id: null, group_id: null, source: 'bundled' }]);
    p1.applyCollected(2, [{ point_id: 107135, collected: true, source: 'local' }]);
    p1.setAllLabelFilters(false);
    expect(Array.from(p1.getLabelFilters().entries()).filter(([, v]) => v)).toHaveLength(0);
    db1.close();

    // 재오픈 → 동일 파일에서 읽기를 재개한다
    const db2 = openDb(TMP, 'test-app-root');
    const p2 = new Persist(db2);
    expect(p2.getLabelFilters().get(13)).toBe(false);
    expect(p2.getCollected(2).has(107135)).toBe(true);
    expect(p2.getSettingValidated('panel', {}, isPanelSettingsPartial).opacity).toBe(0.85);
  });

  it('일괄 해제 후 개별 수집 상태 변경이 정상 반영된다', () => {
    const db = openDb(TMP + '_batch.sqlite3', 'test-app-root');
    const p = new Persist(db);
    const pts = [1, 2, 3, 4];
    p.upsertMarkers(pts.map((id) => ({ map_id: 2, point_id: id, label_id: 13, area_id: 1, x: 100, y: 100, floor_id: null, group_id: null, source: 'bundled' })));
    p.applyCollected(2, pts.map((point_id) => ({ point_id, collected: true })));
    expect(p.getCollected(2).size).toBe(4);
    p.applyCollected(2, pts.map((point_id) => ({ point_id, collected: false })));
    expect(p.getCollected(2).size).toBe(0);
    p.applyCollected(2, [{ point_id: 2, collected: true }]);
    expect([...p.getCollected(2)]).toEqual([2]);
  });

  it('새 프로필에는 제외한 마커 유형그룹만 기본 숨김으로 저장하고 사용자 변경은 보존한다', () => {
    const db = openDb(TMP + '_initial_filters.sqlite3', 'test-app-root');
    const p = new Persist(db);
    p.upsertLabelMeta([
      { label_id: 1, name: '워프 지점', parent_id: 0, map_id: 2 },
      { label_id: 2, name: '일곱신상', parent_id: 1, map_id: 2 },
      { label_id: 11, name: '광물', parent_id: 0, map_id: 2 },
      { label_id: 12, name: '철 광석', parent_id: 11, map_id: 2 },
      { label_id: 50, name: '적', parent_id: 0, map_id: 2 },
      { label_id: 51, name: '슬라임', parent_id: 50, map_id: 2 },
    ]);
    expect(p.ensureInitialLabelFilters()).toBe(true);
    expect(p.getLabelFilters().get(2)).toBeUndefined(); // 기본 표시(미저장=켜짐)
    expect(p.getLabelFilters().get(11)).toBe(false);
    expect(p.getLabelFilters().get(12)).toBe(false);
    expect(p.getLabelFilters().get(50)).toBe(false);
    expect(p.getLabelFilters().get(51)).toBe(false);
    // 두 번째 호출은 기존 값을 덮어쓰지 않는다.
    p.setLabelFilter(12, true);
    expect(p.ensureInitialLabelFilters()).toBe(false);
    expect(p.getLabelFilters().get(12)).toBe(true);
    // 새 프로필도 같은 기본값을 받는다.
    const b = p.createProfile('새 프로필');
    expect(b.ensureInitialLabelFilters()).toBe(true);
    expect(b.getLabelFilters().get(12)).toBe(false);
    expect(b.getLabelFilters().get(2)).toBeUndefined();
    db.close();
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

  it('사이트에서 직접 바꾼 포인트의 대기 작업은 다른 포인트를 건드리지 않고 완료 처리된다', () => {
    const db = openDb(TMP + '_site-supersede.sqlite3', 'test-app-root');
    const p = new Persist(db);
    db.prepare("UPDATE profiles SET kind='sync',account_id='acct-site' WHERE id=?").run(p.profileId);
    p.enqueue('acct-site', 2, [
      { point_id: 7, action: 'mark' },
      { point_id: 8, action: 'mark' },
    ]);
    const pending = p.pendingOps('acct-site');
    p.setOpState(pending[1].id, 'error', '일시 오류');
    expect(p.supersedePendingOps('acct-site', 2, [7], 'HoYoLAB 지도에서 직접 변경됨')).toBe(1);
    const remaining = p.pendingOps('acct-site');
    expect(remaining).toHaveLength(0);
    const rows = db
      .prepare('SELECT point_id,state,last_error FROM sync_queue ORDER BY id')
      .all() as Array<{ point_id: number; state: string; last_error: string | null }>;
    expect(rows[0]).toMatchObject({ point_id: 7, state: 'done', last_error: 'HoYoLAB 지도에서 직접 변경됨' });
    expect(rows[1]).toMatchObject({ point_id: 8, state: 'error', last_error: '일시 오류' });
    // 다른 계정/잘못된 맵은 건드리지 않는다.
    expect(p.supersedePendingOps('other', 2, [8])).toBe(0);
    expect(p.supersedePendingOps('acct-site', 7, [8])).toBe(0);
    db.close();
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
    expect(Array.from(p.remoteSnapshotPoints(2, 'acct')).sort((a, b) => a - b)).toEqual([3, 4]);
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

describe('지도 캘리브레이션 영속화 (schema v3)', () => {
  function openFresh(name: string): { db: ReturnType<typeof openDb>; p: Persist; file: string } {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'genshin-overlay-cal-'));
    const file = path.join(dir, name);
    const db = openDb(dir, 'test-app-root', { dbFile: file });
    return { db, p: new Persist(db), file };
  }

  function calibrationRow(overrides: Record<string, unknown> = EMPTY_CALIBRATION_OVERRIDES) {
    const base = {
      map_id: 2,
      floor_key: -1,
      point_id: CALIBRATION_POINT_ID,
      area_id: 16,
      kind: 'waypoint',
      hoyolab_x: 8299.5,
      hoyolab_y: 4535.3,
      game_x: 8304,
      game_y: 4535.3,
      confidence: 0.92,
    };
    return { ...base, ...overrides };
  }

  it('upsert/조회/요약/삭제가 동작한다', () => {
    const { db, p } = openFresh('genshin-overlay.sqlite3');
    try {
      p.upsertCalibrationPairs([
        calibrationRow(),
        calibrationRow({ point_id: 100674, game_x: 8385.5 }),
      ]);
      expect(p.calibrationPairs(2, null)).toHaveLength(2);

      p.upsertCalibrationPairs([calibrationRow({ game_x: 8306, confidence: 0.95 })]);
      const rows = p.calibrationPairs(2, null);
      expect(rows).toHaveLength(2);
      const updated = rows.find((r) => r.point_id === CALIBRATION_POINT_ID);
      if (!updated) throw new Error('updated calibration row missing');
      expect(updated.game_x).toBe(8306);
      expect(updated.confidence).toBe(0.95);

      const summary = p.calibrationSummary();
      expect(summary.pairs).toBe(2);
      expect(summary.maps).toHaveLength(1);
      expect(summary.maps[0]).toMatchObject({ mapId: 2, floorId: null, pairs: 2 });
      expect(summary.maps[0].updatedAt).toBeGreaterThan(0);

      expect(p.clearCalibration(2)).toBe(2);
      expect(p.allCalibrationPairs()).toHaveLength(0);
    } finally {
      db.close();
    }
  });

  it('floor null은 -1 키로 왕복하고 지하층과 분리한다', () => {
    const { db, p } = openFresh('genshin-overlay.sqlite3');
    try {
      p.upsertCalibrationPairs([
        calibrationRow(),
        // 타입은 number지만 런타임 null도 -1로 정규화한다.
        calibrationRow({ point_id: 100675, floor_key: null as unknown as number }),
        calibrationRow({ point_id: 200001, floor_key: 334, kind: 'statue' }),
        calibrationRow({ map_id: 7, point_id: 300001, floor_key: -1 }),
      ]);
      const surface = p.calibrationPairs(2, null);
      expect(surface.map((r) => r.point_id).sort((a, b) => a - b)).toEqual([100673, 100675]);
      expect(surface.every((r) => r.floor_key === -1)).toBe(true);
      expect(p.calibrationPairs(2, 334).map((r) => r.point_id)).toEqual([200001]);
      expect(p.calibrationPairs(2, 335)).toHaveLength(0);

      const summary = p.calibrationSummary();
      expect(summary.pairs).toBe(4);
      expect(summary.maps).toEqual([
        expect.objectContaining({ mapId: 2, floorId: null, pairs: 2 }),
        expect.objectContaining({ mapId: 2, floorId: 334, pairs: 1 }),
        expect.objectContaining({ mapId: 7, floorId: null, pairs: 1 }),
      ]);
    } finally {
      db.close();
    }
  });

  it('map_calibration_meta 스탬프를 저장/갱신/조회한다', () => {
    const { db, p } = openFresh('genshin-overlay.sqlite3');
    try {
      expect(p.getCalibrationMeta('atlas_stamp')).toBeNull();
      p.setCalibrationMeta('atlas_stamp', 'atlas-v1');
      p.setCalibrationMeta('calibration_version', '1');
      expect(p.getCalibrationMeta('atlas_stamp')).toBe('atlas-v1');
      p.setCalibrationMeta('atlas_stamp', 'atlas-v2');
      expect(p.getCalibrationMeta('atlas_stamp')).toBe('atlas-v2');
      expect(p.getCalibrationMeta('missing')).toBeNull();
    } finally {
      db.close();
    }
  });

  it('비정상 행은 건너뛰고 confidence는 0..1로 clamp한다', () => {
    const { db, p } = openFresh('genshin-overlay.sqlite3');
    try {
      p.upsertCalibrationPairs([
        calibrationRow({ point_id: 1, confidence: 1.4 }),
        calibrationRow({ point_id: 2, hoyolab_x: Number.NaN }),
        calibrationRow({ point_id: 3, kind: '   ' }),
        calibrationRow({ point_id: 4, map_id: Number.NaN }),
        calibrationRow({ point_id: 5, area_id: null, confidence: -0.2 }),
      ]);
      const rows = p.allCalibrationPairs();
      expect(rows.map((r) => r.point_id).sort((a, b) => a - b)).toEqual([1, 5]);
      expect(rows.find((r) => r.point_id === 1)!.confidence).toBe(1);
      expect(rows.find((r) => r.point_id === 5)!.confidence).toBe(0);
      expect(rows.find((r) => r.point_id === 5)!.area_id).toBeNull();
    } finally {
      db.close();
    }
  });

  it('전체 초기화는 페어와 메타를 함께 지우고, 맵별 초기화는 전역 메타를 보존한다', () => {
    const { db, p } = openFresh('genshin-overlay.sqlite3');
    try {
      p.upsertCalibrationPairs([
        calibrationRow(),
        calibrationRow({ map_id: 7, point_id: 300001 }),
      ]);
      p.setCalibrationMeta('atlas_stamp', 'atlas-v1');

      expect(p.clearCalibration(2)).toBe(1);
      expect(p.allCalibrationPairs().map((r) => r.map_id)).toEqual([7]);
      expect(p.getCalibrationMeta('atlas_stamp')).toBe('atlas-v1');

      expect(p.clearCalibration()).toBe(1);
      expect(p.allCalibrationPairs()).toHaveLength(0);
      expect(p.getCalibrationMeta('atlas_stamp')).toBeNull();
    } finally {
      db.close();
    }
  });

  it('v2 DB를 v3로 마이그레이션하고 collected/settings 행을 보존한다', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'genshin-overlay-v2-'));
    const file = path.join(dir, 'genshin-overlay.sqlite3');
    const old = new DatabaseSync(file);
    old.exec(`
      CREATE TABLE schema_meta (name TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO schema_meta VALUES ('schema_version','2');
      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
      INSERT INTO settings VALUES ('profile.active','"default-local"',0);
      INSERT INTO settings VALUES ('theme','"dark"',111);
      CREATE TABLE profiles (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('local','sync')),
        account_id TEXT UNIQUE, created_at INTEGER NOT NULL,
        CHECK((kind='local' AND account_id IS NULL) OR (kind='sync' AND account_id IS NOT NULL))
      );
      INSERT INTO profiles VALUES ('default-local','기본 로컬','local',NULL,0);
      INSERT INTO profiles VALUES ('legacy-quarantine','이전 동기화 기록 (격리)','local',NULL,0);
      CREATE TABLE profile_settings (
        profile_id TEXT NOT NULL REFERENCES profiles(id), key TEXT NOT NULL, value TEXT NOT NULL,
        updated_at INTEGER NOT NULL, PRIMARY KEY(profile_id,key)
      );
      CREATE TABLE collected_states (
        profile_id TEXT NOT NULL, map_id INTEGER NOT NULL, point_id INTEGER NOT NULL,
        collected INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL,
        source TEXT NOT NULL DEFAULT 'local', account_id TEXT,
        PRIMARY KEY(profile_id,map_id,point_id)
      );
      INSERT INTO collected_states VALUES ('default-local',2,107135,1,123,'local',NULL);
    `);
    old.close();

    const db = openDb(dir, 'test-app-root');
    try {
      const version = (db.prepare("SELECT value FROM schema_meta WHERE name='schema_version'").get() as { value: string }).value;
      expect(version).toBe('3');
      const p = new Persist(db);
      expect(p.getCollected(2).has(107135)).toBe(true);
      expect(p.getSettingValidated('theme', null, (value): value is string | null => value === null || typeof value === 'string')).toBe('dark');

      const objects = db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','index')").all() as Array<{ name: string }>;
      const names = new Set(objects.map((o) => o.name));
      expect(names.has('map_calibration')).toBe(true);
      expect(names.has('map_calibration_meta')).toBe(true);
      expect(names.has('idx_map_calibration_cell')).toBe(true);

      p.upsertCalibrationPairs([calibrationRow()]);
      expect(p.calibrationPairs(2, null)).toHaveLength(1);

      // v2 → v3 백업이 마이그레이션 전에 남는다.
      const backups = readdirSync(dir).filter((f) => f.includes('.pre-v3-'));
      expect(backups).toHaveLength(1);
      expect(existsSync(path.join(dir, backups[0]))).toBe(true);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('v1 DB도 v2를 거쳐 v3까지 이어서 마이그레이션한다', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'genshin-overlay-v1-'));
    const file = path.join(dir, 'genshin-overlay.sqlite3');
    const old = new DatabaseSync(file);
    old.exec(`
      CREATE TABLE schema_meta (name TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO schema_meta VALUES ('schema_version','1');
      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
      INSERT INTO settings VALUES ('panel','{"opacity":0.8}',10);
      CREATE TABLE collected_states (
        map_id INTEGER NOT NULL, point_id INTEGER NOT NULL, collected INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL, source TEXT NOT NULL DEFAULT 'local', account_id TEXT,
        PRIMARY KEY (map_id, point_id)
      );
      INSERT INTO collected_states VALUES (2,107135,1,123,'local',NULL);
    `);
    old.close();

    const db = openDb(dir, 'test-app-root');
    try {
      const version = (db.prepare("SELECT value FROM schema_meta WHERE name='schema_version'").get() as { value: string }).value;
      expect(version).toBe('3');
      const p = new Persist(db);
      expect(p.getCollected(2).has(107135)).toBe(true);
      expect(p.getSettingValidated('panel', {}, isPanelSettingsPartial).opacity).toBe(0.8);
      const names = new Set(
        (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map((o) => o.name),
      );
      expect(names.has('map_calibration')).toBe(true);
      expect(names.has('map_calibration_meta')).toBe(true);
      expect(readdirSync(dir).some((f) => f.includes('.pre-v2-'))).toBe(true);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
