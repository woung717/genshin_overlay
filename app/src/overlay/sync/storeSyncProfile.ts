// storeSync 프로필·패널·필터 필드 파싱/적용과 마커 목록 가드.
import type { AppState, MarkerItem } from '../../store';
import { parseSyncState } from '../../control/model/controlSnapshot';
import { isFiniteNumberValue } from './sanitizeShared';
import {
  isRecordLike, parseCollapsed, parseCounts, parseFilters, parsePanelState,
  parseProfileEpoch, parseProfileInfo, parseProfiles,
} from './stateSanitizers';

function isOptionalFiniteNumber(v: unknown): boolean {
  return v === undefined || isFiniteNumberValue(v);
}

function isMarkerItem(v: unknown): v is MarkerItem {
  if (!isRecordLike(v)) return false;
  return (
    isFiniteNumberValue(v.map_id) &&
    isFiniteNumberValue(v.point_id) &&
    isFiniteNumberValue(v.label_id) &&
    isFiniteNumberValue(v.x) &&
    isFiniteNumberValue(v.y) &&
    typeof v.collected === 'boolean' &&
    typeof v.favorite === 'boolean' &&
    isOptionalFiniteNumber(v.atlas_x) &&
    isOptionalFiniteNumber(v.atlas_y)
  );
}

export const isMarkerList = (v: unknown): v is MarkerItem[] => Array.isArray(v) && v.every(isMarkerItem);

const INVALID_FIELD = Symbol('invalid-field');

export interface ProfileFieldSpec {
  key: 'profile' | 'profiles' | 'profileEpoch' | 'filters' | 'panel' | 'collapsed' | 'counts' | 'sync';
  parse: (value: unknown) => unknown;
}

function parseProfileField(value: unknown): AppState['profile'] | typeof INVALID_FIELD {
  if (value === null) return null;
  return parseProfileInfo(value) ?? INVALID_FIELD;
}

function parseProfilesField(value: unknown): AppState['profiles'] | typeof INVALID_FIELD {
  return parseProfiles(value) ?? INVALID_FIELD;
}

function parseProfileEpochField(value: unknown): AppState['profileEpoch'] | typeof INVALID_FIELD {
  const parsed = parseProfileEpoch(value);
  return parsed === null ? INVALID_FIELD : parsed;
}

function parseFiltersField(value: unknown): AppState['filters'] | typeof INVALID_FIELD {
  return parseFilters(value) ?? INVALID_FIELD;
}

function parsePanelField(value: unknown): AppState['panel'] | typeof INVALID_FIELD {
  return parsePanelState(value) ?? INVALID_FIELD;
}

function parseCollapsedField(value: unknown): AppState['collapsed'] | typeof INVALID_FIELD {
  const parsed = parseCollapsed(value);
  return parsed === null ? INVALID_FIELD : parsed;
}

function parseCountsField(value: unknown): AppState['counts'] | typeof INVALID_FIELD {
  const parsed = parseCounts(value);
  return parsed === undefined ? INVALID_FIELD : parsed;
}

function parseSyncField(value: unknown): AppState['sync'] | typeof INVALID_FIELD {
  return parseSyncState(value) ?? INVALID_FIELD;
}

export const PROFILE_FIELD_SPECS: readonly ProfileFieldSpec[] = [
  { key: 'profile', parse: parseProfileField },
  { key: 'profiles', parse: parseProfilesField },
  { key: 'profileEpoch', parse: parseProfileEpochField },
  { key: 'filters', parse: parseFiltersField },
  { key: 'panel', parse: parsePanelField },
  { key: 'collapsed', parse: parseCollapsedField },
  { key: 'counts', parse: parseCountsField },
  { key: 'sync', parse: parseSyncField },
];

export const PROFILE_SYNC_KEYS = [...PROFILE_FIELD_SPECS.map((spec) => spec.key), 'markers'];

export function applyProfileStandardFields(v: Record<string, unknown>, patch: Partial<AppState>): void {
  for (const spec of PROFILE_FIELD_SPECS) {
    const raw = v[spec.key];
    if (raw === undefined) continue;
    const parsed = spec.parse(raw);
    if (parsed !== INVALID_FIELD) Object.assign(patch, { [spec.key]: parsed });
  }
}

export function buildProfilePatch(v: Record<string, unknown>): Partial<AppState> {
  const patch: Partial<AppState> = { markers: isMarkerList(v.markers) ? v.markers : [] };
  applyProfileStandardFields(v, patch);
  return patch;
}
