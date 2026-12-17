// main에서 오는 HoYoLAB 지도 창 상태 payload를 렌더러 store용으로 정규화한다.
import type { HoyolabMapState } from '../../store';
import { HOYOLAB_MAP_MAX_WIDTH, HOYOLAB_MAP_MIN_WIDTH } from '../../../electron/hoyolab/map/window';
import {
  finiteOrNull, isFiniteNumberValue, nonEmptyStringOrNull, objectOrEmpty,
  safeNonNegativeIntOrNull, safePositiveIntOrNull, stringOrNull,
} from './sanitizeShared';

const BOUNDS_KEYS = ['x', 'y', 'width', 'height'];

function sanitizeBounds(value: unknown): HoyolabMapState['bounds'] {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  if (!BOUNDS_KEYS.every((key) => isFiniteNumberValue(raw[key]))) return null;
  return { x: Number(raw.x), y: Number(raw.y), width: Number(raw.width), height: Number(raw.height) };
}

function sanitizeOpacity(value: unknown): number {
  if (!isFiniteNumberValue(value)) return 0.8;
  return Math.round(Math.min(1, Math.max(0.3, value)) * 100) / 100;
}

function sanitizeSizeMaxWidth(value: unknown): number {
  if (!isFiniteNumberValue(value)) return HOYOLAB_MAP_MAX_WIDTH;
  return Math.round(Math.min(HOYOLAB_MAP_MAX_WIDTH, Math.max(HOYOLAB_MAP_MIN_WIDTH, value)));
}

function managerSourceOf(value: unknown): 'manager' | null {
  if (value === 'manager') return 'manager';
  return null;
}

export function sanitizeHoyolabMap(v: unknown): HoyolabMapState {
  const m = objectOrEmpty<HoyolabMapState>(v);
  return {
    enabled: m.enabled === true,
    open: m.open === true,
    visible: m.visible === true,
    follow: m.follow !== false,
    manager_open: m.manager_open === true,
    manager_visible: m.manager_visible === true,
    manager_ready: m.manager_ready === true,
    manager_loading: m.manager_loading === true,
    manager_error: nonEmptyStringOrNull(m.manager_error),
    opacity: sanitizeOpacity(m.opacity),
    account: nonEmptyStringOrNull(m.account),
    account_name: nonEmptyStringOrNull(m.account_name),
    session_source: managerSourceOf(m.session_source),
    page_ready: m.page_ready === true,
    tracking: m.tracking === true,
    interaction: m.interaction === true,
    map_id: safePositiveIntOrNull(m.map_id),
    area_id: safeNonNegativeIntOrNull(m.area_id),
    area_name: nonEmptyStringOrNull(m.area_name),
    floor: safePositiveIntOrNull(m.floor),
    last_center_at: finiteOrNull(m.last_center_at),
    last_error: stringOrNull(m.last_error),
    bounds: sanitizeBounds(m.bounds),
    size_max_width: sanitizeSizeMaxWidth(m.size_max_width),
  };
}
