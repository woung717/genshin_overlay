// 프로필·설정·필터·수집/즐겨찾기 상태의 SQLite 영속화 핵심 레이어.
import { log, type Db } from '../db';
import { defaultHiddenLabelIds, type DefaultFilterLabelRow } from '../../map/default-label-filters';
import type { ProgressDocument } from './profile-types';

export interface Profile { id: string; name: string; kind: 'local' | 'sync'; account_id: string | null; created_at: number }

export interface PanelSettings {
  opacity: number; // 개별 마커 불투명도. 공통 오버레이 레이어의 88%와 별도 적용.
  markerSize: number;
  hideCollected: boolean;
  regionFilters?: Record<string, boolean>;
  treeExpanded?: Record<string, boolean>;
}

export type PartialPanelSettings = Partial<Omit<PanelSettings, 'regionFilters' | 'treeExpanded'>> & {
  regionFilters?: Record<string, boolean>;
  treeExpanded?: Record<string, boolean>;
};

export function isBooleanSetting(value: unknown): value is boolean {
  return typeof value === 'boolean';
}

function isBooleanRecord(value: unknown): value is Record<string, boolean> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
    && Object.values(value as Record<string, unknown>).every((entry) => typeof entry === 'boolean');
}

export function isShortcutSettings(value: unknown): value is { toggle?: string; quit?: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const p = value as Record<string, unknown>;
  return (p.toggle === undefined || typeof p.toggle === 'string')
    && (p.quit === undefined || typeof p.quit === 'string');
}

function isOptionalFiniteNumber(value: unknown): boolean {
  return value === undefined || (typeof value === 'number' && Number.isFinite(value));
}

function isOptionalBoolean(value: unknown): boolean {
  return value === undefined || typeof value === 'boolean';
}

function isOptionalBooleanRecord(value: unknown): boolean {
  return value === undefined || isBooleanRecord(value);
}

export function isPanelSettingsPartial(value: unknown): value is PartialPanelSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const p = value as Record<string, unknown>;
  return isOptionalFiniteNumber(p.opacity)
    && isOptionalFiniteNumber(p.markerSize)
    && isOptionalBoolean(p.hideCollected)
    && isOptionalBooleanRecord(p.regionFilters)
    && isOptionalBooleanRecord(p.treeExpanded);
}

export class PersistBase {
  readonly profileId: string;
  constructor(protected db: Db, profileId?: string) {
    this.profileId = profileId ?? this.readActiveProfileId(db);
    this.profile();
  }
  private readActiveProfileId(db: Db): string {
    const row = db.prepare("SELECT value FROM settings WHERE key='profile.active'").get() as { value: string } | undefined;
    try {
      const parsed: unknown = JSON.parse(row?.value ?? '');
      if (typeof parsed !== 'string' || !parsed) throw new Error('invalid active profile');
      return parsed;
    } catch (error) {
      throw new Error('활성 프로필 설정을 읽을 수 없습니다', { cause: error });
    }
  }
  private profileFromRow(row: unknown): Profile | null {
    if (!row || typeof row !== 'object') return null;
    const r = row as Record<string, unknown>;
    if (typeof r.id !== 'string' || typeof r.name !== 'string') return null;
    if (r.kind !== 'local' && r.kind !== 'sync') return null;
    if (!(r.account_id === null || typeof r.account_id === 'string')) return null;
    if (typeof r.created_at !== 'number') return null;
    return { id: r.id, name: r.name, kind: r.kind, account_id: r.account_id, created_at: r.created_at };
  }
  profile(): Profile {
    const row = this.db.prepare('SELECT * FROM profiles WHERE id=:id').get({ id: this.profileId });
    const profile = this.profileFromRow(row);
    if (!profile) throw new Error('프로필 없음: ' + this.profileId);
    return profile;
  }
  profiles(): Profile[] {
    const rows = this.db.prepare("SELECT * FROM profiles WHERE id != 'legacy-quarantine' ORDER BY created_at,id").all();
    return rows.map((row) => this.profileFromRow(row)).filter((profile): profile is Profile => profile !== null);
  }
  renameProfile(name: string, profileId = this.profileId): void {
    const clean = name?.trim();
    if (!clean || clean.length > 80) throw new Error('프로필 이름은 1~80자');
    if (profileId === 'legacy-quarantine') throw new Error('이름을 바꿀 수 없는 프로필입니다.');
    const row = this.db.prepare('SELECT id FROM profiles WHERE id=:id').get({ id: profileId }) as { id: string } | undefined;
    if (!row) throw new Error('프로필을 찾을 수 없습니다.');
    this.db.prepare('UPDATE profiles SET name=:name WHERE id=:id').run({ name: clean, id: profileId });
  }
  /** 현재 사용 중이지 않은 프로필과 그 프로필에 속한 기록·설정을 삭제한다. */
  deleteProfile(id: string): void {
    if (!id) throw new Error('프로필 ID 형식 오류');
    if (id === 'legacy-quarantine') throw new Error('삭제할 수 없는 프로필입니다.');
    if (id === this.readActiveProfileId(this.db)) throw new Error('사용 중인 프로필은 삭제할 수 없습니다.');
    const row = this.db.prepare('SELECT id FROM profiles WHERE id=:id').get({ id }) as { id: string } | undefined;
    if (!row) throw new Error('프로필을 찾을 수 없습니다.');
    this.atomic(() => {
      for (const table of ['label_filters', 'collected_states', 'favorite_states', 'undo_log', 'sync_queue', 'remote_snapshot', 'profile_settings']) {
        this.db.prepare(`DELETE FROM ${table} WHERE profile_id=:id`).run({ id });
      }
      this.db.prepare('DELETE FROM profiles WHERE id=:id').run({ id });
    });
  }
  /** 현재 로컬 프로필을 확인된 HoYoLAB 계정에 연결한다. 기록 자체는 덮어쓰지 않는다. */
  linkProfile(accountId: string): Profile {
    const account = accountId?.trim();
    if (!account || account.length > 128) throw new Error('계정 ID 형식 오류');
    const owner = this.db.prepare('SELECT id FROM profiles WHERE account_id=:account').get({ account }) as { id: string } | undefined;
    if (owner && owner.id !== this.profileId) throw new Error('이 HoYoLAB 계정은 다른 프로필에 이미 연결되어 있습니다.');
    if (this.profile().kind === 'sync' && this.profile().account_id !== account) {
      throw new Error('이미 다른 계정에 연결된 프로필입니다. 새 로컬 프로필을 만든 뒤 연결해야 합니다.');
    }
    this.db.prepare("UPDATE profiles SET kind='sync',account_id=:account WHERE id=:id").run({ account, id: this.profileId });
    return this.profile();
  }
  /** Nested operations use SAVEPOINT so state and queue either all commit or all roll back. */
  atomic<T>(fn: () => T): T {
    this.db.exec('SAVEPOINT profile_mutation');
    try { const result = fn(); this.db.exec('RELEASE profile_mutation'); return result; }
    catch (error) { this.db.exec('ROLLBACK TO profile_mutation; RELEASE profile_mutation'); throw error; }
  }
  private scopedSetting(key: string): boolean { return key === 'panel' || key === 'panel.collapsed'; }

  exportProfile(): ProgressDocument {
    const collected = this.db
      .prepare('SELECT map_id,point_id,collected FROM collected_states WHERE profile_id=:profile_id ORDER BY map_id,point_id')
      .all({ profile_id: this.profileId }) as Array<{ map_id: number; point_id: number; collected: number }>;
    const favorites = this.db
      .prepare('SELECT map_id,point_id,favorite,note FROM favorite_states WHERE profile_id=:profile_id ORDER BY map_id,point_id')
      .all({ profile_id: this.profileId }) as Array<{ map_id: number; point_id: number; favorite: number; note: string | null }>;
    return {
      format: 'genshin-overlay-progress',
      version: 2,
      name: this.profile().name,
      collected: collected.map((r) => ({ ...r, collected: r.collected === 1 })),
      favorites: favorites.map((r) => ({
        map_id: r.map_id,
        point_id: r.point_id,
        favorite: r.favorite === 1,
        ...(r.note == null ? {} : { note: r.note }),
      })),
      filters: Object.fromEntries(this.getLabelFilters()),
      display: (() => {
        const panel = this.getSettingValidated<PartialPanelSettings>('panel', {}, isPanelSettingsPartial);
        return {
          opacity: panel.opacity ?? 0.9,
          markerSize: panel.markerSize ?? 1,
          hideCollected: panel.hideCollected ?? false,
          ...(panel.regionFilters ? { regionFilters: panel.regionFilters } : {}),
          ...(panel.treeExpanded ? { treeExpanded: panel.treeExpanded } : {}),
          collapsed: this.getSettingValidated<boolean>('panel.collapsed', false, isBooleanSetting),
        };
      })(),
    };
  }

  // ---- settings ----
  private readonly loggedSettingParseFailures = new Set<string>();

  private warnSetting(message: string): void {
    try { log(this.db, 'warn', 'persist', message); }
    catch { console.warn(`persist: ${message}`); }
  }

  private getSettingRaw(key: string, fallback: unknown, parse: (value: string) => unknown = JSON.parse): unknown {
    let row: { value: string } | undefined;
    if (this.scopedSetting(key)) {
      row = this.db
        .prepare('SELECT value FROM profile_settings WHERE profile_id=:profile_id AND key=:key')
        .get({ profile_id: this.profileId, key }) as { value: string } | undefined;
    } else {
      row = this.db
        .prepare('SELECT value FROM settings WHERE key=:key')
        .get({ key }) as { value: string } | undefined;
    }
    if (!row) return fallback;
    try {
      return parse(row.value);
    } catch (error) {
      if (!this.loggedSettingParseFailures.has(key)) {
        this.loggedSettingParseFailures.add(key);
        this.warnSetting(`설정 파싱 실패 key=${key}: ${error instanceof Error ? error.message : String(error)}`);
      }
      return fallback;
    }
  }

  /** 저장된 JSON이 실제로 guard를 통과할 때만 값을 돌려주고, 아니면 fallback으로 대체한다. */
  getSettingValidated<T>(key: string, fallback: T, guard: (value: unknown) => value is T, parse: (value: string) => unknown = JSON.parse): T {
    const value = this.getSettingRaw(key, fallback, parse);
    if (guard(value)) return value;
    if (!this.loggedSettingParseFailures.has(key)) {
      this.loggedSettingParseFailures.add(key);
      this.warnSetting(`설정 형식 불일치 key=${key}`);
    }
    return fallback;
  }

  setSetting(key: string, value: unknown): void {
    const now = Date.now();
    if (this.scopedSetting(key)) {
      this.db
        .prepare(`
          INSERT INTO profile_settings (profile_id, key, value, updated_at)
          VALUES (:profile_id, :key, :value, :updated_at)
          ON CONFLICT(profile_id,key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at
        `)
        .run({ profile_id: this.profileId, key, value: JSON.stringify(value), updated_at: now });
      return;
    }
    this.db
      .prepare(`
        INSERT INTO settings (key, value, updated_at)
        VALUES (:key, :value, :updated_at)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at
      `)
      .run({ key, value: JSON.stringify(value), updated_at: now });
  }

  // ---- label filters ----
  /**
   * 저장된 종류 필터가 하나도 없는 프로필(처음 실행/새 프로필)에만
   * 기본 숨김 마커 유형그룹을 꺼진 상태로 저장한다.
   * 이미 필터를 저장한 프로필은 사용자 설정을 보존하기 위해 건드리지 않는다.
   */
  ensureInitialLabelFilters(): boolean {
    const count = this.db
      .prepare('SELECT COUNT(*) AS n FROM label_filters WHERE profile_id=:profile_id')
      .get({ profile_id: this.profileId }) as { n: number } | undefined;
    if ((count?.n ?? 0) > 0) return false;
    const rows = this.db.prepare('SELECT label_id, name, parent_id FROM label_meta').all() as unknown as DefaultFilterLabelRow[];
    const disabledIds = defaultHiddenLabelIds(rows);
    if (disabledIds.length === 0) return false;
    const now = Date.now();
    this.atomic(() => {
      for (const labelId of disabledIds) this.setLabelFilter(labelId, false);
    });
    return true;
  }

  getLabelFilters(): Map<number, boolean> {
    const rows = this.db
      .prepare('SELECT label_id, enabled FROM label_filters WHERE profile_id=:profile_id')
      .all({ profile_id: this.profileId }) as Array<{ label_id: number; enabled: number }>;
    return new Map(rows.map((r) => [r.label_id, r.enabled === 1]));
  }

  setLabelFilter(labelId: number, enabled: boolean): void {
    this.db
      .prepare(`
        INSERT INTO label_filters (profile_id,label_id, enabled, updated_at)
        VALUES (:profile_id, :label_id, :enabled, :updated_at)
        ON CONFLICT(profile_id,label_id) DO UPDATE SET enabled=excluded.enabled, updated_at=excluded.updated_at
      `)
      .run({ profile_id: this.profileId, label_id: labelId, enabled: enabled ? 1 : 0, updated_at: Date.now() });
  }

  /** 라벨과 그 자식들을 한 번에 설정. 자식 label 아이디 조회는 label_meta에 기반한다. */
  childLabelIds(labelId: number): number[] {
    return (this.db
      .prepare('SELECT label_id FROM label_meta WHERE parent_id=:label_id')
      .all({ label_id: labelId }) as Array<{ label_id: number }>).map((r) => r.label_id);
  }

  setAllLabelFilters(enabled: boolean): void {
    // 모든 label_meta로 row를 확정해 존재한 것뿐 이닌 무기한 필터 업데이트가 동작하도록 한다.
    this.db
      .prepare(`
        INSERT INTO label_filters (profile_id,label_id, enabled, updated_at)
        SELECT :profile_id,label_id, :enabled, :updated_at FROM label_meta WHERE true
        ON CONFLICT(profile_id,label_id) DO UPDATE SET enabled=excluded.enabled, updated_at=excluded.updated_at
      `)
      .run({ profile_id: this.profileId, enabled: enabled ? 1 : 0, updated_at: Date.now() });
  }

  // ---- collected ----
  getCollected(mapId: number): Set<number> {
    const rows = this.db
      .prepare('SELECT point_id FROM collected_states WHERE profile_id=:profile_id AND map_id=:map_id AND collected=1')
      .all({ profile_id: this.profileId, map_id: mapId }) as Array<{ point_id: number }>;
    return new Set(rows.map((r) => r.point_id));
  }
  getFavorites(mapId: number): Set<number> {
    const rows = this.db
      .prepare('SELECT point_id FROM favorite_states WHERE profile_id=:profile_id AND map_id=:map_id AND favorite=1')
      .all({ profile_id: this.profileId, map_id: mapId }) as Array<{ point_id: number }>;
    return new Set(rows.map((r) => r.point_id));
  }
  /** 변경된 포인트들의 이전 값을 반환하는 트랜잭션. 상태+큐의 원자성을 위해 트랜잭션으로 감싼다. */
  applyCollected(mapId: number, updates: Array<{ point_id: number; collected: boolean; source?: string; accountId?: string }>): {
    previous: Array<{ point_id: number; collected: boolean; favorite: boolean; note?: string | null }>;
  } {
    const setCollected = this.db.prepare(`
      INSERT INTO collected_states (profile_id,map_id, point_id, collected, updated_at, source, account_id)
      VALUES (:profile_id, :map_id, :point_id, :collected, :updated_at, :source, :account_id)
      ON CONFLICT(profile_id,map_id, point_id) DO UPDATE SET collected=excluded.collected,
        updated_at=excluded.updated_at, source=excluded.source, account_id=excluded.account_id
    `);
    const getPrevC = this.db.prepare('SELECT collected FROM collected_states WHERE profile_id=:profile_id AND map_id=:map_id AND point_id=:point_id');
    return this.atomic(() => {
      const prevs: Array<{ point_id: number; collected: boolean; favorite: boolean; note?: string | null }> = [];
      for (const u of updates) {
        const prevRow = getPrevC.get({ profile_id: this.profileId, map_id: mapId, point_id: u.point_id }) as { collected: number } | undefined;
        prevs.push({ point_id: u.point_id, collected: (prevRow?.collected ?? 0) === 1, favorite: this.getFavorite(mapId, u.point_id) });
        setCollected.run({
          profile_id: this.profileId,
          map_id: mapId,
          point_id: u.point_id,
          collected: u.collected ? 1 : 0,
          updated_at: Date.now(),
          source: u.source ?? 'local',
          account_id: u.accountId ?? null,
        });
      }
      return { previous: prevs };
    });
  }

  private getFavorite(mapId: number, pointId: number): boolean {
    const row = this.db
      .prepare('SELECT favorite FROM favorite_states WHERE profile_id=:profile_id AND map_id=:map_id AND point_id=:point_id')
      .get({ profile_id: this.profileId, map_id: mapId, point_id: pointId }) as { favorite: number } | undefined;
    return (row?.favorite ?? 0) === 1;
  }

  private favoriteNote(mapId: number, pointId: number): string | null {
    const row = this.db
      .prepare('SELECT note FROM favorite_states WHERE profile_id=:profile_id AND map_id=:map_id AND point_id=:point_id')
      .get({ profile_id: this.profileId, map_id: mapId, point_id: pointId }) as { note: string | null } | undefined;
    return row?.note ?? null;
  }

  private setFavorite(mapId: number, pointId: number, favorite: boolean, note?: string | null): void {
    const nextNote = note === undefined ? this.favoriteNote(mapId, pointId) : note;
    this.db
      .prepare(`
        INSERT INTO favorite_states (profile_id,map_id, point_id, favorite, updated_at, note)
        VALUES (:profile_id, :map_id, :point_id, :favorite, :updated_at, :note)
        ON CONFLICT(profile_id,map_id, point_id) DO UPDATE SET favorite=excluded.favorite,
          updated_at=excluded.updated_at, note=excluded.note
      `)
      .run({
        profile_id: this.profileId,
        map_id: mapId,
        point_id: pointId,
        favorite: favorite ? 1 : 0,
        updated_at: Date.now(),
        note: nextNote,
      });
  }

  applyFavorites(mapId: number, updates: Array<{ point_id: number; favorite: boolean; note?: string | null }>): {
    previous: Array<{ point_id: number; collected: boolean; favorite: boolean; note?: string | null }>;
  } {
    const prevs: Array<{ point_id: number; collected: boolean; favorite: boolean; note?: string | null }> = [];
    const getPrevC = this.db.prepare('SELECT collected FROM collected_states WHERE profile_id=:profile_id AND map_id=:map_id AND point_id=:point_id');
    return this.atomic(() => {
      for (const u of updates) {
        const prevRow = getPrevC.get({ profile_id: this.profileId, map_id: mapId, point_id: u.point_id }) as { collected: number } | undefined;
        prevs.push({
          point_id: u.point_id,
          collected: (prevRow?.collected ?? 0) === 1,
          favorite: this.getFavorite(mapId, u.point_id),
          note: this.favoriteNote(mapId, u.point_id),
        });
        this.setFavorite(mapId, u.point_id, u.favorite, u.note);
      }
      return { previous: prevs };
    });
  }
}
