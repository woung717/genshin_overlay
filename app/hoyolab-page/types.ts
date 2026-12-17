// HoYoLAB 관리 창 페이지 어댑터에서 공유하는 타입 정의.

export interface PointEntry {
  id: number;
  label_id: number;
  area_id: number;
  x_pos: number;
  y_pos: number;
  point_group?: { group_id: number; floor_id: number } | null;
}

export interface LabelNode {
  id: number;
  name: string;
  children?: LabelNode[];
}

export interface Account {
  account: string;
  account_name: string | null;
}

export interface LeafletMap {
  setView(center: [number, number], zoom?: number, options?: { animate?: boolean }): unknown;
  getZoom(): number;
  closePopup?: () => void;
}

export interface MarkedRecord {
  point_id: number;
  label_id: number | null;
  id: number | null;
}

export interface MarkedPointState {
  point_id: number;
  label_id?: number;
  id?: number;
}

export interface VueMarker {
  marked?: boolean;
  options?: { opacity?: number; state?: string };
  setMarkedState(state: 'marked' | 'default', value?: unknown): void;
  closePopup?: () => void;
  isPopupOpen?: () => boolean;
}

/** 사이트 마커 종류 패널의 라벨 노드. 체크 상태는 leaf의 layerVisible다. */
export interface FilterLayerNode {
  id?: number;
  name?: unknown;
  parent_id?: number;
  point_count?: number;
  layerVisible?: boolean;
  children?: FilterLayerNode[];
}

export interface VueLike {
  map?: LeafletMap;
  currentMapId?: number;
  markerList?: Array<{ id?: number; label_id?: number; marker?: VueMarker }>;
  ciLayer?: { throttleReset?: () => void };
  refreshMarkStatus?: () => void;
  $store?: {
    state?: { markPointList?: MarkedPointState[] };
    commit?: (type: string, payload: unknown) => void;
    subscribe?: (fn: (mutation: { type?: string }, state: { markPointList?: MarkedPointState[] }) => void) => unknown;
  };
  $gemit?: (event: string, payload?: unknown) => void;
  $route?: { params?: Record<string, string> };
  $children?: VueLike[];
  $router?: {
    currentRoute?: { params?: Record<string, string>; query?: Record<string, unknown> };
    replace(location: unknown): unknown;
  };
  /** 마커 종류 패널(filterPanel): 현재 지도의 라벨 트리와 표시 토글. */
  filteredMarkerTypesData?: FilterLayerNode[];
  toggleLayer?: (node: FilterLayerNode, visible?: boolean) => unknown;
  toggleLayerById?: (id: number, visible?: boolean) => unknown;
  toggleLayerWithoutChangingQuery?: (node: FilterLayerNode, visible?: boolean, flag?: unknown) => unknown;
  $el?: Element;
}

export interface PointCache {
  points: PointEntry[];
  labels: Map<number, string>;
  complete: boolean;
  at: number;
}

export interface MarkedCache {
  records: MarkedRecord[];
  at: number;
}

/** 마커 말풍선 상세. 이미지 URL과 설명은 사이트 팝업과 같은 공개 상세 API에서 읽는다. */
export interface PointDetail {
  point_id: number;
  label_id: number | null;
  content: string;
  img: string | null;
  last_update_time: string | null;
}

export interface FilterLabelSnapshot {
  labels: Array<{ label_id: number; visible: boolean; name: string | null }>;
  groups: Array<{ label_id: number; visible: boolean; name: string | null }>;
}

export interface MarkedChange {
  point_id: number;
  marked: boolean;
  id?: number;
  label_id?: number;
}

export interface PageSyncResult {
  ok: boolean;
  reason?: string;
  markers?: number;
}
