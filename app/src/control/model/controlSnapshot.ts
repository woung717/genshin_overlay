// control 창이 state:get 응답에서 store로 반영할 값을 검증·정규화한다.
import type { AppState } from '../../store';

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

const ENGINE_STATES = new Set(['starting', 'idle', 'capturing', 'primary_ok', 'tracking', 'map_open_no_position', 'failed']);
const SYNC_STATES = new Set(['disconnected', 'reading', 'ready', 'writing', 'error', 'account_unknown']);

export function parseEngineState(value: unknown): AppState['engine'] | null {
  if (!isRecord(value) || typeof value.state !== 'string' || !ENGINE_STATES.has(value.state)) return null;
  const engine: AppState['engine'] = {
    state: value.state as AppState['engine']['state'],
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

export function parseSyncState(value: unknown): AppState['sync'] | null {
  if (!isRecord(value) || typeof value.state !== 'string' || !SYNC_STATES.has(value.state)) return null;
  if (typeof value.account_known !== 'boolean') return null;
  const strings = parseSyncStrings(value);
  if (!strings) return null;
  const pendingWrites = parseSyncPendingWrites(value);
  if (pendingWrites === null) return null;
  const optional = parseSyncOptionalFields(value);
  if (!optional) return null;
  return {
    state: value.state as AppState['sync']['state'],
    account: strings.account,
    account_name: optional.account_name,
    account_known: value.account_known,
    last_error: strings.last_error,
    pending_writes: pendingWrites,
    interval_missing: strings.interval_missing,
    page_map_id: optional.page_map_id,
  };
}
