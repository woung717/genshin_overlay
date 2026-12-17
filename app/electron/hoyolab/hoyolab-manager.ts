// HoYoLAB 관리 창 페이지 어댑터 호출/응답 검증.
// MAIN world의 executeJavaScript 결과는 신뢰하지 않고 여기서 최소 스키마만 통과시킨다.
import type {
  HoYoSyncTransport,
  HoyolabAccountResponse,
  HoyolabDetailResponse,
  HoyolabFocusResponse,
  HoyolabLabelsResponse,
  HoyolabLabelsRow,
  HoyolabLabelsWriteResponse,
  HoyolabMarker,
  HoyolabQueryResponse,
  HoyolabWriteResponse,
  HoyolabWriteResultRow,
} from './hoyolab';
import { isFiniteNumber } from '../data/number-guards';

export const HOYOLAB_MANAGER_NOT_READY_MESSAGE =
  'HoYoLAB 관리 창이 준비되지 않았습니다. 설정 창에서 HoYoLAB 관리 창을 열고 로그인해 주세요.';

const INVALID_RESPONSE_MESSAGE = 'HoYoLAB 관리 창 응답 형식 오류';
const MAX_MANAGER_MARKERS = 20_000;
const MAX_MANAGER_COLLECTED = 200_000;
const MAX_MANAGER_LABELS = 4_000;
const MAX_MANAGER_GROUPS = 2_000;
const MAX_DETAIL_CONTENT_CHARS = 20_000;

export type HoyolabManagerMethod = 'account' | 'query' | 'write' | 'focus' | 'labels' | 'labelsWrite' | 'detail';

export interface HoyolabManagerCaller {
  isReady(): boolean;
  execute(script: string): Promise<unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function positiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function cleanNullableString(value: unknown, max: number): { ok: true; value: string | null } | { ok: false } {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value !== 'string' || value.length > max) return { ok: false };
  return { ok: true, value };
}

function cleanOptionalText(value: unknown, max: number): { ok: true; value: string | undefined } | { ok: false } {
  if (value === undefined || value === null) return { ok: true, value: undefined };
  if (typeof value !== 'string') return { ok: false };
  return { ok: true, value: value.slice(0, max) };
}

function cleanPageMapId(value: unknown): { ok: true; value: number | null } | { ok: false } {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (!positiveInt(value)) return { ok: false };
  return { ok: true, value };
}

function parseManagerMarker(item: unknown): HoyolabMarker | null {
  if (!isRecord(item)) return null;
  if (!positiveInt(item.point_id) || !positiveInt(item.label_id) || !positiveInt(item.area_id)) return null;
  if (!isFiniteNumber(item.x) || !isFiniteNumber(item.y)) return null;
  if (item.floor_id !== null && !(typeof item.floor_id === 'number' && Number.isSafeInteger(item.floor_id) && item.floor_id >= 0)) return null;
  return {
    point_id: item.point_id,
    label_id: item.label_id,
    x: item.x,
    y: item.y,
    floor_id: typeof item.floor_id === 'number' && item.floor_id > 0 ? item.floor_id : null,
    area_id: item.area_id,
  };
}

function parseQueryMarkers(value: unknown): HoyolabMarker[] | null {
  if (!Array.isArray(value) || value.length > MAX_MANAGER_MARKERS) return null;
  const markers: HoyolabMarker[] = [];
  for (const item of value) {
    const marker = parseManagerMarker(item);
    if (!marker) return null;
    markers.push(marker);
  }
  return markers;
}

function parseCollectedIds(value: unknown): number[] | null {
  if (!Array.isArray(value) || value.length > MAX_MANAGER_COLLECTED) return null;
  for (const id of value) {
    if (!positiveInt(id)) return null;
  }
  return value as number[];
}

function parseWriteResults(raw: unknown): { ok: true; results?: HoyolabWriteResultRow[] } | { ok: false } {
  if (raw === undefined) return { ok: true };
  if (!Array.isArray(raw) || raw.length > 100) return { ok: false };
  const results: HoyolabWriteResultRow[] = [];
  for (const row of raw) {
    if (!isRecord(row) || !positiveInt(row.point_id)) return { ok: false };
    if (row.action !== 'mark' && row.action !== 'unmark') return { ok: false };
    if (typeof row.ok !== 'boolean') return { ok: false };
    if (row.record_id !== undefined && !positiveInt(row.record_id)) return { ok: false };
    if (row.label_id !== undefined && !positiveInt(row.label_id)) return { ok: false };
    results.push({
      point_id: row.point_id,
      action: row.action,
      ok: row.ok,
      ...(row.record_id !== undefined ? { record_id: row.record_id } : {}),
      ...(row.label_id !== undefined ? { label_id: row.label_id } : {}),
    });
  }
  return { ok: true, results };
}

function cleanNonNegativeInteger(value: unknown, fallback: number): number | null {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return null;
  return value;
}

function parseOptionalPositiveInt(value: unknown): { ok: true; value: number | null } | { ok: false } {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (!positiveInt(value)) return { ok: false };
  return { ok: true, value };
}

function cleanLabelsRows(value: unknown, max: number): { ok: true; rows: HoyolabLabelsRow[] } | { ok: false } {
  if (value === undefined) return { ok: true, rows: [] };
  if (!Array.isArray(value) || value.length > max) return { ok: false };
  const rows: HoyolabLabelsRow[] = [];
  for (const item of value) {
    if (!isRecord(item) || !positiveInt(item.label_id) || typeof item.visible !== 'boolean') return { ok: false };
    const name = cleanNullableString(item.name, 80);
    if (!name.ok) return { ok: false };
    rows.push({
      label_id: item.label_id,
      visible: item.visible,
      ...(item.name === undefined ? {} : { name: name.value }),
    });
  }
  return { ok: true, rows };
}

export function validateManagerAccountResponse(value: unknown): HoyolabAccountResponse | null {
  if (!isRecord(value) || typeof value.ok !== 'boolean') return null;
  const account = cleanNullableString(value.account, 128);
  const accountName = cleanNullableString(value.account_name, 80);
  const pageMapId = cleanPageMapId(value.page_map_id);
  const diagnostic = cleanOptionalText(value.diagnostic, 500);
  const error = cleanOptionalText(value.error, 300);
  if (!account.ok || !accountName.ok || !pageMapId.ok || !diagnostic.ok || !error.ok) return null;
  if (!value.ok) {
    return {
      ok: false,
      account: null,
      account_name: null,
      page_map_id: pageMapId.value,
      ...(diagnostic.value ? { diagnostic: diagnostic.value } : {}),
      error: error.value ?? '계정 확인 실패',
    };
  }
  return {
    ok: true,
    account: account.value,
    account_name: accountName.value,
    page_map_id: pageMapId.value,
    ...(diagnostic.value ? { diagnostic: diagnostic.value } : {}),
  };
}

interface QueryHeader { pageMapId: number | null; diagnostic: string | undefined; error: string | undefined }
interface ParsedQueryPayload { markers: HoyolabMarker[]; collected: number[]; complete: boolean }
interface CleanIdentity { account: string | null; accountName: string | null }
interface WriteHeader {
  account: string | null;
  accountName: string | null;
  reason: string | undefined;
  error: string | undefined;
  pageSyncReason: string | undefined;
  pageSynced: boolean | undefined;
}
interface ParsedDetailFields {
  error: string | undefined;
  pointId: number | null;
  labelId: number | null;
  img: string | null;
  lastUpdate: string | null;
}

function parseQueryHeader(value: Record<string, unknown>): QueryHeader | null {
  const pageMapId = cleanPageMapId(value.page_map_id);
  const diagnostic = cleanOptionalText(value.account_diagnostic, 500);
  const error = cleanOptionalText(value.error, 300);
  if (!pageMapId.ok || !diagnostic.ok || !error.ok) return null;
  return { pageMapId: pageMapId.value, diagnostic: diagnostic.value, error: error.value };
}
function queryFailureResponse(header: QueryHeader): HoyolabQueryResponse {
  return {
    ok: false,
    markers: [],
    collected: [],
    complete: false,
    account: null,
    page_map_id: header.pageMapId,
    ...(header.diagnostic ? { account_diagnostic: header.diagnostic } : {}),
    error: header.error ?? 'HoYoLAB 조회 실패',
  };
}
function parseQueryPayload(value: Record<string, unknown>): ParsedQueryPayload | null {
  const markers = parseQueryMarkers(value.markers);
  const collected = parseCollectedIds(value.collected);
  if (!markers || !collected || typeof value.complete !== 'boolean') return null;
  return { markers, collected, complete: value.complete };
}
function parseIdentity(value: Record<string, unknown>): CleanIdentity | null {
  const account = cleanNullableString(value.account, 128);
  const accountName = cleanNullableString(value.account_name, 80);
  if (!account.ok || !accountName.ok) return null;
  return { account: account.value, accountName: accountName.value };
}
function parseWriteHeader(value: Record<string, unknown>): WriteHeader | null {
  const account = cleanNullableString(value.account, 128);
  const accountName = cleanNullableString(value.account_name, 80);
  const reason = cleanOptionalText(value.unverified_reason, 300);
  const error = cleanOptionalText(value.error, 300);
  const pageSyncReason = cleanOptionalText(value.page_sync_reason, 300);
  if (!account.ok || !accountName.ok || !reason.ok || !error.ok || !pageSyncReason.ok) return null;
  if (value.page_synced !== undefined && typeof value.page_synced !== 'boolean') return null;
  return {
    account: account.value,
    accountName: accountName.value,
    reason: reason.value,
    error: error.value,
    pageSyncReason: pageSyncReason.value,
    pageSynced: typeof value.page_synced === 'boolean' ? value.page_synced : undefined,
  };
}
function buildWriteResponse(value: Record<string, unknown>, header: WriteHeader, results: HoyolabWriteResultRow[] | undefined): HoyolabWriteResponse {
  return {
    ok: value.ok === true,
    verified: value.verified === true,
    ...(results ? { results } : {}),
    ...(header.pageSynced === undefined ? {} : { page_synced: header.pageSynced }),
    ...(header.pageSyncReason ? { page_sync_reason: header.pageSyncReason } : {}),
    account: header.account,
    account_name: header.accountName,
    ...(header.reason ? { unverified_reason: header.reason } : {}),
    ...(header.error ? { error: header.error } : {}),
  };
}
function parseDetailFields(value: Record<string, unknown>): ParsedDetailFields | null {
  const error = cleanOptionalText(value.error, 300);
  const pointId = parseOptionalPositiveInt(value.point_id);
  const labelId = parseOptionalPositiveInt(value.label_id);
  const img = cleanNullableString(value.img, 2048);
  const lastUpdate = cleanNullableString(value.last_update_time, 80);
  if (!error.ok || !pointId.ok || !labelId.ok || !img.ok || !lastUpdate.ok) return null;
  return {
    error: error.value,
    pointId: pointId.value,
    labelId: labelId.value,
    img: img.value,
    lastUpdate: lastUpdate.value,
  };
}

export function validateManagerQueryResponse(value: unknown): HoyolabQueryResponse | null {
  if (!isRecord(value) || typeof value.ok !== 'boolean') return null;
  const header = parseQueryHeader(value);
  if (!header) return null;
  if (!value.ok) return queryFailureResponse(header);
  const payload = parseQueryPayload(value);
  if (!payload) return null;
  const identity = parseIdentity(value);
  if (!identity) return null;
  if (value.markers_truncated !== undefined && typeof value.markers_truncated !== 'boolean') return null;
  return {
    ok: true,
    markers: payload.markers,
    collected: payload.collected,
    complete: payload.complete,
    account: identity.account,
    account_name: identity.accountName,
    page_map_id: header.pageMapId,
    ...(header.diagnostic ? { account_diagnostic: header.diagnostic } : {}),
    ...(value.markers_truncated === true ? { markers_truncated: true } : {}),
  };
}

export function validateManagerWriteResponse(value: unknown): HoyolabWriteResponse | null {
  if (!isRecord(value) || typeof value.ok !== 'boolean' || typeof value.verified !== 'boolean') return null;
  const header = parseWriteHeader(value);
  if (!header) return null;
  const parsedResults = parseWriteResults(value.results);
  if (!parsedResults.ok) return null;
  return buildWriteResponse(value, header, parsedResults.results);
}

export function validateManagerFocusResponse(value: unknown): HoyolabFocusResponse | null {
  if (!isRecord(value) || typeof value.ok !== 'boolean') return null;
  const error = cleanOptionalText(value.error, 300);
  if (!error.ok) return null;
  if (value.via !== undefined && value.via !== 'map' && value.via !== 'router') return null;
  return {
    ok: value.ok,
    ...(value.via === 'map' || value.via === 'router' ? { via: value.via } : {}),
    ...(error.value ? { error: error.value } : {}),
  };
}

export function validateManagerLabelsResponse(value: unknown): HoyolabLabelsResponse | null {
  if (!isRecord(value) || typeof value.ok !== 'boolean') return null;
  const pageMapId = cleanPageMapId(value.page_map_id);
  const error = cleanOptionalText(value.error, 300);
  if (!pageMapId.ok || !error.ok) return null;
  if (!value.ok) {
    return { ok: false, error: error.value ?? '지도 표시 항목 읽기 실패', labels: [], groups: [], page_map_id: pageMapId.value };
  }
  const labels = cleanLabelsRows(value.labels, MAX_MANAGER_LABELS);
  const groups = cleanLabelsRows(value.groups, MAX_MANAGER_GROUPS);
  if (!labels.ok || !groups.ok) return null;
  return { ok: true, labels: labels.rows, groups: groups.rows, page_map_id: pageMapId.value };
}

export function validateManagerLabelsWriteResponse(value: unknown): HoyolabLabelsWriteResponse | null {
  if (!isRecord(value) || typeof value.ok !== 'boolean') return null;
  const error = cleanOptionalText(value.error, 300);
  const pageMapId = cleanPageMapId(value.page_map_id);
  if (!error.ok || !pageMapId.ok) return null;
  const considered = cleanNonNegativeInteger(value.considered, 0);
  const changed = cleanNonNegativeInteger(value.changed, 0);
  if (considered === null || changed === null) return null;
  return {
    ok: value.ok,
    ...(value.ok ? {} : { error: error.value ?? '지도 표시 항목 적용 실패' }),
    considered,
    changed,
    page_map_id: pageMapId.value,
  };
}

export function validateManagerDetailResponse(value: unknown): HoyolabDetailResponse | null {
  if (!isRecord(value) || typeof value.ok !== 'boolean') return null;
  const fields = parseDetailFields(value);
  if (!fields) return null;
  if (value.ok) {
    if (fields.pointId === null) return null;
    if (typeof value.content !== 'string' || value.content.length > MAX_DETAIL_CONTENT_CHARS) return null;
    return {
      ok: true,
      point_id: fields.pointId,
      label_id: fields.labelId,
      content: value.content,
      img: fields.img,
      last_update_time: fields.lastUpdate,
    };
  }
  return {
    ok: false,
    ...(fields.pointId !== null ? { point_id: fields.pointId } : {}),
    ...(fields.labelId !== null ? { label_id: fields.labelId } : {}),
    content: '',
    img: null,
    error: fields.error ?? 'HoYoLAB 마커 상세를 읽지 못했습니다.',
  };
}

export function managerCallScript(method: HoyolabManagerMethod, ...args: unknown[]): string {
  const encoded = JSON.stringify(args);
  return `(() => { const a = window.__genshinOverlayHoyolabManager; if (!a || typeof a.${method} !== 'function') return null; return a.${method}(...${encoded}); })()`;
}

export function createHoyolabManagerTransport(caller: HoyolabManagerCaller): HoYoSyncTransport {
  const invoke = async <T>(
    method: HoyolabManagerMethod,
    args: unknown[],
    validate: (value: unknown) => T | null,
    fallback: (error: string) => T,
  ): Promise<T> => {
    if (!caller.isReady()) return fallback(HOYOLAB_MANAGER_NOT_READY_MESSAGE);
    try {
      const raw = await caller.execute(managerCallScript(method, ...args));
      if (raw === null || raw === undefined) return fallback(HOYOLAB_MANAGER_NOT_READY_MESSAGE);
      const validated = validate(raw);
      if (validated === null) return fallback(INVALID_RESPONSE_MESSAGE);
      return validated;
    } catch (error) {
      return fallback(`HoYoLAB 관리 창 호출 실패: ${String(error).slice(0, 200)}`);
    }
  };

  return {
    account: () => invoke(
      'account', [],
      validateManagerAccountResponse,
      (error) => ({ ok: false, account: null, account_name: null, page_map_id: null, error }),
    ),
    query: (input) => invoke(
      'query',
      [{
        mapId: input.mapId,
        bbox: input.bbox,
        labelIds: input.labelIds,
        floorId: null,
        includeMarkers: input.includeMarkers,
      }],
      validateManagerQueryResponse,
      (error) => ({ ok: false, markers: [], collected: [], complete: false, account: null, page_map_id: null, error }),
    ),
    write: (input) => invoke(
      'write',
      [{ mapId: input.mapId, ops: input.ops }],
      validateManagerWriteResponse,
      (error) => ({ ok: false, verified: false, account: null, account_name: null, error }),
    ),
    focus: (input) => invoke(
      'focus',
      [{ mapId: input.mapId, x: input.x, y: input.y }],
      validateManagerFocusResponse,
      (error) => ({ ok: false, error }),
    ),
    labels: () => invoke(
      'labels', [],
      validateManagerLabelsResponse,
      (error) => ({ ok: false, labels: [], groups: [], page_map_id: null, error }),
    ),
    labelsWrite: (filters) => invoke(
      'labelsWrite',
      [filters],
      validateManagerLabelsWriteResponse,
      (error) => ({ ok: false, considered: 0, changed: 0, page_map_id: null, error }),
    ),
    detail: (pointId) => invoke(
      'detail',
      [pointId],
      validateManagerDetailResponse,
      (error) => ({ ok: false, point_id: pointId, content: '', img: null, error }),
    ),
  };
}
