// 버전 있는 엔진/확장 메시지 스키마. 모든 메시지는 { v, type, ... } 형태다.
// 런타임에 들어온 값은 validateMessage()로 검증하고, 실패하면 폐기 + 로그를 남긴다.

export const PROTOCOL_VERSION = 2 as const;

const MAP_ICON_KINDS = new Set<string>(['waypoint', 'statue', 'domain', 'stronghold', 'palace', 'seal']);
const MAP_ICON_MAX_PER_FRAME = 200;
const MAP_ICON_MAX_PER_KIND = 20;

export const ENGINE_MESSAGE_TYPES = [
  'engine.hello',
  'engine.status',
  'engine.error',
  'engine.detection',
  'engine.location',
  'engine.minimap',
  'engine.minimap.place',
  'engine.game_window',
  'engine.game_windows',
] as const;

export const ENGINE_COMMAND_TYPES = [
  'app.configure',
  'app.set_source',
  'app.start_capture',
  'app.stop_capture',
  'app.set_masks',
  'app.set_map_icons',
  'app.set_layer',
  'app.minimap_anchor',
  'app.minimap_place_clear',
  'app.minimap_self_check',
  'app.invalidate_view',
  'app.select_window',
  'app.list_windows',
  'app.ping',
  'app.shutdown',
] as const;

export interface EngineHello {
  v: typeof PROTOCOL_VERSION;
  type: 'engine.hello';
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
  method: 'template_close' | 'template_anchors';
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
export type MapIconKind = 'waypoint' | 'statue' | 'domain' | 'stronghold' | 'palace' | 'seal';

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
  mode?: 'sift' | 'flow';
  flow_failure?:string|null;anchor_failure?:string|null;
  captured_at?: number;
  timings?: {capture_ms:number;detect_ms:number;match_ms:number};
  /** 큰 지도에서 찾은 플레이어 마커의 캡처 px 좌표. 지도 중심이 플레이어와 다를 때 기준으로 쓴다. */
  player?: { x: number; y: number; radius: number; score: number; cyan?: number; dark?: number; gold?: number; style?: 'disk' | 'glow' };
  reason?: string;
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
  method: 'sift' | 'orb';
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
  method?: 'sift' | 'orb' | 'ncc' | 'phase' | 'none';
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
  /** 1920px 기준 정규화 배율(로그/검증용). */
  scale_1920?: number;
  method: 'sift';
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
  source?: 'player' | 'center' | 'manual' | 'auto' | 'place';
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

export interface StatusMessage {
  v: typeof PROTOCOL_VERSION;
  type: 'engine.status';
  seq: number;
  capture_enabled?: boolean; frame_count?: number; last_frame_at?: number;
  frame_width?: number; frame_height?: number; detection_score?: number; match_count?:number;
  state: 'starting' | 'idle' | 'capturing' | 'primary_ok' | 'tracking' | 'map_open_no_position' | 'failed';
  detail: string;
  fps: number;
  /** 장소 캐시 진단(엔진 로그/개발 상태 표시용). */
  minimap_place?: MinimapPlaceStats;
}

export interface MinimapPlaceStats {
  entries: number;
  lookups: number;
  hits: number;
  restores: number;
  last_reason?: string;
  disk?: boolean;
}

export interface ErrorMessage {
  v: typeof PROTOCOL_VERSION;
  type: 'engine.error';
  seq: number;
  scope: 'capture' | 'detect' | 'match' | 'config' | 'protocol' | 'window';
  message: string;
  circumstance: Record<string, unknown>;
}

export interface GameWindowMessage {
  v: typeof PROTOCOL_VERSION;
  type: 'engine.game_window';
  seq: number;
  pid?:number;preview?:string;preview_at?:number;
  window_title: string;
  coordinate_space?: 'dip' | 'physical';
  window_id?: string;
  active?: boolean;
  rect_kind?: 'client' | 'window' | 'cropped';
  capture_width?: number;
  capture_height?: number;
  content_rect: RectF; // coordinate_space explicitly identifies OS coordinates
  scale_x: number; // capture px / DIP
  scale_y: number;
  visible: boolean;
  minimized: boolean;
  ok: boolean;
  reason: string | null;
}
export type EngineMessage =
  | EngineHello
  | StatusMessage
  | ErrorMessage
  | DetectionMessage
  | LocationMessage
  | MinimapMessage
  | MinimapPlaceMessage
  | GameWindowMessage
  | GameWindowsMessage;

export interface GameWindowsMessage {
  v: typeof PROTOCOL_VERSION;
  type: 'engine.game_windows';
  seq: number;
  windows: Array<{
    title: string;
    process_name: string;
    pid: number;
    window_id?: string;
    coordinate_space?: 'dip' | 'physical';
    rect_kind?: 'client' | 'window' | 'cropped';
    active?: boolean;
    visible: boolean;
    minimized: boolean;
    content_rect: RectF | null;
  }>;
}

export interface ConfigureCommand {
  v: typeof PROTOCOL_VERSION;
  type: 'app.configure';
  config: {
    template_dir: string;
    index_paths: { map: string; floors?: string };
    atlas_path: string;
    capture_source: 'window' | 'fixture';
    fps: number;
    settle_ms?:number;
    fixture_dir?: string;
    fixture_manifest?: string;
    window_hint?: string;
    map_regions_path?: string;
    capture_excludes_overlay?: boolean;
    /** 게임 지도 네이티브 아이콘(워프/신상) 검출 사용 여부. */
    map_icons_enabled?: boolean;
    /** 검증된 미니맵 장소 키프레임 캐시 사용 여부. */
    minimap_place_cache?: boolean;
    /** 장소 캐시 디스크 경로(앱 데이터 디렉터리 하위). */
    minimap_place_dir?: string;
    tracker: { open_frames: number; close_frames: number; open_score: number; close_score: number; max_fps_when_idle: number };
  };
}

export interface SetSourceCommand {
  v: typeof PROTOCOL_VERSION;
  type: 'app.set_source';
  source: 'window' | 'fixture';
  window_title_hint?: string;
  fixture_key?: string;
}

export interface SelectWindowCommand {
  v: typeof PROTOCOL_VERSION;
  type: 'app.select_window';
  window_id?: string;
  pid: number;
  title: string;
}

export interface ListWindowsCommand {
  v: typeof PROTOCOL_VERSION;
  type: 'app.list_windows';
}

export interface PingCommand {
  v: typeof PROTOCOL_VERSION;
  type: 'app.ping';
  t: number;
}

export interface ShutdownCommand {
  v: typeof PROTOCOL_VERSION;
  type: 'app.shutdown';
}

export interface StartCaptureCommand { v: typeof PROTOCOL_VERSION; type: 'app.start_capture'; source: 'window' | 'fixture' }
export interface StopCaptureCommand { v: typeof PROTOCOL_VERSION; type: 'app.stop_capture' }
export interface SetMasksCommand { v: typeof PROTOCOL_VERSION; type: 'app.set_masks'; rects: RectF[] }
export interface SetMapIconsCommand { v: typeof PROTOCOL_VERSION; type: 'app.set_map_icons'; enabled: boolean }
export interface SetLayerCommand { v: typeof PROTOCOL_VERSION; type: 'app.set_layer'; mode: 'auto' | 'surface' | 'floor'; map_id?: number | null; floor_id?: number | null }
export interface MinimapPlaceClearCommand { v: typeof PROTOCOL_VERSION; type: 'app.minimap_place_clear' }
export interface MinimapSelfCheckCommand { v: typeof PROTOCOL_VERSION; type: 'app.minimap_self_check'; enabled: boolean; interval_s?: number }

export type EngineCommand =
  | {v:typeof PROTOCOL_VERSION;type:'app.invalidate_view'}
  | MinimapPlaceClearCommand
  | MinimapSelfCheckCommand
  | StartCaptureCommand
  | StopCaptureCommand
  | SetMasksCommand
  | SetMapIconsCommand
  | SetLayerCommand
  | MinimapAnchorCommand
  | ConfigureCommand
  | SetSourceCommand
  | SelectWindowCommand
  | ListWindowsCommand
  | PingCommand
  | ShutdownCommand;


export function isEngineMessage(x: unknown): x is EngineMessage {
  return (
    typeof x === 'object' && x !== null && EngineMessageTypesIncludes((x as { type?: unknown }).type)
  );
}

const msgTypeSet = new Set<string>(ENGINE_MESSAGE_TYPES);
const cmdTypeSet = new Set<string>(ENGINE_COMMAND_TYPES);

function EngineMessageTypesIncludes(t: unknown): t is EngineMessage['type'] {
  return typeof t === 'string' && msgTypeSet.has(t);
}

export function isFiniteNumber(x: unknown): x is number {
  return typeof x === 'number' && Number.isFinite(x);
}

export function validateEngineMessage(msg: unknown): { ok: true; value: EngineMessage } | { ok: false; reason: string } {
  const fail = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });
  if (typeof msg !== 'object' || msg === null) return fail('not an object');
  const m = msg as Record<string, unknown>;
  if (m.v !== PROTOCOL_VERSION) return fail(`unsupported protocol v=${String(m.v)}`);
  if (!EngineMessageTypesIncludes(m.type)) return fail(`unknown type ${String(m.type)}`);
  if (!Number.isSafeInteger(m.seq) || Number(m.seq) < 0) return fail('bad seq');
  const rect = (r: unknown): r is RectF => {
    if (!r || typeof r !== 'object') return false;
    const q = r as Record<string, unknown>;
    return ['x', 'y', 'width', 'height'].every(k => isFiniteNumber(q[k])) && Number(q.width) >= 0 && Number(q.height) >= 0;
  };
  const nullableId = (x: unknown) => x === null || (Number.isSafeInteger(x) && Number(x) > 0);
  switch (m.type) {
    case 'engine.location':
      if(m.captured_at!==undefined && (!isFiniteNumber(m.captured_at)||Number(m.captured_at)<=0))return fail('invalid capture timestamp');
      if(m.timings!==undefined && (!m.timings || typeof m.timings!=='object' || !['capture_ms','detect_ms','match_ms'].every(k=>isFiniteNumber((m.timings as Record<string,unknown>)[k]) && Number((m.timings as Record<string,unknown>)[k])>=0)))return fail('invalid timings'); {
      if (!Array.isArray(m.affine) || m.affine.length !== 6 || !m.affine.every(isFiniteNumber)) return fail('location.affine must be 6 finite numbers');
      if (!isFiniteNumber(m.zoom) || m.zoom <= 0 || !Number.isSafeInteger(m.inliers) || Number(m.inliers) < 0) return fail('location metrics invalid');
      if (!isFiniteNumber(m.score) || m.score < 0 || m.score > 1 || !nullableId(m.floor_id) || !nullableId(m.map_id) || typeof m.seeded !== 'boolean') return fail('location scope invalid');
      if (m.layer_known !== undefined && typeof m.layer_known !== 'boolean') return fail('layer_known invalid');
      if (m.player !== undefined) {
        const p = m.player as Record<string, unknown> | null;
        if (!p || typeof p !== 'object' || !isFiniteNumber(p.x) || !isFiniteNumber(p.y) || !isFiniteNumber(p.radius) || Number(p.radius) <= 0 || !isFiniteNumber(p.score)) return fail('location.player invalid');
      }
      if (m.icons !== undefined) {
        if (!Array.isArray(m.icons) || m.icons.length > MAP_ICON_MAX_PER_FRAME) return fail('location.icons invalid');
        const perKind = new Map<string, number>();
        for (const icon of m.icons) {
          if (!icon || typeof icon !== 'object') return fail('location.icons invalid');
          const i = icon as Record<string, unknown>;
          if (typeof i.kind !== 'string' || !MAP_ICON_KINDS.has(i.kind)) return fail('location.icons kind invalid');
          if (!isFiniteNumber(i.x) || Number(i.x) < 0 || !isFiniteNumber(i.y) || Number(i.y) < 0) return fail('location.icons position invalid');
          if (!isFiniteNumber(i.confidence) || Number(i.confidence) < 0 || Number(i.confidence) > 1) return fail('location.icons confidence invalid');
          const count = (perKind.get(i.kind) ?? 0) + 1;
          if (count > MAP_ICON_MAX_PER_KIND) return fail('location.icons too many per kind');
          perKind.set(i.kind, count);
        }
      }
      break;
    }
    case 'engine.detection':
      if (typeof m.map_open !== 'boolean' || !isFiniteNumber(m.score) || m.score < 0 || m.score > 1 || !Array.isArray(m.masked_regions) || !m.masked_regions.every(rect)) return fail('detection invalid');
      break;
    case 'engine.minimap': {
      const c = m.circle as Record<string, unknown> | undefined;
      if (typeof m.visible !== 'boolean' || typeof m.lost !== 'boolean') return fail('minimap state invalid');
      if (!c || !['x', 'y', 'radius'].every(k => isFiniteNumber(c[k])) || Number(c.radius) < 0 || (m.visible === true && Number(c.radius) <= 0)) return fail('minimap circle invalid');
      if (!isFiniteNumber(m.dx) || !isFiniteNumber(m.dy)) return fail('minimap tracking invalid');
      if (m.session !== undefined && (!Number.isSafeInteger(m.session) || Number(m.session) < 0)) return fail('minimap session invalid');
      if (m.captured_at !== undefined && (!isFiniteNumber(m.captured_at) || Number(m.captured_at) <= 0)) return fail('minimap timestamp invalid');
      if (m.calibration !== undefined) {
        const c = m.calibration as Record<string, unknown> | null;
        if (!c || typeof c !== 'object' || typeof c.ok !== 'boolean') return fail('minimap calibration invalid');
        if (c.ok) {
          if (!isFiniteNumber(c.scale) || Number(c.scale) <= 0 || !isFiniteNumber(c.anchor_x) || !isFiniteNumber(c.anchor_y)) return fail('minimap calibration pose invalid');
          if (!Number.isSafeInteger(c.inliers) || Number(c.inliers) < 0 || !isFiniteNumber(c.score) || !isFiniteNumber(c.rotation)) return fail('minimap calibration metrics invalid');
          if (!Number.isSafeInteger(c.map_id) || Number(c.map_id) <= 0) return fail('minimap calibration scope invalid');
          if (c.floor_id !== null && (!Number.isSafeInteger(c.floor_id) || Number(c.floor_id) <= 0)) return fail('minimap calibration floor invalid');
          if (!isFiniteNumber(c.dx) || !isFiniteNumber(c.dy)) return fail('minimap calibration track invalid');
        } else if (typeof c.reason !== 'string') return fail('minimap calibration reason invalid');
      }
      if (m.correction !== undefined) {
        const c = m.correction as Record<string, unknown> | null;
        if (!c || typeof c !== 'object') return fail('minimap correction invalid');
        if (!Number.isSafeInteger(c.id) || Number(c.id) <= 0) return fail('minimap correction id invalid');
        if (c.method !== 'sift' && c.method !== 'orb') return fail('minimap correction method invalid');
        if (!isFiniteNumber(c.scale_factor) || Number(c.scale_factor) < .25 || Number(c.scale_factor) > 4) return fail('minimap correction scale invalid');
        if (!Array.isArray(c.center_shift) || c.center_shift.length !== 2 || !c.center_shift.every(isFiniteNumber)) return fail('minimap correction shift invalid');
        const ref = c.reference_track as Record<string, unknown> | null;
        if (!ref || typeof ref !== 'object' || !isFiniteNumber(ref.dx) || !isFiniteNumber(ref.dy)) return fail('minimap correction reference track invalid');
        if (!Number.isSafeInteger(c.reference_session) || Number(c.reference_session) < 0) return fail('minimap correction session invalid');
        if (c.map_id !== undefined && c.map_id !== null && (!Number.isSafeInteger(c.map_id) || Number(c.map_id) <= 0)) return fail('minimap correction map invalid');
        if (c.floor_id !== undefined && c.floor_id !== null && (!Number.isSafeInteger(c.floor_id) || Number(c.floor_id) <= 0)) return fail('minimap correction floor invalid');
        if (!Number.isSafeInteger(c.inliers) || Number(c.inliers) < 0) return fail('minimap correction inliers invalid');
        if (!isFiniteNumber(c.rotation) || !isFiniteNumber(c.score)) return fail('minimap correction metrics invalid');
        if (c.captured_at !== undefined && (!isFiniteNumber(c.captured_at) || Number(c.captured_at) <= 0)) return fail('minimap correction timestamp invalid');
      }
      if (m.resync !== undefined) {
        const r = m.resync as Record<string, unknown> | null;
        if (!r || typeof r !== 'object') return fail('minimap resync invalid');
        if (!Number.isSafeInteger(r.id) || Number(r.id) <= 0) return fail('minimap resync id invalid');
        if (!Number.isSafeInteger(r.session) || Number(r.session) < 0) return fail('minimap resync session invalid');
        if (!Number.isSafeInteger(r.map_id) || Number(r.map_id) <= 0) return fail('minimap resync map invalid');
        if (r.floor_id !== null && (!Number.isSafeInteger(r.floor_id) || Number(r.floor_id) <= 0)) return fail('minimap resync floor invalid');
        if (!isFiniteNumber(r.x) || !isFiniteNumber(r.y)) return fail('minimap resync position invalid');
        if (!isFiniteNumber(r.scale) || Number(r.scale) <= 0) return fail('minimap resync scale invalid');
        if (!Array.isArray(r.shift) || r.shift.length !== 2 || !r.shift.every(isFiniteNumber)) return fail('minimap resync shift invalid');
        if (!Number.isSafeInteger(r.inliers) || Number(r.inliers) < 0 || !isFiniteNumber(r.score)) return fail('minimap resync metrics invalid');
        if (r.captured_at !== undefined && (!isFiniteNumber(r.captured_at) || Number(r.captured_at) <= 0)) return fail('minimap resync timestamp invalid');
      }
      if (m.close_verify !== undefined) {
        const c = m.close_verify as Record<string, unknown> | null;
        if (!c || typeof c !== 'object') return fail('minimap close verification invalid');
        if (c.ok !== true && c.ok !== false && c.ok !== null) return fail('minimap close verification state invalid');
        if (c.ok === true) {
          if (c.method !== 'sift' && c.method !== 'orb' && c.method !== 'ncc' && c.method !== 'phase') return fail('minimap close verification method invalid');
          if (!isFiniteNumber(c.scale_factor) || Number(c.scale_factor) < .25 || Number(c.scale_factor) > 4) return fail('minimap close verification scale invalid');
          if (!Array.isArray(c.center_shift) || c.center_shift.length !== 2 || !c.center_shift.every(isFiniteNumber)) return fail('minimap close verification shift invalid');
          if (!Number.isSafeInteger(c.inliers) || Number(c.inliers) < 0 || !isFiniteNumber(c.score)) return fail('minimap close verification metrics invalid');
        } else if (typeof c.reason !== 'string') return fail('minimap close verification reason invalid');
        if (c.reference_track !== undefined) {
          const ref = c.reference_track as Record<string, unknown> | null;
          if (!ref || typeof ref !== 'object' || !isFiniteNumber(ref.dx) || !isFiniteNumber(ref.dy)) return fail('minimap close verification track invalid');
        }
        if (c.reference_session !== undefined && (!Number.isSafeInteger(c.reference_session) || Number(c.reference_session) < 0)) return fail('minimap close verification session invalid');
        if (c.map_id !== undefined && c.map_id !== null && (!Number.isSafeInteger(c.map_id) || Number(c.map_id) <= 0)) return fail('minimap close verification map invalid');
        if (c.floor_id !== undefined && c.floor_id !== null && (!Number.isSafeInteger(c.floor_id) || Number(c.floor_id) <= 0)) return fail('minimap close verification floor invalid');
      }
      break;
    }
    case 'engine.minimap.place': {
      if (!Number.isSafeInteger(m.session) || Number(m.session) < 0) return fail('minimap place session invalid');
      if (typeof m.cache_id !== 'string' || m.cache_id.length === 0 || m.cache_id.length > 200) return fail('minimap place cache id invalid');
      if (!Number.isSafeInteger(m.map_id) || Number(m.map_id) <= 0) return fail('minimap place map invalid');
      if (m.floor_id !== null && (!Number.isSafeInteger(m.floor_id) || Number(m.floor_id) <= 0)) return fail('minimap place floor invalid');
      if (!isFiniteNumber(m.x) || !isFiniteNumber(m.y)) return fail('minimap place position invalid');
      if (!isFiniteNumber(m.scale) || Number(m.scale) <= 0) return fail('minimap place scale invalid');
      if (m.scale_1920 !== undefined && (!isFiniteNumber(m.scale_1920) || Number(m.scale_1920) <= 0)) return fail('minimap place scale1920 invalid');
      if (m.method !== 'sift') return fail('minimap place method invalid');
      if (!Number.isSafeInteger(m.inliers) || Number(m.inliers) < 0) return fail('minimap place inliers invalid');
      if (!isFiniteNumber(m.score) || !isFiniteNumber(m.rotation)) return fail('minimap place metrics invalid');
      if (m.stable !== true) return fail('minimap place stable invalid');
      if (m.captured_at !== undefined && (!isFiniteNumber(m.captured_at) || Number(m.captured_at) <= 0)) return fail('minimap place timestamp invalid');
      break;
    }
    case 'engine.game_window':
      if(m.preview !== undefined && (typeof m.preview!=='string' || m.preview.length>270000 || !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(m.preview) || !Number.isSafeInteger(m.pid) || Number(m.pid)<=0 || !isFiniteNumber(m.preview_at) || Number(m.preview_at)<=0))return fail('invalid game preview');
      if (!rect(m.content_rect) || typeof m.ok !== 'boolean' || typeof m.visible !== 'boolean' || typeof m.minimized !== 'boolean') return fail('game_window.content_rect or state invalid');
      if (!isFiniteNumber(m.scale_x) || m.scale_x <= 0 || !isFiniteNumber(m.scale_y) || m.scale_y <= 0) return fail('game_window.scale invalid');
      if (m.coordinate_space !== undefined && m.coordinate_space !== 'dip' && m.coordinate_space !== 'physical') return fail('coordinate_space invalid');
      if (m.active !== undefined && typeof m.active !== 'boolean') return fail('game_window.active invalid');
      for (const k of ['capture_width', 'capture_height']) if (m[k] !== undefined && (!isFiniteNumber(m[k]) || Number(m[k]) <= 0)) return fail('capture size invalid');
      break;
    case 'engine.game_windows':
      if (!Array.isArray(m.windows) || m.windows.length > 1000 || !m.windows.every(w => w && typeof w === 'object' && typeof w.title === 'string' && typeof w.process_name === 'string' && Number.isSafeInteger(w.pid) && w.pid > 0 && typeof w.visible === 'boolean' && typeof w.minimized === 'boolean' && (w.content_rect === null || rect(w.content_rect)))) return fail('game_windows invalid');
      break;
    case 'engine.status':
      if (typeof m.state !== 'string' || typeof m.detail !== 'string' || !isFiniteNumber(m.fps) || m.fps < 0) return fail('status invalid');
      for (const key of ['frame_count','last_frame_at','frame_width','frame_height','detection_score','match_count']) {
        if (m[key] !== undefined && (!isFiniteNumber(m[key]) || Number(m[key]) < 0)) return fail('invalid telemetry');
      }
      break;
    case 'engine.error':
      if (typeof m.message !== 'string' || typeof m.scope !== 'string') return fail('error.message missing');
      break;
    case 'engine.hello':
      if (['python', 'cv2', 'numpy', 'engine'].some(k => typeof m[k] !== 'string')) return fail('hello invalid');
      break;
  }
  return { ok: true, value: m as unknown as EngineMessage };
}

export function inputPolicyPort(state: number): number {
  return state;
}

export function isAppCommand(x: unknown): x is EngineCommand {
  return typeof x === 'object' && x !== null && cmdTypeSet.has((x as { type?: unknown }).type as string);
}

// ---- 확장(네이티브 호스트) 경계 메시지. v=1은 앱-브라우저 간 데이터 교환 전용이다.

export const HOLDAPP_PROTOCOL = 1 as const;

/** 앱 → 브라우저: NMH 브리지 생존 확인. 확장은 같은 seq로 bridge.pong을 돌려준다. */
export const BRIDGE_PING = 'bridge.ping' as const;
/** 브라우저 → 앱: bridge.ping 응답. */
export const BRIDGE_PONG = 'bridge.pong' as const;

export interface BridgePing {
  v: typeof HOLDAPP_PROTOCOL;
  type: typeof BRIDGE_PING;
  seq: number;
  at: number;
}

export interface BridgePong {
  v: typeof HOLDAPP_PROTOCOL;
  type: typeof BRIDGE_PONG;
  seq: number;
  at: number;
  /** 설치된 확장 버전(manifest 기준). 구버전 확장은 넣지 않으므로 선택 필드다. */
  ext_version?: string;
}

/** 앱 → 브라우저: 화면에서 인식한 map/bbox로 Hoyolab 상태·좌표 쿼리 */
export interface HoyolabQuery {
  v: typeof HOLDAPP_PROTOCOL;
  type: 'hoyolab.query';
  query_id: string;
  map_id: number;
  /** HoYoLAB 좌표계 bbox */
  bbox: { x0: number; y0: number; x1: number; y1: number };
  label_ids?: number[] | null;
  floor_id?: number | null;
  /** false면 좌표 목록을 생략하고 collected/account 스냅샷만 받는다. */
  include_markers?: boolean;
  reason: 'map_open' | 'location_changed' | 'manual_refresh' | 'initial_warmup';
  nonce: string;
}

export interface HoyolabQueryResponse {
  v: typeof HOLDAPP_PROTOCOL;
  type: 'hoyolab.query_response';
  query_id: string;
  ok: boolean;
  markers?: Array<{
    point_id: number;
    label_id: number;
    x: number; // HoYoLAB 좌표
    y: number;
    floor_id: number | null;
    area_id: number;
  }>;
  collected?: number[]; // marked=true point_id 목록
  complete?: boolean; // 응답이 지도 전체 스냅샷임을 보증(기록 전체 목록)할 때만 true
  account?: string | null; // 사용자에게 표시할 계정 ID (비밀정보 없음)
  account_name?: string | null; // 표시용 닉네임. 인증에 사용하지 않는다.
  page_map_id?: number | null; // HoYoLAB 탭이 현재 보고 있는 지도 ID
  account_diagnostic?: string; // 계정을 찾지 못한 경로 요약(비밀값 없음)
  markers_truncated?: boolean; // 응답 크기 제한으로 일부 좌표를 생략했을 때 true
  error?: string;
}

export interface HoyolabWriteRequest {
  v: typeof HOLDAPP_PROTOCOL;
  type: 'hoyolab.write';
  request_id: string;
  map_id: number;
  ops: Array<{ point_id: number; action: 'mark' | 'unmark' }>;
  nonce: string;
}

export interface HoyolabWriteResponse {
  v: typeof HOLDAPP_PROTOCOL;
  type: 'hoyolab.write_response';
  request_id: string;
  ok: boolean;
  verified: boolean; // 쓰기 후 재조회로 확인됐을 때만 true
  results?: Array<{ point_id: number; action: 'mark' | 'unmark'; ok: boolean }>; // 포인트별 검증 결과
  page_synced?: boolean; // 현재 HoYoLAB 탭의 마커 아이콘까지 즉시 갱신했을 때 true
  page_sync_reason?: string; // 페이지 아이콘 갱신을 건너뛴 이유(진단용)
  account?: string | null;
  account_name?: string | null;
  unverified_reason?: string; // 계정 식별 불가 / 로그인 만료 / 조회 실패 등
  error?: string;
}

/** 앱 → 브라우저: 지도 데이터를 읽지 않고 현재 로그인 계정만 확인한다. */
export interface HoyolabAccountQuery {
  v: typeof HOLDAPP_PROTOCOL;
  type: 'hoyolab.account';
  query_id: string;
  nonce: string;
}

export interface HoyolabAccountResponse {
  v: typeof HOLDAPP_PROTOCOL;
  type: 'hoyolab.account_response';
  query_id: string;
  ok: boolean;
  account?: string | null;
  account_name?: string | null;
  page_map_id?: number | null; // HoYoLAB 탭이 현재 보고 있는 지도 ID
  diagnostic?: string; // 계정을 찾지 못한 경로 요약(비밀값 없음)
  error?: string;
}

/** 앱 → 브라우저: 게임에서 인식한 위치로 인터랙티브 지도 중심을 이동한다. */
export interface HoyolabFocusRequest {
  v: typeof HOLDAPP_PROTOCOL;
  type: 'hoyolab.focus';
  request_id: string;
  map_id: number;
  /** HoYoLAB 원격 좌표(x_pos). Leaflet lng. */
  x: number;
  /** HoYoLAB 원격 좌표(y_pos). Leaflet lat. */
  y: number;
  nonce: string;
}

export interface HoyolabFocusResponse {
  v: typeof HOLDAPP_PROTOCOL;
  type: 'hoyolab.focus_response';
  request_id: string;
  ok: boolean;
  via?: 'map' | 'router';
  error?: string;
}

/** 앱 → 브라우저: 지도 탭의 마커 종류(표시하기) 체크 상태를 읽는다. 로그인 불필요. */
export interface HoyolabLabelsQuery {
  v: typeof HOLDAPP_PROTOCOL;
  type: 'hoyolab.labels';
  query_id: string;
  nonce: string;
}

export interface HoyolabLabelsRow { label_id: number; visible: boolean; name?: string | null }

export interface HoyolabLabelsResponse {
  v: typeof HOLDAPP_PROTOCOL;
  type: 'hoyolab.labels_response';
  query_id: string;
  ok: boolean;
  /** leaf 라벨별 체크 상태(사이트 filterPanel의 layerVisible 값). */
  labels?: HoyolabLabelsRow[];
  /** 부모(그룹) 라벨의 체크 상태(자식 전부 켜짐일 때만 true). */
  groups?: HoyolabLabelsRow[];
  page_map_id?: number | null;
  error?: string;
}

/** 앱 → 브라우저: 앱의 종류 필터를 지도 탭의 표시 항목에 적용한다. 서버 쓰기가 아닌 페이지 UI 상태다. */
export interface HoyolabLabelsWriteRequest {
  v: typeof HOLDAPP_PROTOCOL;
  type: 'hoyolab.labels_write';
  request_id: string;
  filters: Array<{ label_id: number; visible: boolean }>;
  nonce: string;
}

export interface HoyolabLabelsWriteResponse {
  v: typeof HOLDAPP_PROTOCOL;
  type: 'hoyolab.labels_write_response';
  request_id: string;
  ok: boolean;
  considered?: number; // 현재 지도 트리에서 판단한 항목 수
  changed?: number; // 실제로 상태를 바꾼 항목 수
  page_map_id?: number | null;
  error?: string;
}

/**
 * 브라우저 → 앱: 지도 탭 필터 패널의 표시 선택이 바뀌었음을 알리는 비요청 이벤트.
 * 페이지 훅이 설치 직후 베이스라인 스냅샷(baseline=true)을 한 번 보내고, 이후
 * 사용자 변경이 있을 때만 leaf 스냅샷을 다시 보낸다. 앱은 이를 앱 지도 창에 전달한다.
 */
export interface HoyolabLabelsChangedMessage {
  v: typeof HOLDAPP_PROTOCOL;
  type: 'hoyolab.labels_changed';
  labels?: HoyolabLabelsRow[];
  groups?: HoyolabLabelsRow[];
  page_map_id?: number | null;
  baseline?: boolean;
}

/** 앱 → 브라우저: 마커 말풍선(이미지·설명)을 인터랙티브 지도 상세 API에서 읽는다. */
export interface HoyolabDetailQuery {
  v: typeof HOLDAPP_PROTOCOL;
  type: 'hoyolab.detail';
  query_id: string;
  /** HoYoLAB 공식 마커(공개 포인트) ID. */
  point_id: number;
  nonce: string;
}

export interface HoyolabDetailResponse {
  v: typeof HOLDAPP_PROTOCOL;
  type: 'hoyolab.detail_response';
  query_id: string;
  ok: boolean;
  point_id?: number;
  label_id?: number | null;
  /** 팝업의 설명(`pre` 텍스트). 비어 있을 수 있다. */
  content?: string;
  /** 팝업 상단 이미지 URL. 비어 있으면 null. */
  img?: string | null;
  last_update_time?: string | null;
  error?: string;
}

export type BridgeToApp = HoyolabQueryResponse | HoyolabWriteResponse | HoyolabAccountResponse | HoyolabFocusResponse | HoyolabLabelsResponse | HoyolabLabelsWriteResponse | HoyolabDetailResponse | HoyolabLabelsChangedMessage;
export type AppToBridge = HoyolabQuery | HoyolabWriteRequest | HoyolabAccountQuery | HoyolabFocusRequest | HoyolabLabelsQuery | HoyolabLabelsWriteRequest | HoyolabDetailQuery;
