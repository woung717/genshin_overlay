// HoYoLAB 동기화 응답·트랜스포트 계약 타입.
export const SYNC_STATES = ['disconnected', 'reading', 'ready', 'writing', 'error', 'account_unknown'] as const;
export type SyncState = typeof SYNC_STATES[number];

export interface SyncStatus {
  state: SyncState;
  account: string | null;
  account_name: string | null;
  account_known: boolean;
  last_error: string | null;
  pending_writes: number;
  interval_missing: string | null; // 원격 조회 범위·ttl이 확인되지 않은 이유 표시
  page_map_id: number | null; // HoYoLAB 관리 창이 현재 보고 있는 지도
}

export interface HoyolabMarker {
  point_id: number;
  label_id: number;
  x: number;
  y: number;
  floor_id: number | null;
  area_id: number;
}

export interface HoyolabQueryResponse {
  ok: boolean;
  markers?: HoyolabMarker[];
  collected?: number[];
  complete?: boolean;
  account?: string | null;
  account_name?: string | null;
  page_map_id?: number | null;
  account_diagnostic?: string;
  markers_truncated?: boolean;
  error?: string;
}

export interface HoyolabWriteResultRow {
  point_id: number;
  action: 'mark' | 'unmark';
  ok: boolean;
  /** mark로 확인된 경우 페이지 표시 상태 동기화에 쓸 기록 ID·라벨 ID. */
  record_id?: number;
  label_id?: number;
}

export interface HoyolabWriteResponse {
  ok: boolean;
  verified: boolean;
  results?: HoyolabWriteResultRow[];
  page_synced?: boolean;
  page_sync_reason?: string;
  account?: string | null;
  account_name?: string | null;
  unverified_reason?: string;
  error?: string;
}

export interface HoyolabAccountResponse {
  ok: boolean;
  account?: string | null;
  account_name?: string | null;
  page_map_id?: number | null;
  diagnostic?: string;
  error?: string;
}

export interface HoyolabFocusResponse {
  ok: boolean;
  via?: 'map' | 'router';
  error?: string;
}

export interface HoyolabLabelsRow {
  label_id: number;
  visible: boolean;
  name?: string | null;
}

export interface HoyolabLabelsResponse {
  ok: boolean;
  labels?: HoyolabLabelsRow[];
  groups?: HoyolabLabelsRow[];
  page_map_id?: number | null;
  error?: string;
}

export interface HoyolabLabelsWriteResponse {
  ok: boolean;
  considered?: number;
  changed?: number;
  page_map_id?: number | null;
  error?: string;
}

export interface HoyolabDetailResponse {
  ok: boolean;
  point_id?: number;
  label_id?: number | null;
  content?: string;
  img?: string | null;
  last_update_time?: string | null;
  error?: string;
}

/** 관리 창 페이지 어댑터와 메인 프로세스 사이의 직접 호출 계약. */
export interface HoYoSyncTransport {
  account(): Promise<HoyolabAccountResponse | null>;
  query(input: {
    mapId: number;
    bbox: { x0: number; y0: number; x1: number; y1: number } | null;
    labelIds: number[] | null;
    includeMarkers: boolean;
  }): Promise<HoyolabQueryResponse | null>;
  write(input: {
    mapId: number;
    ops: Array<{ point_id: number; action: 'mark' | 'unmark' }>;
  }): Promise<HoyolabWriteResponse | null>;
  focus(input: { mapId: number; x: number; y: number }): Promise<HoyolabFocusResponse | null>;
  labels(): Promise<HoyolabLabelsResponse | null>;
  labelsWrite(filters: Array<{ label_id: number; visible: boolean }>): Promise<HoyolabLabelsWriteResponse | null>;
  detail(pointId: number): Promise<HoyolabDetailResponse | null>;
}
