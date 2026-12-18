// store 이벤트/스냅샷 payload를 렌더러 store 타입으로 검증·정규화한다.
import { CAPTURE_SELECTIONS, type CaptureDiagnostics } from '../../../electron/capture/capture-status';
import { COORDINATE_SPACES } from '../../../electron/data/protocol/protocol-game';
import { isEngineState } from '../../control/model/controlSnapshot';
import type {
  AppState, GameWindowEntry, LabelMeta, OverlayPanelState, ProfileInfo,
} from '../../store';
import { isFiniteNumberValue } from './sanitizeShared';

export function isRecordLike(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isNullableFinite(value: unknown): value is number | null {
  return value === null || isFiniteNumberValue(value);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

export function parseProfileInfo(value: unknown): ProfileInfo | null {
  if (!isRecordLike(value)) return null;
  if (typeof value.id !== 'string' || typeof value.name !== 'string') return null;
  if (value.kind !== 'local' && value.kind !== 'sync') return null;
  if (!isNullableString(value.account_id)) return null;
  return { id: value.id, name: value.name, kind: value.kind, account_id: value.account_id };
}

export function parseProfiles(value: unknown): ProfileInfo[] | null {
  if (!Array.isArray(value)) return null;
  const result: ProfileInfo[] = [];
  for (const row of value) {
    const profile = parseProfileInfo(row);
    if (!profile) return null;
    result.push(profile);
  }
  return result;
}

export function parseProfileEpoch(value: unknown): number | null {
  if (!isFiniteNumberValue(value) || !Number.isSafeInteger(value) || value < 0) return null;
  return value;
}

function parseBooleanRecord(value: unknown): Record<string, boolean> | null {
  if (!isRecordLike(value)) return null;
  const result: Record<string, boolean> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== 'boolean') return null;
    result[key] = entry;
  }
  return result;
}

export function parseFilters(value: unknown): Record<string, boolean> | null {
  return parseBooleanRecord(value);
}

export function parsePanelState(value: unknown): OverlayPanelState | null {
  if (!isRecordLike(value)) return null;
  if (!isFiniteNumberValue(value.opacity) || !isFiniteNumberValue(value.markerSize)) return null;
  if (typeof value.hideCollected !== 'boolean') return null;
  const panel: OverlayPanelState = {
    opacity: value.opacity,
    markerSize: value.markerSize,
    hideCollected: value.hideCollected,
  };
  if (value.regionFilters !== undefined) {
    const regionFilters = parseBooleanRecord(value.regionFilters);
    if (!regionFilters) return null;
    panel.regionFilters = regionFilters;
  }
  if (value.treeExpanded !== undefined) {
    const treeExpanded = parseBooleanRecord(value.treeExpanded);
    if (!treeExpanded) return null;
    panel.treeExpanded = treeExpanded;
  }
  return panel;
}

export type CountsState = { total: number; collected: number };

/** null은 명시적 초기화, undefined는 형식 오류(무시). */
export function parseCounts(value: unknown): CountsState | null | undefined {
  if (value === null) return null;
  if (!isRecordLike(value)) return undefined;
  if (!isFiniteNumberValue(value.total) || !isFiniteNumberValue(value.collected)) return undefined;
  return { total: value.total, collected: value.collected };
}

export function parseCollapsed(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

function parseContentRect(value: unknown): GameWindowEntry['content_rect'] | undefined {
  if (value === null) return null;
  if (!isRecordLike(value)) return undefined;
  if (!isFiniteNumberValue(value.x) || !isFiniteNumberValue(value.y)) return undefined;
  if (!isFiniteNumberValue(value.width) || !isFiniteNumberValue(value.height)) return undefined;
  return { x: value.x, y: value.y, width: value.width, height: value.height };
}

const COORDINATE_SPACE_SET: ReadonlySet<string> = new Set(COORDINATE_SPACES);

function isCoordinateSpace(value: unknown): value is NonNullable<GameWindowEntry['coordinate_space']> {
  return typeof value === 'string' && COORDINATE_SPACE_SET.has(value);
}

function parseGameWindowOptionalFields(value: Record<string, unknown>): Partial<GameWindowEntry> | null {
  const optional: Partial<GameWindowEntry> = {};
  if (value.window_id !== undefined) {
    if (typeof value.window_id !== 'string') return null;
    optional.window_id = value.window_id;
  }
  if (value.coordinate_space !== undefined) {
    if (!isCoordinateSpace(value.coordinate_space)) return null;
    optional.coordinate_space = value.coordinate_space;
  }
  if (value.active !== undefined) {
    if (typeof value.active !== 'boolean') return null;
    optional.active = value.active;
  }
  return optional;
}

function parseGameWindowBase(value: Record<string, unknown>): GameWindowEntry | null {
  if (typeof value.title !== 'string' || typeof value.process_name !== 'string') return null;
  if (!isFiniteNumberValue(value.pid)) return null;
  if (typeof value.visible !== 'boolean' || typeof value.minimized !== 'boolean') return null;
  const contentRect = parseContentRect(value.content_rect);
  if (contentRect === undefined) return null;
  return {
    title: value.title,
    process_name: value.process_name,
    pid: value.pid,
    visible: value.visible,
    minimized: value.minimized,
    content_rect: contentRect,
  };
}

function parseGameWindow(value: unknown): GameWindowEntry | null {
  if (!isRecordLike(value)) return null;
  const base = parseGameWindowBase(value);
  if (!base) return null;
  const optional = parseGameWindowOptionalFields(value);
  if (!optional) return null;
  return { ...base, ...optional };
}

export function parseGameWindows(value: unknown): GameWindowEntry[] | null {
  if (!Array.isArray(value)) return null;
  const result: GameWindowEntry[] = [];
  for (const row of value) {
    const entry = parseGameWindow(row);
    if (!entry) return null;
    result.push(entry);
  }
  return result;
}

function parseCaptureSelected(value: unknown): CaptureDiagnostics['selected'] | undefined {
  if (value === null) return null;
  if (!isRecordLike(value) || !isFiniteNumberValue(value.pid) || typeof value.title !== 'string') return undefined;
  if (value.window_id !== undefined && typeof value.window_id !== 'string') return undefined;
  return {
    pid: value.pid,
    title: value.title,
    ...(value.window_id !== undefined ? { window_id: value.window_id } : {}),
  };
}

function parseCaptureWindow(value: unknown): CaptureDiagnostics['window'] | undefined {
  if (value === null) return null;
  if (!isRecordLike(value)) return undefined;
  if (typeof value.visible !== 'boolean' || typeof value.minimized !== 'boolean') return undefined;
  if (value.active !== undefined && typeof value.active !== 'boolean') return undefined;
  if (value.reason !== undefined && value.reason !== null && typeof value.reason !== 'string') return undefined;
  return {
    visible: value.visible,
    minimized: value.minimized,
    ...(value.active !== undefined ? { active: value.active } : {}),
    ...(value.reason !== undefined ? { reason: value.reason } : {}),
  };
}

function parseCaptureEvents(value: unknown): CaptureDiagnostics['events'] | undefined {
  if (!Array.isArray(value)) return undefined;
  const events: CaptureDiagnostics['events'] = [];
  for (const row of value) {
    if (!isRecordLike(row) || !isFiniteNumberValue(row.at) || typeof row.text !== 'string') return undefined;
    events.push({ at: row.at, text: row.text });
  }
  return events;
}

const CAPTURE_SELECTION_SET: ReadonlySet<string> = new Set(CAPTURE_SELECTIONS);

function isCaptureSelection(value: unknown): value is CaptureDiagnostics['selection'] {
  return typeof value === 'string' && CAPTURE_SELECTION_SET.has(value);
}

function parseCaptureSelection(value: Record<string, unknown>): Pick<CaptureDiagnostics, 'selected' | 'selection'> | null {
  if (!isCaptureSelection(value.selection)) return null;
  const selected = parseCaptureSelected(value.selected);
  if (selected === undefined) return null;
  return { selected, selection: value.selection };
}

function parseCaptureCore(value: Record<string, unknown>): Pick<
  CaptureDiagnostics,
  'engineReady' | 'engineState' | 'detail' | 'frames' | 'lastFrameAt' | 'width' | 'height'
> | null {
  if (!isEngineState(value.engineState)) return null;
  if (typeof value.engineReady !== 'boolean' || typeof value.detail !== 'string') return null;
  if (!isFiniteNumberValue(value.frames) || !isFiniteNumberValue(value.lastFrameAt)) return null;
  if (!isFiniteNumberValue(value.width) || !isFiniteNumberValue(value.height)) return null;
  return {
    engineReady: value.engineReady,
    engineState: value.engineState,
    detail: value.detail,
    frames: value.frames,
    lastFrameAt: value.lastFrameAt,
    width: value.width,
    height: value.height,
  };
}

function parseCaptureView(value: Record<string, unknown>): Pick<
  CaptureDiagnostics,
  'requested' | 'window' | 'mapOpen' | 'located' | 'mapId' | 'floorId'
  | 'score' | 'markers' | 'overlayVisible' | 'testUntil' | 'events'
> | null {
  if (typeof value.requested !== 'boolean') return null;
  const window = parseCaptureWindow(value.window);
  if (window === undefined) return null;
  if (typeof value.mapOpen !== 'boolean' || typeof value.located !== 'boolean') return null;
  if (!isNullableFinite(value.mapId) || !isNullableFinite(value.floorId)) return null;
  if (!isFiniteNumberValue(value.score) || !isFiniteNumberValue(value.markers)) return null;
  if (typeof value.overlayVisible !== 'boolean' || !isFiniteNumberValue(value.testUntil)) return null;
  const events = parseCaptureEvents(value.events);
  if (events === undefined) return null;
  return {
    requested: value.requested,
    window,
    mapOpen: value.mapOpen,
    located: value.located,
    mapId: value.mapId,
    floorId: value.floorId,
    score: value.score,
    markers: value.markers,
    overlayVisible: value.overlayVisible,
    testUntil: value.testUntil,
    events,
  };
}

export function parseCaptureDiagnostics(value: unknown): CaptureDiagnostics | null {
  if (!isRecordLike(value)) return null;
  if (value.revision !== undefined && !isFiniteNumberValue(value.revision)) return null;
  if (value.inputError !== undefined && typeof value.inputError !== 'string') return null;
  const selection = parseCaptureSelection(value);
  if (!selection) return null;
  const core = parseCaptureCore(value);
  if (!core) return null;
  const view = parseCaptureView(value);
  if (!view) return null;
  const result: CaptureDiagnostics = { ...selection, ...core, ...view };
  if (value.revision !== undefined) result.revision = value.revision;
  if (value.inputError !== undefined) result.inputError = value.inputError;
  return result;
}

function parseMapRequiredFields(value: Record<string, unknown>): AppState['map'] | null {
  if (typeof value.open !== 'boolean' || typeof value.located !== 'boolean') return null;
  if (!isNullableFinite(value.zoom) || !isNullableFinite(value.floor) || !isNullableFinite(value.map_id)) return null;
  return {
    open: value.open,
    located: value.located,
    zoom: value.zoom ?? null,
    floor: value.floor ?? null,
    map_id: value.map_id ?? null,
  };
}

function applyMapOptionalFields(value: Record<string, unknown>, map: AppState['map']): boolean {
  if (value.captured_at !== undefined) {
    if (!isFiniteNumberValue(value.captured_at)) return false;
    map.captured_at = value.captured_at;
  }
  if (value.marker_zoom_scale !== undefined) {
    if (!isFiniteNumberValue(value.marker_zoom_scale)) return false;
    map.marker_zoom_scale = value.marker_zoom_scale;
  }
  return true;
}

export function parseMapViewState(value: unknown): AppState['map'] | null {
  if (!isRecordLike(value)) return null;
  const map = parseMapRequiredFields(value);
  if (!map) return null;
  if (!applyMapOptionalFields(value, map)) return null;
  return map;
}

function parseLabelRegions(value: unknown): LabelMeta['regions'] | null | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) return null;
  const regions: NonNullable<LabelMeta['regions']> = [];
  for (const row of value) {
    if (!isRecordLike(row)) return null;
    if (!isFiniteNumberValue(row.map_id) || !isFiniteNumberValue(row.area_id) || typeof row.name !== 'string') return null;
    regions.push({ map_id: row.map_id, area_id: row.area_id, name: row.name });
  }
  return regions;
}

export function parseLabels(value: unknown): LabelMeta[] | null {
  if (!Array.isArray(value)) return null;
  const result: LabelMeta[] = [];
  for (const row of value) {
    if (!isRecordLike(row)) return null;
    if (!isFiniteNumberValue(row.label_id) || typeof row.name !== 'string' || !isFiniteNumberValue(row.parent_id)) return null;
    if (row.icon !== undefined && typeof row.icon !== 'string') return null;
    const regions = parseLabelRegions(row.regions);
    if (regions === null) return null;
    result.push({
      label_id: row.label_id,
      name: row.name,
      parent_id: row.parent_id,
      ...(row.icon !== undefined ? { icon: row.icon } : {}),
      ...(regions !== undefined ? { regions } : {}),
    });
  }
  return result;
}
