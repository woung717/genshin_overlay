// 앱 → 엔진 명령 타입 정의.
import { PROTOCOL_VERSION, ENGINE_COMMAND_TYPES } from './protocol-constants';
import { isFiniteNumber, isOptionalNullablePositiveInt, isRecord, nonNegativeInt, positiveInt } from '../number-guards';
import { MINIMAP_ANCHOR_SOURCES } from '../../map/minimap/types';
import type { MinimapAnchorCommand, RectF } from './protocol-messages';

export interface ConfigureCommand {
  v: typeof PROTOCOL_VERSION;
  type: 'app.configure';
  config: {
    template_dir: string;
    index_paths: { map: string; floors?: string; floors_json?: string };
    atlas_path: string;
    capture_source: 'window' | 'fixture';
    fps: number;
    /** 미니맵 이동 추적 캡처 fps. 엔진에서 30~60 범위로 제한한다. */
    minimap_fps?: number;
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
export interface SetMinimapFpsCommand { v: typeof PROTOCOL_VERSION; type: 'app.set_minimap_fps'; fps: number }

export type EngineCommand =
  | {v:typeof PROTOCOL_VERSION;type:'app.invalidate_view'}
  | MinimapPlaceClearCommand
  | MinimapSelfCheckCommand
  | SetMinimapFpsCommand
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

const cmdTypeSet = new Set<string>(ENGINE_COMMAND_TYPES);
function optionalString(value: unknown): boolean {
  return value === undefined || typeof value === 'string';
}

function optionalBoolean(value: unknown): boolean {
  return value === undefined || typeof value === 'boolean';
}

function optionalFinite(value: unknown): boolean {
  return value === undefined || isFiniteNumber(value);
}

function isCaptureSource(value: unknown): boolean {
  return value === 'window' || value === 'fixture';
}

function isCommandRect(r: unknown): boolean {
  if (!isRecord(r)) return false;
  const coordinatesFinite = ['x', 'y', 'width', 'height'].every((key) => isFiniteNumber(r[key]));
  return coordinatesFinite && Number(r.width) >= 0 && Number(r.height) >= 0;
}

function isMinimapSelfCheckCommand(x: Record<string, unknown>): boolean {
  if (typeof x.enabled !== 'boolean') return false;
  return x.interval_s === undefined || (isFiniteNumber(x.interval_s) && Number(x.interval_s) > 0);
}

const ANCHOR_SOURCES = new Set<string>(MINIMAP_ANCHOR_SOURCES);

function isOptionalAnchorSource(value: unknown): boolean {
  return value === undefined || ANCHOR_SOURCES.has(String(value));
}

function isOptionalPositiveScale(value: unknown): boolean {
  return value === undefined || (isFiniteNumber(value) && Number(value) > 0);
}

function isMinimapAnchorCommand(x: Record<string, unknown>): boolean {
  return typeof x.anchored === 'boolean' && optionalBoolean(x.enabled)
    && isOptionalNullablePositiveInt(x.map_id) && isOptionalNullablePositiveInt(x.floor_id)
    && optionalFinite(x.x) && optionalFinite(x.y)
    && isOptionalPositiveScale(x.scale)
    && optionalBoolean(x.scale_verified) && isOptionalAnchorSource(x.source);
}

function isConfigureTracker(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (!nonNegativeInt(value.open_frames) || !nonNegativeInt(value.close_frames)) return false;
  return ['open_score', 'close_score', 'max_fps_when_idle']
    .every((key) => isFiniteNumber(value[key]) && Number(value[key]) >= 0);
}

function isConfigureIndexPaths(value: unknown): boolean {
  return isRecord(value) && typeof value.map === 'string'
    && optionalString(value.floors) && optionalString(value.floors_json);
}

function areOptionalConfigureFieldsValid(config: Record<string, unknown>): boolean {
  const stringFields = ['fixture_dir', 'fixture_manifest', 'window_hint', 'map_regions_path', 'minimap_place_dir'];
  if (!stringFields.every((key) => optionalString(config[key]))) return false;
  const booleanFields = ['capture_excludes_overlay', 'map_icons_enabled', 'minimap_place_cache'];
  return booleanFields.every((key) => optionalBoolean(config[key]));
}

function isConfigureCommand(x: Record<string, unknown>): boolean {
  const config = x.config;
  if (!isRecord(config)) return false;
  if (typeof config.template_dir !== 'string' || typeof config.atlas_path !== 'string') return false;
  if (!isConfigureIndexPaths(config.index_paths) || !isCaptureSource(config.capture_source)) return false;
  if (!isFiniteNumber(config.fps) || Number(config.fps) <= 0) return false;
  if (config.minimap_fps !== undefined && (!isFiniteNumber(config.minimap_fps) || Number(config.minimap_fps) <= 0)) return false;
  if (!isConfigureTracker(config.tracker)) return false;
  if (config.settle_ms !== undefined && (!isFiniteNumber(config.settle_ms) || Number(config.settle_ms) < 0)) return false;
  return areOptionalConfigureFieldsValid(config);
}

const APP_COMMAND_SIMPLE = new Set([
  'app.invalidate_view', 'app.minimap_place_clear', 'app.stop_capture', 'app.shutdown', 'app.list_windows',
]);

const APP_COMMAND_VALIDATORS: Record<string, (x: Record<string, unknown>) => boolean> = {
  'app.ping': (x) => isFiniteNumber(x.t),
  'app.start_capture': (x) => isCaptureSource(x.source),
  'app.set_source': (x) => isCaptureSource(x.source) && optionalString(x.window_title_hint) && optionalString(x.fixture_key),
  'app.select_window': (x) => positiveInt(x.pid) && typeof x.title === 'string' && optionalString(x.window_id),
  'app.set_masks': (x) => Array.isArray(x.rects) && x.rects.every(isCommandRect),
  'app.set_map_icons': (x) => typeof x.enabled === 'boolean',
  'app.set_layer': (x) => (x.mode === 'auto' || x.mode === 'surface' || x.mode === 'floor')
    && isOptionalNullablePositiveInt(x.map_id) && isOptionalNullablePositiveInt(x.floor_id),
  'app.minimap_self_check': isMinimapSelfCheckCommand,
  'app.set_minimap_fps': (x) => isFiniteNumber(x.fps) && Number(x.fps) > 0,
  'app.minimap_anchor': isMinimapAnchorCommand,
  'app.configure': isConfigureCommand,
};

export function isAppCommand(x: unknown): x is EngineCommand {
  if (!isRecord(x) || x.v !== PROTOCOL_VERSION || typeof x.type !== 'string' || !cmdTypeSet.has(x.type)) return false;
  if (APP_COMMAND_SIMPLE.has(x.type)) return true;
  const validate = APP_COMMAND_VALIDATORS[x.type];
  return Boolean(validate && validate(x));
}
