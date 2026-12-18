// 설정 / 필터 / 수집 / 즐겨찾기 / 실행 취소 / 동기화 큐를 SQLite에 영속화하는 상태 레이어.
// 표시 필터는 수집·핀 상태를 절대 변경하지 않는다(SPEC §3).
import { log } from '../db';
import { randomUUID } from 'node:crypto';
import { PersistMarkers } from './persist-markers';
import type { Db } from '../db';
export type { Profile, PanelSettings, PartialPanelSettings } from './persist-base';
export type { CalibrationRow } from './persist-calibration';

export interface UndoEntry {
  point_id: number;
  collected: boolean;
  favorite: boolean;
  note?: string | null;
}

export interface UndoPayload {
  kind: 'collected' | 'favorites';
  map_id: number;
  entries: UndoEntry[];
}

function parseUndoJson(db: Db, raw: string): unknown | null {
  try {
    return JSON.parse(raw);
  } catch (error) {
    log(db, 'error', 'undo', 'undo payload parse 실패', error);
    return null;
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isUndoKind(value: unknown): value is UndoPayload['kind'] {
  return value === 'collected' || value === 'favorites';
}

function isUndoMapId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isUndoEntry(entry: unknown): entry is UndoEntry {
  if (!isPlainRecord(entry)) return false;
  const validPointId = typeof entry.point_id === 'number' && Number.isSafeInteger(entry.point_id) && entry.point_id >= 0;
  const validBooleans = typeof entry.collected === 'boolean' && typeof entry.favorite === 'boolean';
  const validNote = entry.note === undefined || entry.note === null || typeof entry.note === 'string';
  return validPointId && validBooleans && validNote;
}

function isUndoEntries(value: unknown): value is UndoEntry[] {
  return Array.isArray(value) && value.every(isUndoEntry);
}

function parseUndoPayload(db: Db, raw: string): UndoPayload | null {
  const parsed = parseUndoJson(db, raw);
  if (parsed === null) return null;
  if (!isPlainRecord(parsed)) {
    log(db, 'error', 'undo', 'undo payload 형식 오류', parsed);
    return null;
  }
  if (!isUndoKind(parsed.kind)) {
    log(db, 'error', 'undo', 'undo payload kind 오류', parsed.kind);
    return null;
  }
  if (!isUndoMapId(parsed.map_id)) {
    log(db, 'error', 'undo', 'undo payload map_id 오류', parsed.map_id);
    return null;
  }
  if (!isUndoEntries(parsed.entries)) {
    log(db, 'error', 'undo', 'undo payload entries 오류', parsed.entries);
    return null;
  }
  return { kind: parsed.kind, map_id: parsed.map_id, entries: parsed.entries };
}

/** 영속 상태 레이어. atlas 좌표는 지원 지도(map 2/7/9/34/36/37/40)가 하나의 좌표계를 공유한다. */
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
  pushUndo(payload: UndoPayload): number {
    const r = this.db.prepare('INSERT INTO undo_log (profile_id,created_at, payload) VALUES (?,?,?)').run(this.profileId,Date.now(), JSON.stringify(payload));
    // 최대 200개 보관
    this.db.prepare('DELETE FROM undo_log WHERE profile_id=? AND id NOT IN (SELECT id FROM undo_log WHERE profile_id=? ORDER BY id DESC LIMIT 200)').run(this.profileId,this.profileId);
    return Number(r.lastInsertRowid);
  }

  popUndo(): UndoPayload | null {
    const row = this.db
      .prepare(`
        SELECT id, payload FROM undo_log WHERE profile_id=? ORDER BY id DESC LIMIT 1
      `)
      .get(this.profileId) as { id: number; payload: string } | undefined;
    if (!row) return null;
    this.db.prepare('DELETE FROM undo_log WHERE profile_id=? AND id=?').run(this.profileId,row.id);
    return parseUndoPayload(this.db, row.payload);
  }
  /** 앱이 마지막으로 닫힐 때 즉시 반영이므로 재시작 후 복원을 여기서 검증한다. */
  hasPersistedSettings(): boolean {
    const row = this.db.prepare('SELECT COUNT(*) c FROM settings').get() as { c: number };
    return row.c > 0;
  }
}
