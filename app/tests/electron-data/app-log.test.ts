// app_log 저장 정책: 오류 외 로그 토글, 릴리즈 기본 게이팅, 상한 정리.
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { APP_LOG_MAX_ROWS, log, openDb, setDiagnosticLoggingEnabled, trimAppLog } from '../../electron/data/db';

function tempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'genshin-log-policy-'));
  const db = openDb(dir, process.cwd());
  return { dir, db };
}

function rows(db: ReturnType<typeof tempDb>['db']) {
  return db.prepare('SELECT level, scope, message FROM app_log ORDER BY id').all() as Array<{ level: string; scope: string; message: string }>;
}

afterEach(() => {
  setDiagnosticLoggingEnabled(true);
});

describe('app_log policy', () => {
  it('stores only error logs while diagnostic logging is disabled', () => {
    const { dir, db } = tempDb();
    try {
      setDiagnosticLoggingEnabled(false);
      log(db, 'info', 'test', 'info dropped');
      log(db, 'warn', 'test', 'warn dropped');
      log(db, 'error', 'test', 'error kept');
      expect(rows(db)).toEqual([{ level: 'error', scope: 'test', message: 'error kept' }]);

      setDiagnosticLoggingEnabled(true);
      log(db, 'info', 'test', 'info kept');
      log(db, 'warn', 'test', 'warn kept');
      expect(rows(db).map((r) => r.message)).toEqual(['error kept', 'info kept', 'warn kept']);
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('trims oldest rows beyond the configured cap', () => {
    const { dir, db } = tempDb();
    try {
      for (let i = 0; i < 25; i += 1) log(db, 'error', 'test', `row-${i}`);
      trimAppLog(db, 10);
      const kept = rows(db);
      expect(kept).toHaveLength(10);
      expect(kept[0].message).toBe('row-15');
      expect(kept[kept.length - 1].message).toBe('row-24');
      expect(APP_LOG_MAX_ROWS).toBeGreaterThan(1000);
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
