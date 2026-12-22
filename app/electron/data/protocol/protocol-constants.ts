// 버전 있는 엔진 프로토콜 상수.
export const PROTOCOL_VERSION = 2 as const;

export const MAP_ICON_KIND_LIST = ['waypoint', 'statue', 'domain', 'stronghold', 'palace', 'seal'] as const;
export type MapIconKind = typeof MAP_ICON_KIND_LIST[number];
export const MAP_ICON_KINDS: ReadonlySet<string> = new Set(MAP_ICON_KIND_LIST);
export const MAP_ICON_MAX_PER_FRAME = 200;
export const MAP_ICON_MAX_PER_KIND = 20;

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
  'app.set_minimap_fps',
  'app.invalidate_view',
  'app.select_window',
  'app.list_windows',
  'app.ping',
  'app.shutdown',
] as const;
