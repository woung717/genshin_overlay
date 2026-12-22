// 버전 있는 엔진 메시지 스키마와 런타임 검증.
import { PROTOCOL_VERSION, ENGINE_MESSAGE_TYPES, ENGINE_COMMAND_TYPES, MAP_ICON_KINDS, MAP_ICON_MAX_PER_FRAME, MAP_ICON_MAX_PER_KIND } from './protocol-constants';
import { ENGINE_STATES, ERROR_SCOPES, COORDINATE_SPACES, RECT_KINDS, type EngineMessage } from './protocol-game';
import type { EngineCommand } from './protocol-commands';
import {
  DETECTION_METHODS,
  LOCATION_MODES,
  PLAYER_STYLES,
  MINIMAP_CORRECTION_METHODS,
  MINIMAP_CLOSE_VERIFICATION_METHODS,
  MINIMAP_PLACE_METHODS,
  type RectF,
} from './protocol-messages';
import { isFiniteNumber, isNullablePositiveInt, isOptionalNullablePositiveInt, isRecord, nonNegativeInt, positiveInt } from '../number-guards';

export { PROTOCOL_VERSION, ENGINE_MESSAGE_TYPES, ENGINE_COMMAND_TYPES };
export { DETECTION_METHODS, LOCATION_MODES, PLAYER_STYLES, MINIMAP_CORRECTION_METHODS, MINIMAP_CLOSE_VERIFICATION_METHODS, MINIMAP_PLACE_METHODS } from './protocol-messages';
export { ENGINE_STATES, ERROR_SCOPES, COORDINATE_SPACES, RECT_KINDS } from './protocol-game';
export type {
  EngineHello,
  RectF,
  DetectionMessage,
  MapIconKind,
  MapIcon,
  LocationMessage,
  MinimapCalibrationMessage,
  MinimapCorrectionMessage,
  MinimapCloseVerificationMessage,
  MinimapPlaceMessage,
  MinimapAnchorCommand,
  MinimapMessage,
  MinimapResyncMessage,
} from './protocol-messages';
export type {
  StatusMessage,
  MinimapPlaceStats,
  ErrorMessage,
  GameWindowMessage,
  EngineMessage,
  GameWindowsMessage,
  EngineState,
} from './protocol-game';
export type {
  ConfigureCommand,
  SetSourceCommand,
  SelectWindowCommand,
  ListWindowsCommand,
  PingCommand,
  ShutdownCommand,
  StartCaptureCommand,
  StopCaptureCommand,
  SetMasksCommand,
  SetMapIconsCommand,
  SetLayerCommand,
  MinimapPlaceClearCommand,
  MinimapSelfCheckCommand,
  EngineCommand,
} from './protocol-commands';

export function isEngineMessage(x: unknown): x is EngineMessage {
  return validateEngineMessage(x).ok;
}

const MAX_PREVIEW_IMAGE_CHARS = 270_000;
const MAX_GAME_WINDOWS = 1_000;
const msgTypeSet = new Set<string>(ENGINE_MESSAGE_TYPES);

function engineMessageTypesIncludes(t: unknown): t is EngineMessage['type'] {
  return typeof t === 'string' && msgTypeSet.has(t);
}

const STATUS_STATES = new Set<string>(ENGINE_STATES);
const ERROR_SCOPE_SET = new Set<string>(ERROR_SCOPES);
const DETECTION_METHOD_SET = new Set<string>(DETECTION_METHODS);
const LOCATION_MODE_SET = new Set<string>(LOCATION_MODES);
const PLAYER_STYLE_SET = new Set<string>(PLAYER_STYLES);
const CORRECTION_METHOD_SET = new Set<string>(MINIMAP_CORRECTION_METHODS);
const CLOSE_VERIFICATION_METHOD_SET = new Set<string>(MINIMAP_CLOSE_VERIFICATION_METHODS);
const PLACE_METHOD_SET = new Set<string>(MINIMAP_PLACE_METHODS);
const COORDINATE_SPACE_SET = new Set<string>(COORDINATE_SPACES);
const RECT_KIND_SET = new Set<string>(RECT_KINDS);

export function validateEngineMessage(msg: unknown): { ok: true; value: EngineMessage } | { ok: false; reason: string } {
  const fail = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });
  if (!isRecord(msg)) return fail('not an object');
  const m = msg;
  if (m.v !== PROTOCOL_VERSION) return fail(`unsupported protocol v=${String(m.v)}`);
  if (!engineMessageTypesIncludes(m.type)) return fail(`unknown type ${String(m.type)}`);
  if (!nonNegativeInt(m.seq)) return fail('bad seq');
  const rect = (r: unknown): r is RectF => {
    if (!isRecord(r)) return false;
    return ['x', 'y', 'width', 'height'].every((k) => isFiniteNumber(r[k]))
      && Number(r.width) >= 0 && Number(r.height) >= 0;
  };
  function optionalFinite(value: unknown): boolean {
    return value === undefined || isFiniteNumber(value);
  }

  function optionalStringOrNull(value: unknown): boolean {
    return value === undefined || value === null || typeof value === 'string';
  }

  function optionalBoolean(value: unknown): boolean {
    return value === undefined || typeof value === 'boolean';
  }
  switch (m.type) {
    case 'engine.location': {
      if (m.captured_at !== undefined && (!isFiniteNumber(m.captured_at) || Number(m.captured_at) <= 0)) return fail('invalid capture timestamp');
      if (m.timings !== undefined) {
        const timings = m.timings;
        if (!isRecord(timings) || !['capture_ms', 'detect_ms', 'match_ms'].every((k) => isFiniteNumber(timings[k]) && Number(timings[k]) >= 0)) {
          return fail('invalid timings');
        }
      }
      if (!Array.isArray(m.affine) || m.affine.length !== 6 || !m.affine.every(isFiniteNumber)) return fail('location.affine must be 6 finite numbers');
      if (!isFiniteNumber(m.zoom) || m.zoom <= 0 || !nonNegativeInt(m.inliers)) return fail('location metrics invalid');
      if (!isFiniteNumber(m.score) || m.score < 0 || m.score > 1 || !isNullablePositiveInt(m.floor_id) || !isNullablePositiveInt(m.map_id) || typeof m.seeded !== 'boolean') return fail('location scope invalid');
      if (m.layer_known !== undefined && typeof m.layer_known !== 'boolean') return fail('layer_known invalid');
      if (m.generation !== undefined && !nonNegativeInt(m.generation)) return fail('location generation invalid');
      if (m.mode !== undefined && !LOCATION_MODE_SET.has(String(m.mode))) return fail('location mode invalid');
      if (!optionalStringOrNull(m.flow_failure) || !optionalStringOrNull(m.anchor_failure)) return fail('location failure fields invalid');
      if (m.reason !== undefined && typeof m.reason !== 'string') return fail('location reason invalid');
      if (!optionalBoolean(m.provisional)) return fail('location provisional invalid');
      if (m.player !== undefined) {
        if (!isRecord(m.player)) return fail('location.player invalid');
        const p = m.player;
        if (!isFiniteNumber(p.x) || !isFiniteNumber(p.y) || !isFiniteNumber(p.radius) || Number(p.radius) <= 0 || !isFiniteNumber(p.score)) return fail('location.player invalid');
        if (!optionalFinite(p.cyan) || !optionalFinite(p.dark) || !optionalFinite(p.gold)) return fail('location.player metrics invalid');
        if (p.style !== undefined && !PLAYER_STYLE_SET.has(String(p.style))) return fail('location.player style invalid');
      }
      if (m.icons !== undefined) {
        if (!Array.isArray(m.icons) || m.icons.length > MAP_ICON_MAX_PER_FRAME) return fail('location.icons invalid');
        const perKind = new Map<string, number>();
        for (const icon of m.icons) {
          if (!isRecord(icon)) return fail('location.icons invalid');
          if (typeof icon.kind !== 'string' || !MAP_ICON_KINDS.has(icon.kind)) return fail('location.icons kind invalid');
          if (!isFiniteNumber(icon.x) || Number(icon.x) < 0 || !isFiniteNumber(icon.y) || Number(icon.y) < 0) return fail('location.icons position invalid');
          if (!isFiniteNumber(icon.confidence) || Number(icon.confidence) < 0 || Number(icon.confidence) > 1) return fail('location.icons confidence invalid');
          const count = (perKind.get(icon.kind) ?? 0) + 1;
          if (count > MAP_ICON_MAX_PER_KIND) return fail('location.icons too many per kind');
          perKind.set(icon.kind, count);
        }
      }
      break;
    }
    case 'engine.detection':
      if (typeof m.map_open !== 'boolean' || !DETECTION_METHOD_SET.has(String(m.method))
        || !isFiniteNumber(m.score) || m.score < 0 || m.score > 1
        || !nonNegativeInt(m.open_frames) || !nonNegativeInt(m.close_frames)
        || !Array.isArray(m.masked_regions) || !m.masked_regions.every(rect)
        || !optionalBoolean(m.menu_open) || !optionalBoolean(m.resumed)) {
        return fail('detection invalid');
      }
      break;
    case 'engine.minimap': {
      if (typeof m.visible !== 'boolean' || typeof m.lost !== 'boolean') return fail('minimap state invalid');
      if (m.hud !== undefined && typeof m.hud !== 'boolean') return fail('minimap hud invalid');
      if (m.reason !== undefined && typeof m.reason !== 'string') return fail('minimap reason invalid');
      const c = m.circle;
      if (!isRecord(c) || !['x', 'y', 'radius'].every((k) => isFiniteNumber(c[k])) || Number(c.radius) < 0 || (m.visible === true && Number(c.radius) <= 0)) return fail('minimap circle invalid');
      if (!isFiniteNumber(m.dx) || !isFiniteNumber(m.dy)) return fail('minimap tracking invalid');
      if (m.session !== undefined && !nonNegativeInt(m.session)) return fail('minimap session invalid');
      if (m.captured_at !== undefined && (!isFiniteNumber(m.captured_at) || Number(m.captured_at) <= 0)) return fail('minimap timestamp invalid');
      if (m.calibration !== undefined) {
        const cal = m.calibration;
        if (!isRecord(cal) || typeof cal.ok !== 'boolean') return fail('minimap calibration invalid');
        if (cal.ok) {
          if (!isFiniteNumber(cal.scale) || Number(cal.scale) <= 0 || !isFiniteNumber(cal.anchor_x) || !isFiniteNumber(cal.anchor_y)) return fail('minimap calibration pose invalid');
          if (!nonNegativeInt(cal.inliers) || !isFiniteNumber(cal.score) || !isFiniteNumber(cal.rotation)) return fail('minimap calibration metrics invalid');
          if (!positiveInt(cal.map_id)) return fail('minimap calibration scope invalid');
          if (!isNullablePositiveInt(cal.floor_id)) return fail('minimap calibration floor invalid');
          if (!isFiniteNumber(cal.dx) || !isFiniteNumber(cal.dy)) return fail('minimap calibration track invalid');
        } else if (typeof cal.reason !== 'string') return fail('minimap calibration reason invalid');
      }
      if (m.correction !== undefined) {
        const corr = m.correction;
        if (!isRecord(corr)) return fail('minimap correction invalid');
        if (!positiveInt(corr.id)) return fail('minimap correction id invalid');
        if (!CORRECTION_METHOD_SET.has(String(corr.method))) return fail('minimap correction method invalid');
        if (!isFiniteNumber(corr.scale_factor) || Number(corr.scale_factor) < .25 || Number(corr.scale_factor) > 4) return fail('minimap correction scale invalid');
        if (!Array.isArray(corr.center_shift) || corr.center_shift.length !== 2 || !corr.center_shift.every(isFiniteNumber)) return fail('minimap correction shift invalid');
        const ref = corr.reference_track;
        if (!isRecord(ref) || !isFiniteNumber(ref.dx) || !isFiniteNumber(ref.dy)) return fail('minimap correction reference track invalid');
        if (!nonNegativeInt(corr.reference_session)) return fail('minimap correction session invalid');
        if (!isOptionalNullablePositiveInt(corr.map_id)) return fail('minimap correction map invalid');
        if (!isOptionalNullablePositiveInt(corr.floor_id)) return fail('minimap correction floor invalid');
        if (!nonNegativeInt(corr.inliers)) return fail('minimap correction inliers invalid');
        if (!isFiniteNumber(corr.rotation) || !isFiniteNumber(corr.score)) return fail('minimap correction metrics invalid');
        if (corr.captured_at !== undefined && (!isFiniteNumber(corr.captured_at) || Number(corr.captured_at) <= 0)) return fail('minimap correction timestamp invalid');
      }
      if (m.resync !== undefined) {
        const r = m.resync;
        if (!isRecord(r)) return fail('minimap resync invalid');
        if (!positiveInt(r.id)) return fail('minimap resync id invalid');
        if (!nonNegativeInt(r.session)) return fail('minimap resync session invalid');
        if (!positiveInt(r.map_id)) return fail('minimap resync map invalid');
        if (!isNullablePositiveInt(r.floor_id)) return fail('minimap resync floor invalid');
        if (!isFiniteNumber(r.x) || !isFiniteNumber(r.y)) return fail('minimap resync position invalid');
        if (!isFiniteNumber(r.scale) || Number(r.scale) <= 0) return fail('minimap resync scale invalid');
        if (!Array.isArray(r.shift) || r.shift.length !== 2 || !r.shift.every(isFiniteNumber)) return fail('minimap resync shift invalid');
        if (!nonNegativeInt(r.inliers) || !isFiniteNumber(r.score)) return fail('minimap resync metrics invalid');
        if (r.captured_at !== undefined && (!isFiniteNumber(r.captured_at) || Number(r.captured_at) <= 0)) return fail('minimap resync timestamp invalid');
      }
      if (m.close_verify !== undefined) {
        const cv = m.close_verify;
        if (!isRecord(cv)) return fail('minimap close verification invalid');
        if (cv.ok !== true && cv.ok !== false && cv.ok !== null) return fail('minimap close verification state invalid');
        if (cv.ok === true) {
          if (!CLOSE_VERIFICATION_METHOD_SET.has(String(cv.method))) return fail('minimap close verification method invalid');
          if (!isFiniteNumber(cv.scale_factor) || Number(cv.scale_factor) < .25 || Number(cv.scale_factor) > 4) return fail('minimap close verification scale invalid');
          if (!Array.isArray(cv.center_shift) || cv.center_shift.length !== 2 || !cv.center_shift.every(isFiniteNumber)) return fail('minimap close verification shift invalid');
          if (!nonNegativeInt(cv.inliers) || !isFiniteNumber(cv.score)) return fail('minimap close verification metrics invalid');
        } else if (typeof cv.reason !== 'string') return fail('minimap close verification reason invalid');
        if (cv.reference_track !== undefined) {
          const ref = cv.reference_track;
          if (!isRecord(ref) || !isFiniteNumber(ref.dx) || !isFiniteNumber(ref.dy)) return fail('minimap close verification track invalid');
        }
        if (cv.reference_session !== undefined && !nonNegativeInt(cv.reference_session)) return fail('minimap close verification session invalid');
        if (!isOptionalNullablePositiveInt(cv.map_id)) return fail('minimap close verification map invalid');
        if (!isOptionalNullablePositiveInt(cv.floor_id)) return fail('minimap close verification floor invalid');
      }
      break;
    }
    case 'engine.minimap.place': {
      if (!nonNegativeInt(m.session)) return fail('minimap place session invalid');
      if (typeof m.cache_id !== 'string' || m.cache_id.length === 0 || m.cache_id.length > 200) return fail('minimap place cache id invalid');
      if (!positiveInt(m.map_id)) return fail('minimap place map invalid');
      if (!isNullablePositiveInt(m.floor_id)) return fail('minimap place floor invalid');
      if (!isFiniteNumber(m.x) || !isFiniteNumber(m.y)) return fail('minimap place position invalid');
      if (!isFiniteNumber(m.scale) || Number(m.scale) <= 0) return fail('minimap place scale invalid');
      if (m.scale_1920 !== undefined && (!isFiniteNumber(m.scale_1920) || Number(m.scale_1920) <= 0)) return fail('minimap place scale1920 invalid');
      if (!PLACE_METHOD_SET.has(String(m.method))) return fail('minimap place method invalid');
      if (!nonNegativeInt(m.inliers)) return fail('minimap place inliers invalid');
      if (!isFiniteNumber(m.score) || !isFiniteNumber(m.rotation)) return fail('minimap place metrics invalid');
      if (m.stable !== true) return fail('minimap place stable invalid');
      if (m.captured_at !== undefined && (!isFiniteNumber(m.captured_at) || Number(m.captured_at) <= 0)) return fail('minimap place timestamp invalid');
      break;
    }
    case 'engine.game_window': {
      if (m.pid !== undefined && !positiveInt(m.pid)) return fail('game_window.pid invalid');
      if (m.window_id !== undefined && typeof m.window_id !== 'string') return fail('game_window.window_id invalid');
      if (typeof m.window_title !== 'string') return fail('game_window.window_title invalid');
      if (typeof m.reason !== 'string' && m.reason !== null) return fail('game_window.reason invalid');
      if (m.rect_kind !== undefined && !RECT_KIND_SET.has(String(m.rect_kind))) return fail('game_window.rect_kind invalid');
      if (m.preview !== undefined && (typeof m.preview !== 'string' || m.preview.length > MAX_PREVIEW_IMAGE_CHARS || !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(m.preview) || !positiveInt(m.pid) || !isFiniteNumber(m.preview_at) || Number(m.preview_at) <= 0)) {
        return fail('invalid game preview');
      }
      if (m.preview_at !== undefined && (!isFiniteNumber(m.preview_at) || Number(m.preview_at) <= 0)) return fail('game_window.preview_at invalid');
      if (!rect(m.content_rect) || typeof m.ok !== 'boolean' || typeof m.visible !== 'boolean' || typeof m.minimized !== 'boolean') return fail('game_window.content_rect or state invalid');
      if (!isFiniteNumber(m.scale_x) || m.scale_x <= 0 || !isFiniteNumber(m.scale_y) || m.scale_y <= 0) return fail('game_window.scale invalid');
      if (m.coordinate_space !== undefined && !COORDINATE_SPACE_SET.has(String(m.coordinate_space))) return fail('coordinate_space invalid');
      if (m.active !== undefined && typeof m.active !== 'boolean') return fail('game_window.active invalid');
      for (const k of ['capture_width', 'capture_height']) if (m[k] !== undefined && (!isFiniteNumber(m[k]) || Number(m[k]) <= 0)) return fail('capture size invalid');
      break;
    }
    case 'engine.game_windows': {
      if (!Array.isArray(m.windows) || m.windows.length > MAX_GAME_WINDOWS) return fail('game_windows invalid');
      const validWindow = (w: unknown): boolean => {
        if (!isRecord(w)) return false;
        if (typeof w.title !== 'string' || typeof w.process_name !== 'string' || !positiveInt(w.pid)) return false;
        if (typeof w.visible !== 'boolean' || typeof w.minimized !== 'boolean') return false;
        if (w.content_rect !== null && !rect(w.content_rect)) return false;
        if (w.window_id !== undefined && typeof w.window_id !== 'string') return false;
        if (w.coordinate_space !== undefined && !COORDINATE_SPACE_SET.has(String(w.coordinate_space))) return false;
        if (w.rect_kind !== undefined && !RECT_KIND_SET.has(String(w.rect_kind))) return false;
        if (w.active !== undefined && typeof w.active !== 'boolean') return false;
        return true;
      };
      if (!m.windows.every(validWindow)) return fail('game_windows invalid');
      break;
    }
    case 'engine.status': {
      if (!STATUS_STATES.has(String(m.state)) || typeof m.detail !== 'string' || !isFiniteNumber(m.fps) || m.fps < 0) return fail('status invalid');
      if (m.capture_enabled !== undefined && typeof m.capture_enabled !== 'boolean') return fail('status capture_enabled invalid');
      for (const key of ['frame_count', 'last_frame_at', 'frame_width', 'frame_height', 'detection_score', 'match_count']) {
        if (m[key] !== undefined && (!isFiniteNumber(m[key]) || Number(m[key]) < 0)) return fail('invalid telemetry');
      }
      if (m.minimap_place !== undefined) {
        const place = m.minimap_place;
        if (!isRecord(place) || !['entries', 'lookups', 'hits', 'restores'].every((k) => nonNegativeInt(place[k]))) return fail('status minimap_place invalid');
        if (place.last_reason !== undefined && typeof place.last_reason !== 'string') return fail('status minimap_place reason invalid');
        if (place.disk !== undefined && typeof place.disk !== 'boolean') return fail('status minimap_place disk invalid');
      }
      break;
    }
    case 'engine.error':
      if (typeof m.message !== 'string' || typeof m.scope !== 'string' || !ERROR_SCOPE_SET.has(m.scope) || !isRecord(m.circumstance)) return fail('error.message missing');
      break;
    case 'engine.hello':
      if (['python', 'cv2', 'numpy', 'engine'].some((k) => typeof m[k] !== 'string')) return fail('hello invalid');
      break;
  }
  return { ok: true, value: m as unknown as EngineMessage };
}
