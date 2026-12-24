// control 창이 state:get 응답에서 store로 반영할 값을 검증·정규화한다.
import { ENGINE_STATES } from '../../../electron/data/protocol/protocol-game';
import { SYNC_STATES } from '../../../electron/hoyolab/hoyolab-types';
import type { StateSnapshot } from '../../../electron/main/runtime/state-snapshot';
import type { AppState } from '../../store';

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

const ENGINE_STATE_SET: ReadonlySet<string> = new Set(ENGINE_STATES);
const SYNC_STATE_SET: ReadonlySet<string> = new Set(SYNC_STATES);

export function isEngineState(value: unknown): value is AppState['engine']['state'] {
  return typeof value === 'string' && ENGINE_STATE_SET.has(value);
}

export function parseEngineState(value: unknown): AppState['engine'] | null {
  if (!isRecord(value) || !isEngineState(value.state)) return null;
  const engine: AppState['engine'] = {
    state: value.state,
    detail: typeof value.detail === 'string' ? value.detail : '',
  };
  if (typeof value.started === 'boolean') engine.started = value.started;
  if (typeof value.source === 'string') engine.source = value.source;
  return engine;
}

interface SimSyncStrings {
  account: string | null;
  last_error: string | null;
  interval_missing: string | null;
}

interface SyncOptionalFields {
  account_name: string | null;
  page_map_id: number | null;
}

function parseSyncStrings(value: Record<string, unknown>): SimSyncStrings | null {
  if (!isNullableString(value.account) || !isNullableString(value.last_error)) return null;
  if (!isNullableString(value.interval_missing)) return null;
  return { account: value.account, last_error: value.last_error, interval_missing: value.interval_missing };
}

function parseSyncPendingWrites(value: Record<string, unknown>): number | null {
  if (typeof value.pending_writes !== 'number' || !Number.isFinite(value.pending_writes)) return null;
  return value.pending_writes;
}

function parseSyncOptionalFields(value: Record<string, unknown>): SyncOptionalFields | null {
  if (value.account_name !== undefined && !isNullableString(value.account_name)) return null;
  if (value.page_map_id !== undefined && value.page_map_id !== null) {
    if (typeof value.page_map_id !== 'number' || !Number.isFinite(value.page_map_id)) return null;
  }
  return { account_name: value.account_name ?? null, page_map_id: value.page_map_id ?? null };
}

function isSyncState(value: unknown): value is AppState['sync']['state'] {
  return typeof value === 'string' && SYNC_STATE_SET.has(value);
}

export function parseSyncState(value: unknown): AppState['sync'] | null {
  if (!isRecord(value) || !isSyncState(value.state)) return null;
  if (typeof value.account_known !== 'boolean') return null;
  const strings = parseSyncStrings(value);
  if (!strings) return null;
  const pendingWrites = parseSyncPendingWrites(value);
  if (pendingWrites === null) return null;
  const optional = parseSyncOptionalFields(value);
  if (!optional) return null;
  return {
    state: value.state,
    account: strings.account,
    account_name: optional.account_name,
    account_known: value.account_known,
    last_error: strings.last_error,
    pending_writes: pendingWrites,
    interval_missing: strings.interval_missing,
    page_map_id: optional.page_map_id,
  };
}


function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNullableFiniteNumber(value: unknown): value is number | null {
  return value === null || isFiniteNumber(value);
}

type SnapshotCalibration = StateSnapshot['calibration'];
type SnapshotMapSummary = SnapshotCalibration['maps'][number];

export type CalibrationMapSummary = Omit<SnapshotMapSummary, 'updatedAt'> & { updatedAt?: number };
export type CalibrationCurrentState = NonNullable<SnapshotCalibration['current']>;
export type CalibrationLastIcons = NonNullable<SnapshotCalibration['lastIcons']>;

export interface MapCalibrationSnapshot {
  enabled?: SnapshotCalibration['enabled'];
  pairs?: SnapshotCalibration['pairs'];
  maps?: CalibrationMapSummary[];
  current?: CalibrationCurrentState | null;
  lastIcons?: CalibrationLastIcons | null;
  lastReject?: SnapshotCalibration['lastReject'];
}

function parseCalibrationMapSummary(value: unknown): CalibrationMapSummary | null {
  if (!isRecord(value)) return null;
  if (!isFiniteNumber(value.mapId) || !isNullableFiniteNumber(value.floorId) || !isFiniteNumber(value.pairs)) return null;
  if (value.updatedAt !== undefined && !isFiniteNumber(value.updatedAt)) return null;
  return {
    mapId: value.mapId,
    floorId: value.floorId,
    pairs: value.pairs,
    ...(value.updatedAt !== undefined ? { updatedAt: value.updatedAt } : {}),
  };
}

function parseCalibrationMode(value: unknown): CalibrationCurrentState['mode'] | undefined {
  if (value === null) return null;
  if (value === 'affine' || value === 'idw') return value;
  return undefined;
}

const INVALID_FIELD = Symbol('invalid-calibration-field');

type ParsedField<T> = T | typeof INVALID_FIELD;

function parseCalibrationEnabled(value: unknown): ParsedField<boolean> {
  return typeof value === 'boolean' ? value : INVALID_FIELD;
}

function parseCalibrationPairs(value: unknown): ParsedField<number> {
  return isFiniteNumber(value) ? value : INVALID_FIELD;
}

function parseCalibrationMaps(value: unknown): ParsedField<CalibrationMapSummary[]> {
  if (!Array.isArray(value)) return INVALID_FIELD;
  const maps: CalibrationMapSummary[] = [];
  for (const row of value) {
    const map = parseCalibrationMapSummary(row);
    if (!map) return INVALID_FIELD;
    maps.push(map);
  }
  return maps;
}

function parseCalibrationCurrent(value: unknown): ParsedField<CalibrationCurrentState | null> {
  if (value === null) return null;
  if (!isRecord(value)) return INVALID_FIELD;
  if (!isFiniteNumber(value.mapId) || !isNullableFiniteNumber(value.floorId) || !isFiniteNumber(value.pairs)) return INVALID_FIELD;
  const mode = parseCalibrationMode(value.mode);
  if (mode === undefined || !isFiniteNumber(value.coverage)) return INVALID_FIELD;
  return {
    mapId: value.mapId,
    floorId: value.floorId,
    pairs: value.pairs,
    mode,
    coverage: value.coverage,
  };
}

function parseCalibrationKinds(value: unknown): ParsedField<Record<string, number>> {
  if (!isRecord(value)) return INVALID_FIELD;
  const kinds: Record<string, number> = {};
  for (const [key, count] of Object.entries(value)) {
    if (!isFiniteNumber(count)) return INVALID_FIELD;
    kinds[key] = count;
  }
  return kinds;
}

function parseCalibrationLastIcons(value: unknown): ParsedField<CalibrationLastIcons | null> {
  if (value === null) return null;
  if (!isRecord(value) || !isFiniteNumber(value.at) || !isFiniteNumber(value.count)) return INVALID_FIELD;
  const kinds = parseCalibrationKinds(value.kinds);
  if (kinds === INVALID_FIELD) return INVALID_FIELD;
  return { at: value.at, count: value.count, kinds };
}

function parseCalibrationLastReject(value: unknown): ParsedField<string | null> {
  return isNullableString(value) ? value : INVALID_FIELD;
}

function assignOptionalField<K extends keyof MapCalibrationSnapshot>(
  result: MapCalibrationSnapshot,
  key: K,
  raw: unknown,
  parse: (value: unknown) => ParsedField<MapCalibrationSnapshot[K]>,
): boolean {
  if (raw === undefined) return true;
  const parsed = parse(raw);
  if (parsed === INVALID_FIELD) return false;
  result[key] = parsed;
  return true;
}

export function parseMapCalibrationSnapshot(value: unknown): MapCalibrationSnapshot | null {
  if (!isRecord(value)) return null;
  const result: MapCalibrationSnapshot = {};
  if (!assignOptionalField(result, 'enabled', value.enabled, parseCalibrationEnabled)) return null;
  if (!assignOptionalField(result, 'pairs', value.pairs, parseCalibrationPairs)) return null;
  if (!assignOptionalField(result, 'maps', value.maps, parseCalibrationMaps)) return null;
  if (!assignOptionalField(result, 'current', value.current, parseCalibrationCurrent)) return null;
  if (!assignOptionalField(result, 'lastIcons', value.lastIcons, parseCalibrationLastIcons)) return null;
  if (!assignOptionalField(result, 'lastReject', value.lastReject, parseCalibrationLastReject)) return null;
  return result;
}

export type DebugSnapshot = Partial<StateSnapshot['debug']>;

export function parseDebugSnapshot(value: unknown): DebugSnapshot | null {
  if (!isRecord(value)) return null;
  if (value.captureOverlay !== undefined && typeof value.captureOverlay !== 'boolean') return null;
  if (value.saveLogs !== undefined && typeof value.saveLogs !== 'boolean') return null;
  const out: DebugSnapshot = {};
  if (value.captureOverlay !== undefined) out.captureOverlay = value.captureOverlay;
  if (value.saveLogs !== undefined) out.saveLogs = value.saveLogs;
  return out;
}
