// 앱 ↔ 확장 ↔ 페이지 사이에서 공유하는 v=1 메시지 스키마.
// MAIN world에서 온 값은 신뢰하지 않는다. 여기서 검증한 필드만 Native Host로 넘긴다.

export const V = 1 as const;
export const NM_HOST = 'app.genshinoverlay.overlay';
export const MAP_URL_PATTERN = 'https://act.hoyolab.com/ys/app/interactive-map/*';
export const MAP_ORIGIN = 'https://act.hoyolab.com';

/** 앱 → 확장 생존 확인. Service Worker는 받은 seq를 그대로 담아 pong을 돌려준다. */
export const BRIDGE_PING = 'bridge.ping' as const;
export const BRIDGE_PONG = 'bridge.pong' as const;
export const HEARTBEAT_INTERVAL_MS = 5000;
export const HEARTBEAT_TIMEOUT_MS = 15000;

export type RequestType = 'hoyolab.query' | 'hoyolab.write' | 'hoyolab.account' | 'hoyolab.focus' | 'hoyolab.labels' | 'hoyolab.labels_write' | 'hoyolab.detail';
export type ResponseType = 'hoyolab.query_response' | 'hoyolab.write_response' | 'hoyolab.account_response' | 'hoyolab.focus_response' | 'hoyolab.labels_response' | 'hoyolab.labels_write_response' | 'hoyolab.detail_response';

export interface BBox { x0: number; y0: number; x1: number; y1: number }

export interface AccountInfo { account: string; account_name: string | null }

export interface HoyolabRequest {
  v: typeof V;
  type: RequestType;
  query_id?: string;
  request_id?: string;
  map_id?: number;
  bbox?: BBox | null;
  label_ids?: number[] | null;
  floor_id?: number | null;
  include_markers?: boolean;
  reason?: string;
  ops?: Array<{ point_id: number; action: 'mark' | 'unmark' }>;
  /** 지도 표시 항목 적용(hoyolab.labels_write): label_id별 표시 여부. */
  filters?: Array<{ label_id: number; visible: boolean }>;
  x?: number;
  y?: number;
  /** 마커 말풍선 상세(hoyolab.detail): 공식 포인트 ID. */
  point_id?: number;
  nonce: string;
  [key: string]: unknown;
}

const REQUEST_TYPES = new Set<RequestType>(['hoyolab.query', 'hoyolab.write', 'hoyolab.account', 'hoyolab.focus', 'hoyolab.labels', 'hoyolab.labels_write', 'hoyolab.detail']);
const RESPONSE_TYPES = new Set<ResponseType>(['hoyolab.query_response', 'hoyolab.write_response', 'hoyolab.account_response', 'hoyolab.focus_response', 'hoyolab.labels_response', 'hoyolab.labels_write_response', 'hoyolab.detail_response']);

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function requestId(msg: HoyolabRequest): string | null {
  const id = msg.type === 'hoyolab.write' || msg.type === 'hoyolab.focus' || msg.type === 'hoyolab.labels_write' ? msg.request_id : msg.query_id;
  return typeof id === 'string' && id.length > 0 && id.length <= 128 ? id : null;
}

export function isResponseType(value: unknown): value is ResponseType {
  return typeof value === 'string' && RESPONSE_TYPES.has(value as ResponseType);
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function validBBox(value: unknown): value is BBox {
  if (!isRecord(value)) return false;
  return finite(value.x0) && finite(value.y0) && finite(value.x1) && finite(value.y1)
    && value.x1 >= value.x0 && value.y1 >= value.y0;
}

function validOps(value: unknown): value is Array<{ point_id: number; action: 'mark' | 'unmark' }> {
  return Array.isArray(value) && value.length > 0 && value.length <= 100 && value.every((op) => {
    if (!isRecord(op)) return false;
    return Number.isSafeInteger(op.point_id) && Number(op.point_id) > 0
      && (op.action === 'mark' || op.action === 'unmark');
  });
}

/** 지도 표시 항목 행(label_id + visible). 요청 2000행, 응답 4000행까지 받는다. */
function validLabelRows(value: unknown, max: number): value is Array<{ label_id: number; visible: boolean }> {
  return Array.isArray(value) && value.length > 0 && value.length <= max && value.every((row) => {
    if (!isRecord(row)) return false;
    return Number.isSafeInteger(row.label_id) && Number(row.label_id) > 0 && typeof row.visible === 'boolean';
  });
}

/** Native Host에서 받은 명령을 페이지에 전달하기 전에 검증한다. */
export function validateRequest(value: unknown): { ok: true; value: HoyolabRequest } | { ok: false; error: string } {
  if (!isRecord(value)) return { ok: false, error: '메시지가 객체가 아님' };
  if (value.v !== V) return { ok: false, error: '지원하지 않는 프로토콜 버전' };
  if (typeof value.type !== 'string' || !REQUEST_TYPES.has(value.type as RequestType)) {
    return { ok: false, error: '지원하지 않는 요청 종류' };
  }
  if (typeof value.nonce !== 'string' || value.nonce.length < 8 || value.nonce.length > 128) {
    return { ok: false, error: 'nonce 누락 또는 형식 오류' };
  }
  const msg = value as unknown as HoyolabRequest;
  if (!requestId(msg)) return { ok: false, error: '요청 ID 누락 또는 형식 오류' };

  if (msg.type === 'hoyolab.query') {
    if (!Number.isSafeInteger(msg.map_id) || Number(msg.map_id) <= 0) return { ok: false, error: 'map_id 오류' };
    if (msg.bbox !== undefined && msg.bbox !== null && !validBBox(msg.bbox)) return { ok: false, error: 'bbox 오류' };
    if (msg.label_ids !== undefined && msg.label_ids !== null
      && (!Array.isArray(msg.label_ids) || !msg.label_ids.every((id) => Number.isSafeInteger(id) && id > 0))) {
      return { ok: false, error: 'label_ids 오류' };
    }
    if (msg.floor_id !== undefined && msg.floor_id !== null && (!Number.isSafeInteger(msg.floor_id) || Number(msg.floor_id) <= 0)) {
      return { ok: false, error: 'floor_id 오류' };
    }
  }
  if (msg.type === 'hoyolab.write') {
    if (!Number.isSafeInteger(msg.map_id) || Number(msg.map_id) <= 0) return { ok: false, error: 'map_id 오류' };
    if (!validOps(msg.ops)) return { ok: false, error: '쓰기 작업 형식 오류' };
  }
  if (msg.type === 'hoyolab.focus') {
    if (!Number.isSafeInteger(msg.map_id) || Number(msg.map_id) <= 0) return { ok: false, error: 'map_id 오류' };
    if (!finite(msg.x) || !finite(msg.y)) return { ok: false, error: '지도 중심 좌표 오류' };
  }
  if (msg.type === 'hoyolab.labels_write') {
    if (!validLabelRows(msg.filters, 2000)) return { ok: false, error: '표시 항목 형식 오류' };
  }
  if (msg.type === 'hoyolab.detail') {
    if (!Number.isSafeInteger(msg.point_id) || Number(msg.point_id) <= 0) return { ok: false, error: 'point_id 오류' };
  }
  return { ok: true, value: msg };
}

/** page_adapter 응답을 Native Host로 보내기 전에 최소 필드만 확인한다. */
export function validateResponse(value: unknown, expected: ResponseType, id: string): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  if (value.v !== V || value.type !== expected) return false;
  if (expected === 'hoyolab.write_response' || expected === 'hoyolab.focus_response' || expected === 'hoyolab.labels_write_response') {
    if (value.request_id !== id) return false;
  } else if (value.query_id !== id) {
    return false;
  }
  if (value.page_map_id !== undefined && value.page_map_id !== null
    && (!Number.isSafeInteger(value.page_map_id) || Number(value.page_map_id) <= 0)) {
    return false;
  }
  if (expected === 'hoyolab.query_response') {
    if (typeof value.ok !== 'boolean') return false;
    if (value.ok) {
      if (!Array.isArray(value.markers) || !Array.isArray(value.collected)) return false;
      if (typeof value.complete !== 'boolean') return false;
      if (!value.markers.every((marker) => {
        if (!isRecord(marker)) return false;
        return Number.isSafeInteger(marker.point_id) && Number(marker.point_id) > 0
          && Number.isSafeInteger(marker.label_id) && Number(marker.label_id) > 0
          && Number.isSafeInteger(marker.area_id)
          && finite(marker.x) && finite(marker.y)
          // floor_id=0은 표면(층 없음)을 뜻한다. 어댑터는 null로 정규화하지만
          // 이미 열린 페이지가 0을 보내는 경우도 응답 전체를 버리지 않는다.
          && (marker.floor_id === null || (Number.isSafeInteger(marker.floor_id) && Number(marker.floor_id) >= 0));
      })) return false;
      if (!value.collected.every((id) => Number.isSafeInteger(id) && Number(id) > 0)) return false;
      if (value.account !== null && value.account !== undefined && typeof value.account !== 'string') return false;
      if (value.account_name !== null && value.account_name !== undefined && typeof value.account_name !== 'string') return false;
    }
  } else if (expected === 'hoyolab.write_response') {
    if (typeof value.ok !== 'boolean' || typeof value.verified !== 'boolean') return false;
    if (value.results !== undefined && (!Array.isArray(value.results) || !value.results.every((row) => {
      if (!isRecord(row)) return false;
      return Number.isSafeInteger(row.point_id) && Number(row.point_id) > 0
        && (row.action === 'mark' || row.action === 'unmark') && typeof row.ok === 'boolean';
    }))) return false;
    if (value.page_synced !== undefined && typeof value.page_synced !== 'boolean') return false;
    if (value.page_sync_reason !== undefined && typeof value.page_sync_reason !== 'string') return false;
    if (value.account !== null && value.account !== undefined && typeof value.account !== 'string') return false;
  } else if (expected === 'hoyolab.focus_response') {
    if (typeof value.ok !== 'boolean') return false;
    if (value.error !== undefined && typeof value.error !== 'string') return false;
    if (value.via !== undefined && value.via !== 'map' && value.via !== 'router') return false;
  } else if (expected === 'hoyolab.labels_response') {
    if (typeof value.ok !== 'boolean') return false;
    if (value.error !== undefined && typeof value.error !== 'string') return false;
    if (value.ok) {
      if (value.labels !== undefined) {
        if (!validLabelRows(value.labels, 4000)) return false;
        if (!(value.labels as Array<{ name?: unknown }>).every((row) => row.name === undefined || row.name === null || typeof row.name === 'string')) return false;
      }
      if (value.groups !== undefined) {
        if (!validLabelRows(value.groups, 2000)) return false;
        if (!(value.groups as Array<{ name?: unknown }>).every((row) => row.name === undefined || row.name === null || typeof row.name === 'string')) return false;
      }
    }
  } else if (expected === 'hoyolab.labels_write_response') {
    if (typeof value.ok !== 'boolean') return false;
    if (value.error !== undefined && typeof value.error !== 'string') return false;
    if (value.considered !== undefined && (!Number.isSafeInteger(value.considered) || Number(value.considered) < 0)) return false;
    if (value.changed !== undefined && (!Number.isSafeInteger(value.changed) || Number(value.changed) < 0)) return false;
  } else if (expected === 'hoyolab.detail_response') {
    if (typeof value.ok !== 'boolean') return false;
    if (value.error !== undefined && typeof value.error !== 'string') return false;
    if (value.ok && (!Number.isSafeInteger(value.point_id) || Number(value.point_id) <= 0)) return false;
    if (value.label_id !== null && value.label_id !== undefined
      && (!Number.isSafeInteger(value.label_id) || Number(value.label_id) <= 0)) return false;
    if (value.content !== undefined && (typeof value.content !== 'string' || value.content.length > 20000)) return false;
    if (value.img !== null && value.img !== undefined
      && (typeof value.img !== 'string' || value.img.length > 2048)) return false;
    if (value.last_update_time !== null && value.last_update_time !== undefined
      && (typeof value.last_update_time !== 'string' || value.last_update_time.length > 80)) return false;
  } else if (typeof value.ok !== 'boolean') {
    return false;
  } else if (value.account !== null && value.account !== undefined && typeof value.account !== 'string') {
    return false;
  }
  return true;
}

/** 페이지 훅이 보낸 비요청 표시 선택 변경 이벤트를 검증한다(요청 ID 없음). */
export function validateLabelsChanged(value: unknown): {
  labels: Array<{ label_id: number; visible: boolean; name?: string | null }>;
  groups?: Array<{ label_id: number; visible: boolean; name?: string | null }>;
  page_map_id: number | null;
  baseline?: boolean;
} | null {
  if (!isRecord(value) || value.v !== V || value.type !== 'hoyolab.labels_changed') return null;
  if (!validLabelRows(value.labels, 4000)) return null;
  const cleanRows = (rows: Array<{ label_id: number; visible: boolean }>) => rows.map((row) => {
    const raw = row as { label_id: number; visible: boolean; name?: unknown };
    if (raw.name !== undefined && raw.name !== null && typeof raw.name !== 'string') return null;
    return {
      label_id: row.label_id,
      visible: row.visible,
      ...(typeof raw.name === 'string' ? { name: raw.name.slice(0, 80) } : raw.name === null ? { name: null } : {}),
    };
  });
  const labels = cleanRows(value.labels as Array<{ label_id: number; visible: boolean }>);
  if (labels.some((row) => row === null)) return null;
  let groups: Array<{ label_id: number; visible: boolean; name?: string | null }> | undefined;
  if (value.groups !== undefined) {
    if (!validLabelRows(value.groups, 2000)) return null;
    const cleaned = cleanRows(value.groups as Array<{ label_id: number; visible: boolean }>);
    if (cleaned.some((row) => row === null)) return null;
    groups = cleaned as Array<{ label_id: number; visible: boolean; name?: string | null }>;
  }
  const pageMapId = value.page_map_id;
  if (pageMapId !== undefined && pageMapId !== null && (!Number.isSafeInteger(pageMapId) || Number(pageMapId) <= 0)) return null;
  return {
    labels: labels as Array<{ label_id: number; visible: boolean; name?: string | null }>,
    ...(groups ? { groups } : {}),
    page_map_id: pageMapId === null || pageMapId === undefined ? null : Number(pageMapId),
    ...(value.baseline === true ? { baseline: true } : {}),
  };
}

export function responseTypeFor(type: RequestType): ResponseType {
  if (type === 'hoyolab.query') return 'hoyolab.query_response';
  if (type === 'hoyolab.write') return 'hoyolab.write_response';
  if (type === 'hoyolab.focus') return 'hoyolab.focus_response';
  if (type === 'hoyolab.labels') return 'hoyolab.labels_response';
  if (type === 'hoyolab.labels_write') return 'hoyolab.labels_write_response';
  if (type === 'hoyolab.detail') return 'hoyolab.detail_response';
  return 'hoyolab.account_response';
}

export function idKeyFor(type: RequestType): 'query_id' | 'request_id' {
  return type === 'hoyolab.write' || type === 'hoyolab.focus' || type === 'hoyolab.labels_write' ? 'request_id' : 'query_id';
}

/** page_adapter가 요청에 되돌려 보내는 nonce. Native Host 명령의 nonce와 별개다. */
export function bridgeToken(value: unknown): string | null {
  if (!isRecord(value)) return null;
  const token = value.genshin_overlay_bridge_token;
  return typeof token === 'string' && token.length >= 8 && token.length <= 128 ? token : null;
}

/** communityInit.getUserInfo의 여러 버전 응답에서 안정적인 계정 ID만 꺼낸다. */
export function extractAccount(payload: unknown): AccountInfo | null {
  if (!isRecord(payload)) return null;
  const candidates: unknown[] = [];
  if (isRecord(payload.user_info)) candidates.push(payload.user_info);
  if (isRecord(payload.data)) {
    candidates.push(payload.data);
    if (isRecord(payload.data.user_info)) candidates.push(payload.data.user_info);
  }
  if (isRecord(payload.data) && isRecord((payload.data as Record<string, unknown>).user)) {
    candidates.push((payload.data as Record<string, unknown>).user);
  }
  candidates.push(payload);
  for (const item of candidates) {
    if (!isRecord(item)) continue;
    const raw = item.uid ?? item.id ?? item.account_id;
    if (typeof raw !== 'string' && typeof raw !== 'number') continue;
    const account = String(raw).trim();
    if (!account || account.length > 128 || account === '0') continue;
    const nickname = typeof item.nickname === 'string' ? item.nickname.slice(0, 80) : null;
    return { account, account_name: nickname };
  }
  return null;
}
