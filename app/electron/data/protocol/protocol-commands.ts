// 앱 → 엔진 명령 타입 정의.
import { PROTOCOL_VERSION } from './protocol-constants';
import type { MinimapAnchorCommand, RectF } from './protocol-messages';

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
