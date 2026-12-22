// Portable profile backup. Imports always create a local-only profile, without account/queue data.
import { Persist } from './persist';
import type { ProgressDisplay, ProgressDocument } from './profile-types';
export type { ProgressDocument } from './profile-types';
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const id = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) > 0;
const defaults = { opacity: 0.9, markerSize: 1, hideCollected: false, collapsed: false };
const MAX_IMPORTED_ROWS = 1_000_000;
const MAX_NOTE_LENGTH = 10_000;

function parseLegacyCollected(input: unknown[], legacyMap: number | null | undefined): ProgressDocument['collected'] {
  if (!id(legacyMap)) throw new Error('기존 progress.json은 지도 선택이 필요합니다');
  const rows: ProgressDocument['collected'] = [];
  for (const row of input) {
    if (!object(row) || !id(row.point_id) || typeof row.collected !== 'boolean') throw new Error('기존 수집 기록 형식 오류');
    rows.push({ map_id: legacyMap, point_id: row.point_id, collected: row.collected });
  }
  return rows;
}

function parseV1Collected(input: Record<string, unknown>): ProgressDocument['collected'] {
  if (!object(input.maps)) throw new Error('지도 기록 형식 오류');
  const rows: ProgressDocument['collected'] = [];
  for (const [mapKey, value] of Object.entries(input.maps)) {
    if (!id(Number(mapKey)) || !object(value) || !Array.isArray(value.collected) || !value.collected.every(id)) {
      throw new Error('지도/포인트 ID 오류');
    }
    for (const pointId of value.collected) rows.push({ map_id: Number(mapKey), point_id: pointId, collected: true });
  }
  return rows;
}

function parseCollectedRows(input: unknown[]): ProgressDocument['collected'] {
  const rows: ProgressDocument['collected'] = [];
  for (const row of input) {
    if (!object(row) || !id(row.map_id) || !id(row.point_id) || typeof row.collected !== 'boolean') throw new Error('수집 기록 오류');
    rows.push({ map_id: row.map_id, point_id: row.point_id, collected: row.collected });
  }
  return rows;
}

function parseFavoriteRows(input: unknown[]): ProgressDocument['favorites'] {
  const rows: ProgressDocument['favorites'] = [];
  for (const row of input) {
    if (!object(row) || !id(row.map_id) || !id(row.point_id) || typeof row.favorite !== 'boolean') throw new Error('즐겨찾기 기록 오류');
    if (row.note !== undefined && (typeof row.note !== 'string' || row.note.length > MAX_NOTE_LENGTH)) throw new Error('즐겨찾기 기록 오류');
    rows.push({
      map_id: row.map_id,
      point_id: row.point_id,
      favorite: row.favorite,
      ...(row.note === undefined ? {} : { note: row.note as string }),
    });
  }
  return rows;
}

function assertUniqueRecords(doc: ProgressDocument): void {
  for (const list of [doc.collected, doc.favorites]) {
    const keys = list.map((row) => `${row.map_id}:${row.point_id}`);
    if (new Set(keys).size !== keys.length) throw new Error('중복 마커 기록');
  }
}

function parseFilters(input: unknown): Record<string, boolean> {
  if (!object(input)) throw new Error('필터 형식 오류');
  const filters: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(input)) {
    if (!id(Number(key)) || typeof value !== 'boolean') throw new Error('필터 형식 오류');
    filters[key] = value;
  }
  return filters;
}

function isNumberInRange(value: unknown, min: number, max: number): value is number {
  if (typeof value !== 'number') return false;
  if (!Number.isFinite(value)) return false;
  return value >= min && value <= max;
}

function parseOptionalBoolMap(value: unknown, keyPattern: RegExp): Record<string, boolean> | undefined {
  if (value === undefined) return undefined;
  if (!object(value)) throw new Error('지역 표시 설정 오류');
  const map: Record<string, boolean> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!keyPattern.test(key) || typeof entry !== 'boolean') throw new Error('지역 표시 설정 오류');
    map[key] = entry;
  }
  return map;
}

function parseDisplay(input: unknown): ProgressDisplay {
  if (!object(input)) throw new Error('표시 설정 오류');
  const { opacity, markerSize, hideCollected, collapsed } = input;
  if (!isNumberInRange(opacity, 0.3, 1)) throw new Error('표시 설정 오류');
  if (!isNumberInRange(markerSize, 0.6, 2)) throw new Error('표시 설정 오류');
  if (typeof hideCollected !== 'boolean' || typeof collapsed !== 'boolean') throw new Error('표시 설정 오류');
  const regionFilters = parseOptionalBoolMap(input.regionFilters, /^\d+:\d+:\d+$/);
  const treeExpanded = parseOptionalBoolMap(input.treeExpanded, /^\d+:\d+(?::\d+)?$/);
  return {
    opacity,
    markerSize,
    hideCollected,
    collapsed,
    ...(regionFilters === undefined ? {} : { regionFilters }),
    ...(treeExpanded === undefined ? {} : { treeExpanded }),
  };
}

export function parseProgress(input: unknown, legacyMap?: number | null): ProgressDocument {
  const doc: ProgressDocument = {
    format: 'genshin-overlay-progress',
    version: 2,
    name: '가져온 프로필',
    collected: [],
    favorites: [],
    filters: {},
    display: { ...defaults },
  };
  if (Array.isArray(input)) {
    doc.collected = parseLegacyCollected(input, legacyMap);
    return doc;
  }
  if (!object(input) || input.format !== 'genshin-overlay-progress') throw new Error('지원하지 않는 파일 형식');
  if (input.version === 1) {
    doc.collected = parseV1Collected(input);
    return doc;
  }
  if (input.version !== 2) throw new Error('지원하지 않는 백업 버전');
  if (typeof input.name !== 'string' || !input.name.trim() || input.name.length > 80) throw new Error('프로필 이름 오류');
  doc.name = input.name;
  if (!Array.isArray(input.collected) || !Array.isArray(input.favorites)) throw new Error('기록 목록 오류');
  if (input.collected.length + input.favorites.length > MAX_IMPORTED_ROWS) throw new Error('기록 목록 오류');
  doc.collected = parseCollectedRows(input.collected);
  doc.favorites = parseFavoriteRows(input.favorites);
  assertUniqueRecords(doc);
  doc.filters = parseFilters(input.filters);
  doc.display = parseDisplay(input.display);
  return doc;
}

export function importProfile(persist: Persist, input: unknown, legacyMap?: number | null): Persist {
  // Validate the entire file before the first mutation. Partial imports are rolled back.
  const doc = parseProgress(input, legacyMap);
  return persist.atomic(() => {
    const target = persist.createProfile(doc.name);
    for (const map_id of new Set(doc.collected.map((row) => row.map_id))) target.applyCollected(map_id, doc.collected.filter((row) => row.map_id === map_id));
    for (const map_id of new Set(doc.favorites.map((row) => row.map_id))) target.applyFavorites(map_id, doc.favorites.filter((row) => row.map_id === map_id));
    for (const [label, enabled] of Object.entries(doc.filters)) target.setLabelFilter(Number(label), enabled);
    target.ensureInitialLabelFilters();
    const { collapsed, ...panel } = doc.display;
    target.setSetting('panel', panel);
    target.setSetting('panel.collapsed', collapsed);
    return target;
  });
}
