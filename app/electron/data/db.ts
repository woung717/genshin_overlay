// SQLite 영속화. node:sqlite 기준. 테이블 구조는 SPEC §5(마커 상태·설정·외부 ID·
// 변경 이력·동기화 큐·기준 스냅샷)에 대응한다.
import { DatabaseSync } from 'node:sqlite';
import { chmodSync, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';

export type Db = DatabaseSync;

/** SQLite 스냅샷을 권한 0600 파일로 원자적으로 생성한다. */
export function backupDatabaseTo(db: Db, targetPath: string): void {
  const tempPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    db.prepare('VACUUM INTO ?').run(tempPath);
    chmodSync(tempPath, 0o600);
    renameSync(tempPath, targetPath);
  } catch (error) {
    rmSync(tempPath, { force: true });
    throw error;
  }
}

export function openDb(userDataDir: string, appRoot: string, overrides?: { dbFile?: string }): Db {
  mkdirSync(userDataDir, { recursive: true });
  // 테스트에서는 파일를 명시적으로 주입할 수 있다.
  const file = overrides?.dbFile ?? path.join(userDataDir, 'genshin-overlay.sqlite3');
  const existed = existsSync(file);
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  try {
    const meta = db.prepare("SELECT name FROM sqlite_master WHERE name='schema_meta'").get();
    const version = meta ? (db.prepare("SELECT value FROM schema_meta WHERE name='schema_version'").get() as { value: string } | undefined)?.value : undefined;
    if (existed && version === '1') backupDatabaseTo(db, file + '.pre-v2-' + Date.now() + '.sqlite3');
    if (existed && version === '2') backupDatabaseTo(db, file + '.pre-v3-' + Date.now() + '.sqlite3');
    migrate(db, appRoot);
    try { trimAppLog(db); } catch { /* 최소 스키마/마이그레이션 테스트 DB에는 app_log가 없을 수 있다 */ }
  } catch (error) { db.close(); throw error; }
  return db;
}

function migrateV1(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_meta (
      name TEXT PRIMARY KEY, value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS label_filters (
      label_id INTEGER PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS collected_states (
      map_id INTEGER NOT NULL, point_id INTEGER NOT NULL, collected INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL, source TEXT NOT NULL DEFAULT 'local',
      account_id TEXT,
      PRIMARY KEY (map_id, point_id)
    );
    CREATE TABLE IF NOT EXISTS favorite_states (
      map_id INTEGER NOT NULL, point_id INTEGER NOT NULL, favorite INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL, note TEXT,
      PRIMARY KEY (map_id, point_id)
    );
    CREATE TABLE IF NOT EXISTS undo_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT, created_at INTEGER NOT NULL,
      payload TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sync_queue (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id TEXT NOT NULL,
      map_id INTEGER NOT NULL, point_id INTEGER NOT NULL,
      action TEXT NOT NULL CHECK(action IN ('mark','unmark')),
      state TEXT NOT NULL CHECK(state IN ('pending','inflight','done','error','conflict')),
      attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT, created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL, request_id TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_queue_pending ON sync_queue (account_id, state);
    CREATE TABLE IF NOT EXISTS marker_cache (
      map_id INTEGER NOT NULL, point_id INTEGER NOT NULL,
      label_id INTEGER NOT NULL, area_id INTEGER NOT NULL,
      x REAL NOT NULL, y REAL NOT NULL,
      floor_id INTEGER, group_id INTEGER,
      source TEXT NOT NULL DEFAULT 'bundled',
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (map_id, point_id)
    );
    CREATE INDEX IF NOT EXISTS idx_marker_map_label ON marker_cache (map_id, label_id);
    CREATE TABLE IF NOT EXISTS label_meta (
      label_id INTEGER PRIMARY KEY, name TEXT NOT NULL,
      parent_id INTEGER NOT NULL, icon TEXT, map_id INTEGER, sort INTEGER DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS remote_snapshot (
      map_id INTEGER NOT NULL, account_id TEXT NOT NULL,
      point_id INTEGER NOT NULL, marked INTEGER NOT NULL,
      fetched_at INTEGER NOT NULL,
      PRIMARY KEY (map_id, account_id, point_id)
    );
    CREATE TABLE IF NOT EXISTS progress_import (
      id INTEGER PRIMARY KEY AUTOINCREMENT, imported_at INTEGER NOT NULL,
      filename TEXT NOT NULL, marker_count INTEGER NOT NULL, schema_kind TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS app_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT, t INTEGER NOT NULL,
      level TEXT NOT NULL, scope TEXT NOT NULL, message TEXT NOT NULL, detail TEXT
    );
  `);
  const v = db.prepare(`SELECT value FROM schema_meta WHERE name='schema_version'`).get() as
    | { value: string }
    | undefined;
  if (!v) {
    db.prepare(`INSERT INTO schema_meta (name, value) VALUES ('schema_version','1')`).run();
  }
}

// 릴리즈 기본값은 오류만 저장하고, 사용자가 '로그 남기기'를 켜면 info/warn도 저장한다.
// 개발 실행에서는 app-entry 초기화 시 기본 true로 설정된다.
let diagnosticLogsEnabled = true;
export const APP_LOG_MAX_ROWS = 20_000;
const APP_LOG_TRIM_EVERY = 500;
let logInsertsSinceTrim = 0;

export function setDiagnosticLoggingEnabled(enabled: boolean): void {
  diagnosticLogsEnabled = enabled;
}

export function diagnosticLoggingEnabled(): boolean {
  return diagnosticLogsEnabled;
}

/** app_log가 상한을 넘으면 오래된 행부터 정리한다(진단용 최근 로그는 유지). */
export function trimAppLog(db: Db, maxRows = APP_LOG_MAX_ROWS): void {
  const cutoff = db.prepare('SELECT id FROM app_log ORDER BY id DESC LIMIT 1 OFFSET ?').get(Math.max(0, Math.trunc(maxRows))) as { id: number } | undefined;
  if (cutoff) db.prepare('DELETE FROM app_log WHERE id <= ?').run(cutoff.id);
}

export function log(db: Db, level: 'info' | 'warn' | 'error', scope: string, message: string, detail?: unknown): void {
  if (level !== 'error' && !diagnosticLogsEnabled) return;
  try {
    db.prepare(`INSERT INTO app_log (t, level, scope, message, detail)
                VALUES (?, ?, ?, ?, ?)`)
      .run(Date.now(), level, scope, message, detail === undefined ? null : JSON.stringify(detail).slice(0, 4000));
    logInsertsSinceTrim += 1;
    if (logInsertsSinceTrim >= APP_LOG_TRIM_EVERY) {
      logInsertsSinceTrim = 0;
      try { trimAppLog(db); } catch { /* 정리 실패는 로그 기록 자체를 막지 않는다 */ }
    }
  } catch (error) {
    // log()는 실패 보고 경로에서 호출되므로 DB 오류가 원래 예외를 덮지 않게 best-effort로만 남긴다.
    try {
      const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
      process.stderr.write(`log 실패 [${level}/${scope}] ${message}: ${detail}\n`);
    } catch { /* ignore stderr failure */ }
  }
}


export function migrate(db: Db, _appRoot?: string): void {
  const meta = db.prepare("SELECT name FROM sqlite_master WHERE name='schema_meta'").get();
  const version = meta ? Number((db.prepare("SELECT value FROM schema_meta WHERE name='schema_version'").get() as { value: string } | undefined)?.value ?? 1) : 0;
  if (!Number.isInteger(version) || version > 3 || version < 0) throw new Error('지원하지 않는 DB 버전: ' + version);
  if (version === 3) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    if (version < 2) migrateV2(db);
    // v0/v1도 v2를 거쳐 v3까지 이어서 마이그레이션한다.
    migrateV3(db);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

function migrateV2(db: Db): void {
  migrateV1(db);
  db.exec(`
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
    INSERT INTO profile_settings SELECT 'default-local',key,value,updated_at FROM settings WHERE key IN ('panel','panel.collapsed');
    DELETE FROM settings WHERE key IN ('panel','panel.collapsed');
    INSERT OR REPLACE INTO settings VALUES ('profile.active','"default-local"',0);
  `);
  const keys: Record<string, string> = {
    label_filters: 'label_id', collected_states: 'map_id,point_id', favorite_states: 'map_id,point_id',
    undo_log: 'id', sync_queue: 'id', remote_snapshot: 'map_id,account_id,point_id',
  };
  for (const [table, pk] of Object.entries(keys)) migrateProfileScopedTable(db, table, pk);
  db.exec("CREATE INDEX idx_queue_pending ON sync_queue(profile_id,account_id,state); UPDATE schema_meta SET value='2' WHERE name='schema_version';");
}

function migrateProfileScopedTable(db: Db, table: string, pk: string): void {
  const ddl = (db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(table) as { sql: string }).sql;
  // Keep original columns/constraints; replace the primary key and add explicit ownership.
  let scoped = ddl.replace(/CREATE TABLE (?:IF NOT EXISTS )?["`]?\w+["`]?/i, 'CREATE TABLE ' + table);
  scoped = scoped.replace(/PRIMARY KEY\s*\([^)]*\)/i, 'PRIMARY KEY (profile_id,' + pk + ')');
  if (table === 'label_filters') scoped = scoped.replace('label_id INTEGER PRIMARY KEY', 'label_id INTEGER NOT NULL').replace(/\)\s*$/, ', PRIMARY KEY(profile_id,label_id))');
  if (table === 'undo_log') scoped = scoped.replace(/id INTEGER PRIMARY KEY AUTOINCREMENT/i, 'id INTEGER PRIMARY KEY AUTOINCREMENT');
  scoped = scoped.replace('(', '(profile_id TEXT NOT NULL REFERENCES profiles(id), ');
  db.exec('ALTER TABLE ' + table + ' RENAME TO legacy_' + table);
  // Index names survive rename; drop them with the legacy table after copying.
  db.exec(scoped);
  const owner = table === 'sync_queue' || table === 'remote_snapshot' ? 'legacy-quarantine' : 'default-local';
  db.exec("INSERT INTO " + table + " SELECT '" + owner + "', * FROM legacy_" + table);
  db.exec('DROP TABLE legacy_' + table);
}

function migrateV3(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS map_calibration (
      map_id INTEGER,
      floor_key INTEGER,
      point_id INTEGER,
      area_id INTEGER,
      kind TEXT,
      hoyolab_x REAL,
      hoyolab_y REAL,
      game_x REAL,
      game_y REAL,
      confidence REAL,
      updated_at INTEGER,
      PRIMARY KEY(map_id,floor_key,point_id)
    );
    CREATE INDEX IF NOT EXISTS idx_map_calibration_cell
      ON map_calibration (map_id,floor_key,hoyolab_x,hoyolab_y);
    CREATE TABLE IF NOT EXISTS map_calibration_meta (
      name TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);
  db.exec("UPDATE schema_meta SET value='3' WHERE name='schema_version'");
}
