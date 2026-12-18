// 게임 창/상태 메시지와 엔진 메시지 유니온.
import { PROTOCOL_VERSION } from './protocol-constants';
import type { DetectionMessage, EngineHello, LocationMessage, MinimapMessage, MinimapPlaceMessage, RectF } from './protocol-messages';

export const ENGINE_STATES = ['starting', 'idle', 'capturing', 'primary_ok', 'tracking', 'map_open_no_position', 'failed'] as const;
export type EngineState = typeof ENGINE_STATES[number];
export const ERROR_SCOPES = ['capture', 'detect', 'match', 'config', 'protocol', 'window'] as const;
export type ErrorScope = typeof ERROR_SCOPES[number];
export const COORDINATE_SPACES = ['dip', 'physical'] as const;
export type CoordinateSpace = typeof COORDINATE_SPACES[number];
export const RECT_KINDS = ['client', 'window', 'cropped'] as const;
export type RectKind = typeof RECT_KINDS[number];

export interface StatusMessage {
  v: typeof PROTOCOL_VERSION;
  type: 'engine.status';
  seq: number;
  capture_enabled?: boolean; frame_count?: number; last_frame_at?: number;
  frame_width?: number; frame_height?: number; detection_score?: number; match_count?:number;
  state: EngineState;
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
  scope: ErrorScope;
  message: string;
  circumstance: Record<string, unknown>;
}

export interface GameWindowMessage {
  v: typeof PROTOCOL_VERSION;
  type: 'engine.game_window';
  seq: number;
  pid?:number;preview?:string;preview_at?:number;
  window_title: string;
  coordinate_space?: CoordinateSpace;
  window_id?: string;
  active?: boolean;
  rect_kind?: RectKind;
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
    coordinate_space?: CoordinateSpace;
    rect_kind?: RectKind;
    active?: boolean;
    visible: boolean;
    minimized: boolean;
    content_rect: RectF | null;
  }>;
}
