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

export const HOYOLAB_MANAGER_NOT_READY_MESSAGE =
  'HoYoLAB 관리 창이 준비되지 않았습니다. 설정 창에서 HoYoLAB 관리 창을 열고 로그인해 주세요.';

const INVALID_RESPONSE_MESSAGE = 'HoYoLAB 관리 창 응답 형식 오류';

export type HoyolabManagerMethod = 'account' | 'query' | 'write' | 'focus' | 'labels' | 'labelsWrite' | 'detail';

export interface HoyolabManagerCaller {
  isReady(): boolean;
  execute(script: string): Promise<unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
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

export function validateManagerQueryResponse(value: unknown): HoyolabQueryResponse | null {
  if (!isRecord(value) || typeof value.ok !== 'boolean') return null;
  const pageMapId = cleanPageMapId(value.page_map_id);
  const diagnostic = cleanOptionalText(value.account_diagnostic, 500);
  const error = cleanOptionalText(value.error, 300);
  if (!pageMapId.ok || !diagnostic.ok || !error.ok) return null;
  if (!value.ok) {
    return {
      ok: false,
      markers: [],
      collected: [],
      complete: false,
      account: null,
      page_map_id: pageMapId.value,
      ...(diagnostic.value ? { account_diagnostic: diagnostic.value } : {}),
      error: error.value ?? 'HoYoLAB 조회 실패',
    };
  }
  if (!Array.isArray(value.markers) || value.markers.length > 20000) return null;
  if (!Array.isArray(value.collected) || value.collected.length > 200000) return null;
  if (typeof value.complete !== 'boolean') return null;
  const account = cleanNullableString(value.account, 128);
  const accountName = cleanNullableString(value.account_name, 80);
  if (!account.ok || !accountName.ok) return null;
  const markers: HoyolabMarker[] = [];
  for (const item of value.markers) {
    if (!isRecord(item)) return null;
    if (!positiveInt(item.point_id) || !positiveInt(item.label_id) || !positiveInt(item.area_id)) return null;
    if (!finite(item.x) || !finite(item.y)) return null;
    if (item.floor_id !== null && !(typeof item.floor_id === 'number' && Number.isSafeInteger(item.floor_id) && item.floor_id >= 0)) return null;
    markers.push({
      point_id: item.point_id,
      label_id: item.label_id,
      x: item.x,
      y: item.y,
      floor_id: typeof item.floor_id === 'number' && item.floor_id > 0 ? item.floor_id : null,
      area_id: item.area_id,
    });
  }
  for (const id of value.collected) {
    if (!positiveInt(id)) return null;
  }
  if (value.markers_truncated !== undefined && typeof value.markers_truncated !== 'boolean') return null;
  return {
    ok: true,
    markers,
    collected: value.collected as number[],
    complete: value.complete,
    account: account.value,
    account_name: accountName.value,
    page_map_id: pageMapId.value,
    ...(diagnostic.value ? { account_diagnostic: diagnostic.value } : {}),
    ...(value.markers_truncated === true ? { markers_truncated: true } : {}),
  };
}

export function validateManagerWriteResponse(value: unknown): HoyolabWriteResponse | null {
  if (!isRecord(value) || typeof value.ok !== 'boolean' || typeof value.verified !== 'boolean') return null;
  const account = cleanNullableString(value.account, 128);
  const accountName = cleanNullableString(value.account_name, 80);
  const reason = cleanOptionalText(value.unverified_reason, 300);
  const error = cleanOptionalText(value.error, 300);
  const pageSyncReason = cleanOptionalText(value.page_sync_reason, 300);
  if (!account.ok || !accountName.ok || !reason.ok || !error.ok || !pageSyncReason.ok) return null;
  if (value.page_synced !== undefined && typeof value.page_synced !== 'boolean') return null;
  let results: HoyolabWriteResultRow[] | undefined;
  if (value.results !== undefined) {
    if (!Array.isArray(value.results) || value.results.length > 100) return null;
    results = [];
    for (const row of value.results) {
      if (!isRecord(row) || !positiveInt(row.point_id)) return null;
      if (row.action !== 'mark' && row.action !== 'unmark') return null;
      if (typeof row.ok !== 'boolean') return null;
      if (row.record_id !== undefined && !positiveInt(row.record_id)) return null;
      if (row.label_id !== undefined && !positiveInt(row.label_id)) return null;
      results.push({
        point_id: row.point_id,
        action: row.action,
        ok: row.ok,
        ...(row.record_id !== undefined ? { record_id: row.record_id } : {}),
        ...(row.label_id !== undefined ? { label_id: row.label_id } : {}),
      });
    }
  }
  return {
    ok: value.ok,
    verified: value.verified,
    ...(results ? { results } : {}),
    ...(typeof value.page_synced === 'boolean' ? { page_synced: value.page_synced } : {}),
    ...(pageSyncReason.value ? { page_sync_reason: pageSyncReason.value } : {}),
    account: account.value,
    account_name: accountName.value,
    ...(reason.value ? { unverified_reason: reason.value } : {}),
    ...(error.value ? { error: error.value } : {}),
  };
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
  const labels = cleanLabelsRows(value.labels, 4000);
  const groups = cleanLabelsRows(value.groups, 2000);
  if (!labels.ok || !groups.ok) return null;
  return { ok: true, labels: labels.rows, groups: groups.rows, page_map_id: pageMapId.value };
}

export function validateManagerLabelsWriteResponse(value: unknown): HoyolabLabelsWriteResponse | null {
  if (!isRecord(value) || typeof value.ok !== 'boolean') return null;
  const error = cleanOptionalText(value.error, 300);
  const pageMapId = cleanPageMapId(value.page_map_id);
  if (!error.ok || !pageMapId.ok) return null;
  const considered = value.considered === undefined ? 0 : value.considered;
  const changed = value.changed === undefined ? 0 : value.changed;
  if (typeof considered !== 'number' || !Number.isSafeInteger(considered) || considered < 0) return null;
  if (typeof changed !== 'number' || !Number.isSafeInteger(changed) || changed < 0) return null;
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
  const error = cleanOptionalText(value.error, 300);
  const pointId = value.point_id === undefined ? null : (positiveInt(value.point_id) ? value.point_id : NaN);
  const labelId = value.label_id === undefined || value.label_id === null
    ? null
    : (positiveInt(value.label_id) ? value.label_id : NaN);
  const img = cleanNullableString(value.img, 2048);
  const lastUpdate = cleanNullableString(value.last_update_time, 80);
  if (!error.ok || Number.isNaN(pointId) || Number.isNaN(labelId) || !img.ok || !lastUpdate.ok) return null;
  if (value.ok) {
    if (pointId === null) return null;
    if (typeof value.content !== 'string' || value.content.length > 20000) return null;
    return {
      ok: true,
      point_id: pointId,
      label_id: labelId,
      content: value.content,
      img: img.value,
      last_update_time: lastUpdate.value,
    };
  }
  return {
    ok: false,
    ...(pointId !== null ? { point_id: pointId } : {}),
    ...(labelId !== null ? { label_id: labelId } : {}),
    content: '',
    img: null,
    error: error.value ?? 'HoYoLAB 마커 상세를 읽지 못했습니다.',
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
