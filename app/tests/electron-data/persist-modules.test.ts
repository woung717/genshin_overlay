// Direct coverage for the split persistence layers.
import { describe, expect, it } from 'vitest';
import { mkdtempSync, statSync } from 'node:fs';
import { vi } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import { backupDatabaseTo, openDb } from '../../electron/data/db';
import { isPanelSettingsPartial, PersistBase } from '../../electron/data/persist/persist-base';
import { PersistCalibration } from '../../electron/data/persist/persist-calibration';
import { PersistSync } from '../../electron/data/persist/persist-sync';
import { PersistMarkers } from '../../electron/data/persist/persist-markers';
import { Persist } from '../../electron/data/persist/persist';

const freshDb = () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'genshin-overlay-persist-modules-'));
  return openDb(dir, 'test-app-root');
};

describe('persistence module layers', () => {
  it('wraps invalid active-profile JSON with the original cause and logs setting parse fallback once', () => {
    const db = freshDb();
    db.prepare("UPDATE settings SET value='not-json' WHERE key='profile.active'").run();
    let caught: unknown;
    try { new PersistBase(db); } catch (error) { caught = error; }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).cause).toBeInstanceOf(Error);
    db.prepare("UPDATE settings SET value='not-json' WHERE key='profile.active'").run();
    const base = new PersistBase(db, 'default-local');
    db.prepare("INSERT OR REPLACE INTO profile_settings(profile_id,key,value,updated_at) VALUES('default-local','panel','{bad',0)").run();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(base.getSettingValidated('panel', { opacity: 0.2 }, isPanelSettingsPartial)).toEqual({ opacity: 0.2 });
    expect(base.getSettingValidated('panel', { opacity: 0.2 }, isPanelSettingsPartial)).toEqual({ opacity: 0.2 });
    expect(warn).not.toHaveBeenCalled();
    const rows = db.prepare("SELECT scope, level, message FROM app_log WHERE scope='persist'").all() as Array<{ scope: string; level: string; message: string }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ scope: 'persist', level: 'warn' });
    expect(rows[0].message).toContain('panel');
    warn.mockRestore();
    db.close();
  });

  it('records a setting shape mismatch once in app_log', () => {
    const db = freshDb();
    const base = new PersistBase(db, 'default-local');
    db.prepare("INSERT OR REPLACE INTO settings(key,value,updated_at) VALUES('minimap',?,0)").run(JSON.stringify({ enabled: 'bad' }));
    const fallback = { enabled: true };
    const guard = (value: unknown): value is { enabled: boolean } => typeof value === 'object' && value !== null && typeof (value as { enabled?: unknown }).enabled === 'boolean';
    expect(base.getSettingValidated('minimap', fallback, guard)).toEqual(fallback);
    expect(base.getSettingValidated('minimap', fallback, guard)).toEqual(fallback);
    const rows = db.prepare("SELECT scope, level, message FROM app_log WHERE scope='persist'").all() as Array<{ scope: string; level: string; message: string }>;
    expect(rows).toHaveLength(1);
    expect(rows[0].message).toContain('형식 불일치');
    expect(rows[0].message).toContain('minimap');
    db.close();
  });

  it('writes database backups with owner-only permissions', () => {
    const db = freshDb();
    const target = `${mkdtempSync(path.join(os.tmpdir(), 'genshin-backup-'))}/backup.sqlite3`;
    backupDatabaseTo(db, target);
    if (process.platform !== 'win32') expect(statSync(target).mode & 0o777).toBe(0o600);
    db.close();
  });
  it('PersistBase manages profile names and scoped settings', () => {
    const db = freshDb();
    const base = new PersistBase(db);
    base.renameProfile('이름 변경');
    base.setSetting('panel', { opacity: 0.7, markerSize: 1, hideCollected: true });
    expect(base.profile().name).toBe('이름 변경');
    expect(base.getSettingValidated('panel', { opacity: 0 }, isPanelSettingsPartial).opacity).toBe(0.7);
    db.close();
  });

  it('PersistCalibration stores and clears global calibration pairs', () => {
    const db = freshDb();
    const cal = new PersistCalibration(db);
    cal.upsertCalibrationPairs([{
      map_id: 2, floor_key: -1, point_id: 10, area_id: 1, kind: 'waypoint',
      hoyolab_x: 10, hoyolab_y: 20, game_x: 11, game_y: 22, confidence: 0.9,
    }]);
    expect(cal.calibrationPairs(2, null)).toHaveLength(1);
    expect(cal.calibrationSummary().pairs).toBe(1);
    cal.setCalibrationMeta('stamp', 'v1');
    expect(cal.getCalibrationMeta('stamp')).toBe('v1');
    expect(cal.clearCalibration(2)).toBe(1);
    expect(cal.allCalibrationPairs()).toHaveLength(0);
    db.close();
  });

  it('PersistSync queues, supersedes and stores remote snapshots', () => {
    const db = freshDb();
    const sync = new PersistSync(db);
    db.prepare("UPDATE profiles SET kind='sync',account_id='acct-1' WHERE id=?").run(sync.profileId);
    const ids = sync.enqueue('acct-1', 7, [{ point_id: 5, action: 'mark' }]);
    expect(ids).toHaveLength(1);
    expect(sync.pendingOps('acct-1')).toHaveLength(1);
    expect(sync.supersedePendingOps('acct-1', 7, [5])).toBe(1);
    sync.putRemoteSnapshot(7, 'acct-1', [5, 6], true);
    expect([...sync.remoteSnapshotPoints(7, 'acct-1')].sort((a, b) => a - b)).toEqual([5, 6]);
    db.close();
  });

  it('PersistMarkers stores marker rows and label metadata', () => {
    const db = freshDb();
    const markers = new PersistMarkers(db);
    markers.upsertMarkers([{
      map_id: 2, point_id: 99, label_id: 3, area_id: 1, x: 100, y: 200,
      floor_id: null, group_id: null, source: 'bundled',
    }]);
    markers.upsertLabelMeta([{ label_id: 3, name: '워프', parent_id: 1 }]);
    expect(markers.markersInBBox(2, { x0: 0, y0: 0, x1: 200, y1: 300 })).toHaveLength(1);
    expect(markers.markerById(2, 99)?.label_id).toBe(3);
    expect(markers.labelNames().get(3)?.name).toBe('워프');
    db.close();
  });

  it('throws explicitly for a missing profile row and rejects malformed undo payloads', () => {
    const db = freshDb();
    expect(() => new PersistBase(db, 'missing-profile')).toThrow(/프로필 없음/);
    const persist = new Persist(db);
    expect(persist.profile()).toMatchObject({ id: persist.profileId, kind: 'local' });
    const insert = db.prepare('INSERT INTO undo_log(profile_id,created_at,payload) VALUES (?,?,?)');
    const now = Date.now();
    insert.run(persist.profileId, now, 'not-json');
    expect(persist.popUndo()).toBeNull();
    insert.run(persist.profileId, now + 1, JSON.stringify({ kind: 'invalid', map_id: 2, entries: [] }));
    expect(persist.popUndo()).toBeNull();
    insert.run(persist.profileId, now + 2, JSON.stringify({ kind: 'collected', map_id: 2, entries: [{ point_id: 1, collected: true }] }));
    expect(persist.popUndo()).toBeNull();
    insert.run(persist.profileId, now + 3, JSON.stringify({ kind: 'collected', map_id: 2, entries: [{ point_id: 1, collected: true, favorite: false }] }));
    expect(persist.popUndo()).toEqual({
      kind: 'collected', map_id: 2, entries: [{ point_id: 1, collected: true, favorite: false }],
    });
    db.close();
  });
});
