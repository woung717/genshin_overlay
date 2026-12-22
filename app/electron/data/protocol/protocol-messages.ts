// 엔진 → 앱 메시지 타입 정의.
import { PROTOCOL_VERSION, type MapIconKind } from './protocol-constants';
import type { MinimapAnchorSourceValue } from '../../map/minimap/types';
export type { MapIconKind };

export const DETECTION_METHODS = ['template_close', 'template_anchors', 'template_panel', 'scene_cut'] as const;
export type DetectionMethod = typeof DETECTION_METHODS[number];
export const LOCATION_MODES = ['sift', 'flow'] as const;
export type LocationMode = typeof LOCATION_MODES[number];
export const PLAYER_STYLES = ['disk', 'glow'] as const;
export type PlayerStyle = typeof PLAYER_STYLES[number];
export const MINIMAP_CORRECTION_METHODS = ['sift', 'orb'] as const;
export type MinimapCorrectionMethod = typeof MINIMAP_CORRECTION_METHODS[number];
export const MINIMAP_CLOSE_VERIFICATION_METHODS = ['sift', 'orb', 'ncc', 'phase'] as const;
export type MinimapCloseVerificationMethod = typeof MINIMAP_CLOSE_VERIFICATION_METHODS[number];
export const MINIMAP_PLACE_METHODS = ['sift'] as const;
export type MinimapPlaceMethod = typeof MINIMAP_PLACE_METHODS[number];

export interface EngineHello {
  v: typeof PROTOCOL_VERSION;
  type: 'engine.hello';
  seq: number;
  python: string;
  cv2: string;
  numpy: string;
  engine: string;
}

export interface RectF {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DetectionMessage {
  v: typeof PROTOCOL_VERSION;
  type: 'engine.detection';
  seq: number;
  map_open: boolean;
  method: DetectionMethod;
  score: number;
  open_frames: number;
  close_frames: number;
  /** ESC·전체화면 메뉴 화면(좌상단 뒤로가기 버튼 검출). 이 구간에서는 마커를 숨긴다. */
  menu_open?: boolean;
  masked_regions: RectF[];
  /** 캡처 일시정지(최소화·비활성) 복귀 첫 프레임에서 강제로 다시 보낸 상태. */
  resumed?: boolean;
}

/** 게임 지도에서 검출한 네이티브 아이콘 종류(계획 5.1). */
export interface MapIcon {
  kind: MapIconKind;
  /** 캡처 px 기준 앵커(핀 끝/신상 받침) */
  x: number;
  y: number;
  /** 0..1 */
  confidence: number;
}

export interface LocationMessage {
  v: typeof PROTOCOL_VERSION;
  type: 'engine.location';
  seq: number;
  /** 캡처(px) → atlas 변환. OpenCV estimateAffinePartial2D(...).ravel() 순서: [a00, a01, tx, a10, a11, ty]
   *  X = a00·x + a01·y + tx ; Y = a10·x + a11·y + ty (캡처-local 물리 픽셀 기준) */
  affine: [number, number, number, number, number, number];
  /** 게임 화면 물리 픽셀 / atlas 픽셀 */
  zoom: number;
  inliers: number;
  score: number;
  /** atlas 좌표계의 유효 플로어 힌트(null = 지상) */
  floor_id: number | null;
  map_id: number | null;
  layer_known?: boolean;
  generation?: number;
  mode?: LocationMode;
  flow_failure?:string|null;anchor_failure?:string|null;
  captured_at?: number;
  timings?: {capture_ms:number;detect_ms:number;match_ms:number};
  /** 큰 지도에서 찾은 플레이어 마커의 캡처 px 좌표. 지도 중심이 플레이어와 다를 때 기준으로 쓴다. */
  player?: { x: number; y: number; radius: number; score: number; cyan?: number; dark?: number; gold?: number; style?: PlayerStyle };
  reason?: string;
  /** 지도 이동/전환 중 기존 마커를 유지한 채 렌더러만 투명하게 만들라는 신호. */
  provisional?: boolean;
  seeded: boolean; // 이전 위치에서 팽창 검색으로 갱신됨
  /** 게임 지도에서 검출한 네이티브 아이콘. 없으면 생략(구버전 엔진과 호환). */
  icons?: MapIcon[];
}

/** 큰 지도 프레임과 미니맵 지형을 맞춘 자동 보정 결과. */
export interface MinimapCalibrationMessage {
  ok: boolean;
  reason?: string;
  /** atlas px / 미니맵 캡처 px */
  scale?: number;
  anchor_x?: number;
  anchor_y?: number;
  inliers?: number;
  score?: number;
  rotation?: number;
  error?: number;
  delta?: number | null;
  dx?: number;
  dy?: number;
  map_id?: number;
  floor_id?: number | null;
}

/**
 * 미니맵이 표시된 상태에서 엔진 주기 체커가 계산한 배율·위치 보정.
 * 참조 프레임 R과 현재 프레임 C의 유사변환에서 배율(z)과 중심 이동량을 함께
 * 얻는다. 앱은 현재 앵커·배율·reference_track으로 보정된 플레이어 위치를
 * 계산해 앵커를 원자적으로 교체한다.
 */
export interface MinimapCorrectionMessage {
  /** 엔진 미니맵 세션 내 단조 증가 id. 같은 id는 1회만 적용한다. */
  id: number;
  method: MinimapCorrectionMethod;
  /** 참조 프레임 R → 현재 프레임 C 지형 확대율. 2× 확대면 2에 가깝다. */
  scale_factor: number;
  /** R 중심이 C에서 이동한 capture px. [dx, dy] */
  center_shift: [number, number];
  /** 참조 프레임을 만들 때 엔진이 누적한 dx/dy. */
  reference_track: { dx: number; dy: number };
  /** 참조 프레임의 엔진 세션. 현재 세션과 다르면 적용하지 않는다. */
  reference_session: number;
  /** 보정을 계산한 지도/층. 모르면 null(앱 앵커 범위를 그대로 쓴다). */
  map_id?: number | null;
  floor_id?: number | null;
  inliers: number;
  /** 라디안. 미니맵은 북쪽 고정이라 작아야 한다. */
  rotation: number;
  score: number;
  captured_at?: number;
}

/**
 * 지도가 닫힌 뒤 첫 안정 미니맵 프레임을 지도 열기 직전 프레임과 비교한
 * 결과. ok=true면 같은 지형이고 center_shift만큼 플레이어가 움직였다.
 * ok=false면 지형이 달라 텔레포트로 보고 앵커를 버린다. ok=null은 비교
 * 기준이 없어 기존 앵커를 그대로 쓴다.
 */
export interface MinimapCloseVerificationMessage {
  ok: boolean | null;
  reason?: string;
  method?: MinimapCloseVerificationMethod;
  scale_factor?: number;
  center_shift?: [number, number];
  inliers?: number;
  score?: number;
  reference_track?: { dx: number; dy: number };
  reference_session?: number;
  map_id?: number | null;
  floor_id?: number | null;
}

/**
 * 미니맵 장소 캐시가 2회 확인을 통과해 복원한 절대 앵커. engine.minimap의
 * lost 상태 뒤에 도착하며, 앱은 옛 앵커를 버린 뒤에만 적용한다.
 */
export interface MinimapPlaceMessage {
  v: typeof PROTOCOL_VERSION;
  type: 'engine.minimap.place';
  seq: number;
  /** 엔진 미니맵 추적 세션. 현재 세션과 다르면 무시한다. */
  session: number;
  /** 캐시 키프레임 ID. 중복 적용 방지용. */
  cache_id: string;
  map_id: number;
  floor_id: number | null;
  /** 미니맵 크롭 중심의 atlas 좌표. */
  x: number;
  y: number;
  /** atlas px / 현재 capture px. */
  scale: number;
  /** 기준 폭 1920px로 정규화한 배율(로그/검증용). */
  scale_1920?: number;
  method: MinimapPlaceMethod;
  inliers: number;
  score: number;
  rotation: number;
  stable: true;
  captured_at?: number;
}

/** 앱 → 엔진: 현재 미니맵 앵커/배율/캐시 사용 상태를 동기화한다. */
export interface MinimapAnchorCommand {
  v: typeof PROTOCOL_VERSION;
  type: 'app.minimap_anchor';
  anchored: boolean;
  enabled?: boolean;
  map_id?: number | null;
  floor_id?: number | null;
  x?: number;
  y?: number;
  scale?: number;
  /** 이 배율이 큰 지도 자동 보정/저장값으로 검증됐는지. */
  scale_verified?: boolean;
  source?: MinimapAnchorSourceValue;
}

export interface MinimapMessage {
  v: typeof PROTOCOL_VERSION;
  type: 'engine.minimap';
  seq: number;
  /** 미니맵 HUD가 화면에서 확인됨. 지도가 열려 있으면 false. */
  visible: boolean;
  /** 게임 HUD(미니맵 받침) 존재 여부. false면 메뉴 등 비게임 화면이라 visible이 꺼진다(lost와 별개). */
  hud?: boolean;
  /** 이동 추적이 유효하지 않음(재앵커 필요). */
  lost: boolean;
  /** 캡처 px 기준 미니맵 원. */
  circle: { x: number; y: number; radius: number };
  /** 마지막 앵커 이후 미니맵 지형의 누적 이동량(캡처 px). */
  dx: number;
  dy: number;
  /** 엔진 추적 기준 세션. 바뀌면 dx·dy가 0부터 다시 시작한다. */
  session?: number;
  captured_at?: number;
  reason?: string;
  /** 큰 지도 이미지로 계산한 자동 배율/기준 보정(1회성). */
  calibration?: MinimapCalibrationMessage;
  /** 표시 중 배율 변화/위치 오차를 주기 체커가 보정한 결과(1회성). */
  correction?: MinimapCorrectionMessage;
  /** 지도 닫힘 직후 옛 앵커가 현재 지형과 맞는지 확인한 결과(1회성). */
  close_verify?: MinimapCloseVerificationMessage;
  /** 미니맵과 atlas 지도 이미지를 주기적으로 대조해 절대 위치를 보정한 결과(1회성). */
  resync?: MinimapResyncMessage;
}

/**
 * 미니맵 지형을 atlas/지도 이미지와 대조해 구한 절대 위치. 엔진은 이 보정을
 * 적용한 직후 추적 dx·dy를 0으로 재기준화하므로, 앱도 같은 패킷의 dx·dy(0)와
 * 함께 anchor를 교체해야 한다.
 */
export interface MinimapResyncMessage {
  id: number;
  session: number;
  map_id: number;
  floor_id: number | null;
  /** 미니맵 크롭 중심의 atlas 좌표. */
  x: number;
  y: number;
  /** atlas px / 현재 capture px. */
  scale: number;
  /** 보정 전 예상 위치에서 이동한 atlas px. */
  shift: [number, number];
  inliers: number;
  score: number;
  captured_at?: number;
}
