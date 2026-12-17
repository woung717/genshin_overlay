// main 프로세스 공유 타입 정의.
import type { MinimapCircle } from './map/minimap/types';
import type { MapIconKind } from './map/map-calibration';

export type UpdateApplyResult = { ok: boolean; error?: string };

export type HoyolabManagerReadyResult = { ok: boolean; error?: string };

export type HoyolabAccountRefreshResult = { ok: boolean; account?: string; name?: string | null; error?: string; retcode?: number };

export type HoyolabInteractionResult = { ok: boolean; interaction: boolean; error?: string };

export type HoyolabMarkedApplyResult = { ok: boolean; reason?: string };

export type HoyolabAreaResult = { ok: boolean; changed?: boolean; paused?: boolean; reason?: string; area?: { id?: unknown; name?: unknown; map_id?: unknown } };

export type HoyolabCenterResult = { ok: boolean; via?: 'map' | 'router'; paused?: boolean; reason?: string };

export type HoyolabMapCenterResult = { ok: boolean; skipped?: boolean; paused?: boolean; reason?: string };

export type RemoteSnapshotResult = { ok: true; mapId: number; account: string; collected: number[] } | { ok: false; error: string };

export type MarkerIpcResult = { ok: boolean; reason?: string; mutated?: string } | null;

export type MarkerIpcControlResult = { ok: boolean; reason?: string } | null;

export interface PressInit { ctrlKey: boolean; shiftKey: boolean; altKey?: boolean; button: number; buttons: number }

export interface WheelMods { ctrlKey: boolean; shiftKey: boolean; altKey: boolean; metaKey: boolean }

export interface EngineProcessHandle {
  client: import('./support/engine-client').EngineClient;
  child: import('node:child_process').ChildProcess;
}

// 파이썬 엔진 루프백 포트
// ── GitHub Release 기반 업데이트 상태 ──
export interface UpdateDownloadState { phase: 'idle' | 'downloading' | 'downloaded' | 'error'; receivedBytes: number; totalBytes: number; path: string; error: string }

export interface HoyolabMarkedChange { point_id: number; marked: boolean; id?: number; label_id?: number }

export interface HoyolabPendingMarked { change: HoyolabMarkedChange; version: number; at: number }

export type MinimapAutoState = 'idle' | 'applied' | 'failed' | 'manual' | 'off';

export interface MinimapAutoStatus {
  state: MinimapAutoState;
  scale?: number | null;
  inliers?: number | null;
  score?: number | null;
  reason?: string | null;
  at?: number | null;
}

export interface MinimapSettingsState {
  enabled: boolean;
  auto: boolean;
  dynamicScale: boolean;
  placeCache: boolean;
  scaleByMap: Record<string, number>;
}

/**
 * 미니맵 마커 로스터. 플레이어가 조금 움직여도 마커 좌표를 다시 투영하지 않고
 * 로스터 전체를 평행 이동하기 위한 기준 묶음이다. 로스터는 지도/배율/원/해상도가
 * 바뀌거나 플레이어가 최근접 반경을 벗어날 때만 다시 만든다.
 */
export interface MinimapRoster {
  mapId: number;
  floor: number | null;
  scale: number;
  circle: MinimapCircle; // 캡처 px
  circleDip: MinimapCircle; // 오버레이 DIP
  gameScale: { x: number; y: number };
  origin: { x: number; y: number }; // 로스터를 투영한 시점의 atlas 플레이어
  markers: MarkerRow[];
  markerSize: number;
  half: number; // insideMinimapCircle에 넘기는 반경 여유(+1 포함)
  hitHalf: number;
  signature: string;
  builtAt: number;
}

export interface MarkerRow {
  map_id: number;
  point_id: number;
  label_id: number;
  x: number; // 오버레이 창 DIP
  y: number;
  collected: boolean;
  favorite: boolean;
  atlas_x?:number; atlas_y?:number;
  /** 게임 아이콘에서만 만든 임시 구조물 마커. DB에 저장하지 않는다. */
  synthetic?: boolean;
}

export interface CalibrationSnap { atlas: { x: number; y: number }; at: number; confidence: number }

export interface CalibrationSynthetic { atlas: { x: number; y: number }; label_id: number; kind: MapIconKind; at: number }

// ==================== 마커 투영 ====================

export interface MarkerPose {
  mode: 'map' | 'minimap';
  mapId: number;
  floor: number | null;
  affine: [number, number, number, number, number, number];
  circle?: MinimapCircle;
  /** 미니맵: atlas px / 캡처 px */
  minimapScale?: number;
  /** 플레이어 atlas 위치 (층 게이트의 rect 판정용; 없으면 층 태그 마커를 숨김) */
  player?: { x: number; y: number };
}

// ==================== 셀프테스트(--fixture --selftest) ====================
// 화면 이미지·실캡처 없이, 실제 overlay renderer store/DOM에서 증거를 수집한다:
//   마커 0 → 양수(located=true) → 지도 닫힘 시 0, 렌더러 콘솔 오류 없음.
// 결과는 GENSHIN_OVERLAY_SELFTEST_OUT 경로에 JSON으로 기록하고 exit code로 성공/실패를 알린다.

export interface SelftestSample {
  t: number;
  /** store 기준 마커 수(브로드캐스트 수신값) */
  markerCount: number;
  /** DOM 히트 target(data-marker-hit) 중 화면 안쪽 좌표 개수 */
  screenMarkerCount: number;
  /** Pixi scene 자식 중 canvas CSSSize 안쪽 좌표 개수 */
  pixiVisible: number;
  canvasCss: { w: number; h: number } | null;
  canvasBacking: { w: number; h: number; resolution: number } | null;
  firstMapId: number | null;
  firstPointId: number | null;
  mapOpen: boolean;
  located: boolean;
  engineState: string;
  collapsed: boolean;
  /** probe 실패 유무 및 오류 메시지 */
  error: string | null;
}

// ==================== 입력 selftest(--fixture --selftest-input) ====================
// 실제 OS 클릭/화면 읽기 없이:
//   1) 가짜 native sample(수식 키+좌/우 물리 비트)을 main에 직접 공급
//   2) 실제 renderer DOM 이벤트(첫 마커 DOM 히트요소에 MouseEvent dispatch)로 markers:input을 통과시킨다
//   그리고 router 결정(routeLog)과 실제 store 상태를 증거로 남긴다.
// 검증: ordinary/Alt/Meta/blank mutation 0, CtrlShift+좌 found collected 1,
//       동일 제스처(click+contextmenu 2회 dispatch) mutation 1,
//       물리 우(contextmenu) favorite 1, 빠른 독립 클릭 2회 각 1 mutation,
//       DOM contextmenu fallback contextmenu(button=2 상황)도 수집 토글, 게임 드래그 유지(chord 변화→수신 유지, 해제→수신 해제).

export interface InputStepCheck { name: string; pass: boolean; detail: string }

export interface Probe {
  markerCount?: number; screenMarkerCount?: number; pixiVisible?: number;
  mapOpen?: boolean; located?: boolean; engineState?: string; collapsed?: boolean;
  panelTab?: 'markers' | 'settings';
  firstMarker?: { map_id: number; point_id: number; collected: boolean; favorite: boolean; x: number; y: number } | null;
  firstDomMarker?: { x: number; y: number; w: number; h: number; pointId: number; mapId: number } | null;
  markerAtFirstDom?: { x: number; y: number; collected: boolean; favorite: boolean; point_id: number; map_id: number } | null;
  canvasCss?: { w: number; h: number } | null;
  canvasBacking?: { w: number; h: number; resolution: number } | null;
  armed?: boolean; receiving?: boolean;
  markerSize?: number; panelOpacity?: number;markerZoomScale?:number;
  publishedStats?: { rects: number; markerKeys: number; occludedMarkers: number; offscreenMarkers: number; scrollClippedTargets: number; viewportClippedTargets: number; ok: boolean } | null;
  registeredCount?: number | null;
}
