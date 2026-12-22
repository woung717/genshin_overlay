// main에서 오는 미니맵 상태 payload를 렌더러 store용으로 안전하게 정규화한다.
import { MINIMAP_AUTO_STATES, type MinimapAutoState } from '../../../electron/main-types';
import { MINIMAP_ANCHOR_SOURCES } from '../../../electron/map/minimap/types';
import { clampMinimapFps } from '../../../electron/map/minimap/fps';
import type { MinimapAnchorSource, MinimapState } from '../../store';
import {
  finiteOr, finiteOrNull, isFiniteNumberValue, nonNegativeRoundedOr,
  positiveFiniteOr, recordOrEmpty,
  safePositiveIntOrNull, stringOrNull,
} from './sanitizeShared';

function sanitizeMinimapCircle(c: unknown): { x: number; y: number; radius: number } | null {
  if (!c || typeof c !== 'object') return null;
  const raw = c as Record<string, unknown>;
  if (!isFiniteNumberValue(raw.x) || !isFiniteNumberValue(raw.y) || !isFiniteNumberValue(raw.radius)) return null;
  if (raw.radius <= 0) return null;
  return { x: raw.x, y: raw.y, radius: raw.radius };
}

const CALIBRATION_STATE_SET: ReadonlySet<string> = new Set(MINIMAP_AUTO_STATES);

function isCalibrationState(value: unknown): value is MinimapAutoState {
  return typeof value === 'string' && CALIBRATION_STATE_SET.has(value);
}

function calibrationStateOf(rawCal: unknown): MinimapAutoState {
  if (!rawCal || typeof rawCal !== 'object') return 'idle';
  const state = (rawCal as Record<string, unknown>).state;
  return isCalibrationState(state) ? state : 'idle';
}

function sanitizeMinimapCalibration(rawCal: unknown): NonNullable<MinimapState['calibration']> {
  const raw = rawCal && typeof rawCal === 'object' ? rawCal as Record<string, unknown> : {};
  return {
    state: calibrationStateOf(rawCal),
    scale: finiteOrNull(raw.scale),
    inliers: finiteOrNull(raw.inliers),
    score: finiteOrNull(raw.score),
    reason: stringOrNull(raw.reason),
    at: finiteOrNull(raw.at),
  };
}

const PLACE_CACHE_KEYS = ['entries', 'lookups', 'hits', 'restores'];

function sanitizeMinimapPlaceCache(rawPlace: unknown): MinimapState['place_cache'] {
  if (!rawPlace || typeof rawPlace !== 'object') return null;
  const raw = rawPlace as Record<string, unknown>;
  if (!PLACE_CACHE_KEYS.every((key) => isFiniteNumberValue(raw[key]))) return null;
  const entry = (key: string): number => Math.max(0, Math.round(Number(raw[key])));
  return {
    entries: entry('entries'),
    lookups: entry('lookups'),
    hits: entry('hits'),
    restores: entry('restores'),
    last_reason: typeof raw.last_reason === 'string' ? raw.last_reason : undefined,
    disk: raw.disk === true,
  };
}

const ANCHOR_SOURCE_SET: ReadonlySet<string> = new Set(MINIMAP_ANCHOR_SOURCES);

function isAnchorSource(value: unknown): value is MinimapAnchorSource {
  return typeof value === 'string' && ANCHOR_SOURCE_SET.has(value);
}

function sanitizeAnchorSource(value: unknown): MinimapAnchorSource | null {
  return isAnchorSource(value) ? value : null;
}

function sanitizeScaleByMap(value: unknown): Record<string, number> {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const result: Record<string, number> = {};
  for (const [key, entry] of Object.entries(raw)) {
    if (isFiniteNumberValue(entry)) result[key] = entry;
  }
  return result;
}

function sanitizeCapturedAt(value: unknown): number | undefined {
  if (!isFiniteNumberValue(value) || value < 0) return undefined;
  return value;
}

export function sanitizeMinimap(v: unknown): MinimapState {
  const m = recordOrEmpty(v);
  return {
    enabled: m.enabled !== false,
    auto: m.auto !== false,
    dynamicScale: m.dynamicScale !== false,
    placeCache: m.placeCache === true,
    fps: clampMinimapFps(m.fps),
    scaleByMap: sanitizeScaleByMap(m.scaleByMap),
    place_cache: sanitizeMinimapPlaceCache(m.place_cache),
    calibration: sanitizeMinimapCalibration(m.calibration),
    active: Boolean(m.active),
    anchored: Boolean(m.anchored),
    anchor_map_id: safePositiveIntOrNull(m.anchor_map_id),
    anchor_floor: safePositiveIntOrNull(m.anchor_floor),
    anchor_source: sanitizeAnchorSource(m.anchor_source),
    visible: Boolean(m.visible),
    lost: Boolean(m.lost),
    tracking: Boolean(m.tracking),
    circle: sanitizeMinimapCircle(m.circle),
    scale: positiveFiniteOr(m.scale, 1),
    dx: finiteOr(m.dx, 0),
    dy: finiteOr(m.dy, 0),
    visible_markers: nonNegativeRoundedOr(m.visible_markers, 0),
    calibrating: Boolean(m.calibrating),
    pending: Boolean(m.pending),
    captured_at: sanitizeCapturedAt(m.captured_at),
  };
}
