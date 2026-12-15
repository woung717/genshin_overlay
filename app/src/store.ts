import { create } from 'zustand';
import {emptyCaptureDiagnostics,type CaptureDiagnostics} from '../electron/capture-status';

export interface GameWindowEntry {
  title: string;
  process_name: string;
  pid: number;
  window_id?: string;
  visible: boolean;
  minimized: boolean;
  active?:boolean;
  content_rect: { x: number; y: number; width: number; height: number } | null;
}

export interface LabelMeta {
  label_id: number;
  name: string;
  parent_id: number;
  icon?: string;
  regions?: Array<{map_id:number;area_id:number;name:string}>;
}

export interface MarkerItem {
  map_id: number;
  point_id: number;
  label_id: number;
  atlas_x?:number; atlas_y?:number;
  x: number; // 오버레이 창 DIP 좌표
  y: number;
  collected: boolean;
  favorite: boolean;
}

export interface ProfileInfo { id: string; name: string; kind: 'local'|'sync'; account_id: string|null }

export interface MinimapCalibrationState {
  state: 'idle' | 'applied' | 'failed' | 'manual' | 'off';
  scale?: number | null;
  inliers?: number | null;
  score?: number | null;
  reason?: string | null;
  at?: number | null;
}

export interface MinimapState {
  enabled: boolean;
  /** 큰 지도 이미지로 배율·기준을 자동 보정할지. */
  auto: boolean;
  /** 표시 중 배율 변화/위치 오차를 주기 체커로 보정할지(기본 true). */
  dynamicScale?: boolean;
  /** 검증된 미니맵 장소 캐시로 lost 앵커를 복구할지. */
  placeCache?: boolean;
  /** 엔진 장소 캐시 진단(키프레임 수·조회/복구 횟수). */
  place_cache?: {
    entries: number;
    lookups: number;
    hits: number;
    restores: number;
    last_reason?: string;
    disk?: boolean;
  } | null;
  calibration?: MinimapCalibrationState | null;
  /** 미니맵 마커가 실제로 표시 중. */
  active: boolean;
  anchored: boolean;
  anchor_map_id: number | null;
  /** 앵커를 잡은 지하층. null/없음 = 지상. */
  anchor_floor?: number | null;
  /** 앵커를 화면 중심/플레이어 마커/자동 보정 중 무엇으로 잡았는지. */
  anchor_source?: 'player' | 'center' | 'manual' | 'auto' | 'place' | null;
  visible: boolean;
  lost: boolean;
  tracking: boolean;
  circle: { x: number; y: number; radius: number } | null;
  /** atlas px / 캡처 px */
  scale: number;
  dx: number;
  dy: number;
  /** 미니맵 모드에서 현재 그려지는 마커 수(0이면 배율/앵커 확인). */
  visible_markers?: number;
  /** 설정 창이 앞에 있어 게임 캡처 대신 마지막 포즈로 보정 중. */
  calibrating?: boolean;
  /** 큰 지도가 열려 있고 이번 세션의 앵커를 아직 인식하지 못함. */
  pending?: boolean;
  captured_at?: number;
}

export interface HoyolabMapState {
  enabled: boolean;
  open: boolean;
  visible: boolean;
  follow: boolean;
  manager_open: boolean;
  manager_visible: boolean;
  manager_ready: boolean;
  manager_loading: boolean;
  manager_error: string | null;
  opacity: number;
  account: string | null;
  account_name: string | null;
  session_source: 'manager' | null;
  page_ready: boolean;
  tracking: boolean;
  interaction: boolean;
  map_id: number | null;
  area_id: number | null;
  area_name: string | null;
  floor: number | null;
  last_center_at: number | null;
  last_error: string | null;
  bounds: { x: number; y: number; width: number; height: number } | null;
  size_max_width: number;
}

export interface AppState {
  capture: CaptureDiagnostics;
  profile: ProfileInfo | null;
  profiles: ProfileInfo[];
  profileEpoch: number;
  engine: { state: string; detail: string; started?: boolean; source?: string };
  map: { open: boolean; located: boolean; zoom: number | null; floor: number | null; map_id: number | null; captured_at?:number;marker_zoom_scale?:number };
  minimap: MinimapState;
  hoyolabMap: HoyolabMapState;
  sync: {
    state: string;
    account: string | null;
    account_name?: string | null;
    account_known: boolean;
    last_error: string | null;
    pending_writes: number;
    interval_missing: string | null;
    page_map_id?: number | null;
  };
  gameWindows: GameWindowEntry[];
  filters: Record<string, boolean>;
  labels: LabelMeta[];
  markers: MarkerItem[];
  collapsed: boolean;
  panel: { opacity: number; markerSize: number; hideCollected: boolean; regionFilters?:Record<string,boolean>; treeExpanded?:Record<string,boolean> };
  panelTab: 'markers' | 'settings';
  counts: { total: number; collected: number } | null;
  armed: boolean;
  /** 오버레이 클릭 수신 조합키 표시 이름(기본 Shift)과 상태 비트. */
  clickChord: string;
  chordMask: number;
  /** Windows DWM 히트테스트용 근투명 바탕을 켤지 여부. */
  receiving: boolean;
  /** 클릭 모드: 조합키 없이 마커·패널 클릭을 받는다. */
  clickMode: boolean;
  /** 네이티브 수식 키 상태 비트(입력 진단 표시용). */
  inputState: number;

  setEngine: (e: AppState['engine']) => void;
  setMap: (m: AppState['map']) => void;
  setMinimap: (m: AppState['minimap']) => void;
  setHoyolabMap: (m: AppState['hoyolabMap']) => void;
  setSync: (s: AppState['sync']) => void;
  setGameWindows: (w: GameWindowEntry[]) => void;
  setFilters: (f: Record<string, boolean>) => void;
  setLabels: (l: LabelMeta[]) => void;
  setMarkers: (m: MarkerItem[]) => void;
  setCollapsed: (v: boolean) => void;
  setPanel: (p: AppState['panel']) => void;
  setPanelTab: (t: AppState['panelTab']) => void;
  setArmed: (v: boolean) => void;
  setClickChord: (label: string, mask: number) => void;
  setReceiving: (v: boolean) => void;
  setClickMode: (v: boolean) => void;
  setInputState: (v: number) => void;
}

export const useApp = create<AppState>((set) => ({
  capture:emptyCaptureDiagnostics(),
  profile: null, profiles: [], profileEpoch: 0,
  engine: { state: 'idle', detail: '' },
  map: { open: false, located: false, zoom: null, floor: null, map_id: null },
  minimap: { enabled: true, auto: true, calibration: { state: 'idle' }, active: false, anchored: false, anchor_map_id: null, anchor_floor: null, anchor_source: null, visible: false, lost: false, tracking: false, circle: null, scale: 1, dx: 0, dy: 0, visible_markers: 0, calibrating: false, pending: false },
  hoyolabMap: { enabled: false, open: false, visible: false, follow: true, manager_open: false, manager_visible: false, manager_ready: false, manager_loading: false, manager_error: null, opacity: 0.8, account: null, account_name: null, session_source: null, page_ready: false, tracking: false, interaction: false, map_id: null, area_id: null, area_name: null, floor: null, last_center_at: null, last_error: null, bounds: null, size_max_width: 720 },
  sync: { state: 'disconnected', account: null, account_name: null, account_known: false, last_error: null, pending_writes: 0, interval_missing: null, page_map_id: null },
  gameWindows: [],
  filters: {},
  labels: [],
  markers: [],
  collapsed: false,
  panel: { opacity: 0.9, markerSize: 1.0, hideCollected: false },
  panelTab: 'markers' as 'markers' | 'settings',
  counts: null,
  armed: false,
  clickChord: 'Shift',
  chordMask: 2,
  receiving: false,
  clickMode: false,
  inputState: 0,

  setEngine: (e) => set({ engine: e }),
  setMap: (m) => set({ map: m }),
  setMinimap: (m) => set({ minimap: m }),
  setHoyolabMap: (m) => set({ hoyolabMap: m }),
  setSync: (s) => set({ sync: s }),
  setGameWindows: (w) => set({ gameWindows: w }),
  setFilters: (f) => set({ filters: f }),
  setLabels: (l) => set({ labels: l }),
  setMarkers: (m) => set({ markers: m }),
  setCollapsed: (v) => set({ collapsed: v }),
  setPanel: (p) => set({ panel: p }),
  setPanelTab: (t) => set({ panelTab: t }),
  setArmed: (v) => set({ armed: v }),
  setClickChord: (clickChord, chordMask) => set({ clickChord, chordMask }),
  setReceiving: (v) => set({ receiving: v }),
  setClickMode: (v) => set({ clickMode: v }),
  setInputState: (v) => set({ inputState: v }),
}));
