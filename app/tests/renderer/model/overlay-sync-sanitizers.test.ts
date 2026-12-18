// storeSync payload 정규화 모듈 직접 테스트: 공용 헬퍼·미니맵·HoYoLAB 지도 상태.
import { describe, expect, it } from 'vitest';
import {
  finiteOr, finiteOrNull, hasFiniteNumbers, isFiniteNumberValue, nonEmptyStringOrNull,
  nonNegativeRoundedOr, numberOrNull, numberOrUndefined, recordOrEmpty,
  positiveFiniteOr, safeNonNegativeIntOrNull, safePositiveIntOrNull, stringOrNull,
} from '../../../src/overlay/sync/sanitizeShared';
import { sanitizeMinimap } from '../../../src/overlay/sync/minimapSanitizer';
import { sanitizeHoyolabMap } from '../../../src/overlay/sync/hoyolabMapSanitizer';
import { HOYOLAB_MAP_MAX_WIDTH, HOYOLAB_MAP_MIN_WIDTH } from '../../../electron/hoyolab/hoyolab-map';

describe('sanitizeShared helpers', () => {
  it('normalizes objects and finite numeric values', () => {
    const input = { a: 1 };
    expect(recordOrEmpty(null)).toEqual({});
    expect(recordOrEmpty(undefined)).toEqual({});
    expect(recordOrEmpty('text')).toEqual({});
    expect(recordOrEmpty([1, 2])).toEqual({});
    expect(recordOrEmpty(input)).toBe(input);
    expect(sanitizeMinimap([1, 2])).toMatchObject({ enabled: true, auto: true, scale: 1 });
    expect(sanitizeHoyolabMap([1, 2])).toMatchObject({ enabled: false, open: false });
    expect(isFiniteNumberValue(1.5)).toBe(true);
    expect(isFiniteNumberValue(0)).toBe(true);
    expect(isFiniteNumberValue(Number.NaN)).toBe(false);
    expect(isFiniteNumberValue(Number.POSITIVE_INFINITY)).toBe(false);
    expect(isFiniteNumberValue('1')).toBe(false);
    expect(finiteOrNull(0)).toBe(0);
    expect(finiteOrNull(-2.5)).toBe(-2.5);
    expect(finiteOrNull(Number.NaN)).toBeNull();
    expect(finiteOrNull('3')).toBeNull();
    expect(finiteOr(2, 9)).toBe(2);
    expect(finiteOr(Number.NaN, 9)).toBe(9);
    expect(positiveFiniteOr(1.5, 1)).toBe(1.5);
    expect(positiveFiniteOr(0, 1)).toBe(1);
    expect(positiveFiniteOr(-3, 1)).toBe(1);
    expect(positiveFiniteOr(Number.POSITIVE_INFINITY, 1)).toBe(1);
  });

  it('preserves raw numbers and rejects invalid integers/strings', () => {
    expect(numberOrNull(Number.NaN)).toBeNaN();
    expect(numberOrNull(7)).toBe(7);
    expect(numberOrNull('7')).toBeNull();
    expect(numberOrUndefined(0)).toBe(0);
    expect(numberOrUndefined(null)).toBeUndefined();
    expect(safePositiveIntOrNull(2)).toBe(2);
    expect(safePositiveIntOrNull(0)).toBeNull();
    expect(safePositiveIntOrNull(-1)).toBeNull();
    expect(safePositiveIntOrNull(1.5)).toBeNull();
    expect(safePositiveIntOrNull('2')).toBeNull();
    expect(safePositiveIntOrNull(Number.MAX_SAFE_INTEGER + 1)).toBeNull();
    expect(safeNonNegativeIntOrNull(0)).toBe(0);
    expect(safeNonNegativeIntOrNull(5)).toBe(5);
    expect(safeNonNegativeIntOrNull(-1)).toBeNull();
    expect(safeNonNegativeIntOrNull(1.2)).toBeNull();
    expect(nonNegativeRoundedOr(4.6, 0)).toBe(5);
    expect(nonNegativeRoundedOr(-5, 0)).toBe(0);
    expect(nonNegativeRoundedOr(Number.NaN, 3)).toBe(3);
    expect(nonNegativeRoundedOr('4', 3)).toBe(3);
  });

  it('handles strings, key validation and nullish fallbacks', () => {
    expect(stringOrNull('')).toBe('');
    expect(stringOrNull('hello')).toBe('hello');
    expect(stringOrNull(5)).toBeNull();
    expect(nonEmptyStringOrNull('')).toBeNull();
    expect(nonEmptyStringOrNull('hello')).toBe('hello');
    expect(nonEmptyStringOrNull(null)).toBeNull();
    expect(hasFiniteNumbers({ x: 1, y: 2 }, ['x', 'y'])).toBe(true);
    expect(hasFiniteNumbers({ x: 1 }, ['x', 'y'])).toBe(false);
    expect(hasFiniteNumbers({ x: Number.NaN }, ['x'])).toBe(false);
    expect(hasFiniteNumbers({}, [])).toBe(true);
  });
});

describe('sanitizeMinimap', () => {
  it('returns safe defaults for missing or malformed payloads', () => {
    const expected = {
      enabled: true,
      auto: true,
      dynamicScale: true,
      placeCache: false,
      scaleByMap: {},
      place_cache: null,
      calibration: { state: 'idle', scale: null, inliers: null, score: null, reason: null, at: null },
      active: false,
      anchored: false,
      anchor_map_id: null,
      anchor_floor: null,
      anchor_source: null,
      visible: false,
      lost: false,
      tracking: false,
      circle: null,
      scale: 1,
      dx: 0,
      dy: 0,
      visible_markers: 0,
      calibrating: false,
      pending: false,
      captured_at: undefined,
    };
    expect(sanitizeMinimap(null)).toEqual(expected);
    expect(sanitizeMinimap(undefined)).toEqual(expected);
    expect(sanitizeMinimap('broken')).toEqual(expected);
    expect(sanitizeMinimap([1, 2])).toEqual(expected);
  });

  it('keeps valid circle, calibration, place cache and anchors', () => {
    const result = sanitizeMinimap({
      enabled: false,
      auto: false,
      dynamicScale: false,
      placeCache: true,
      scaleByMap: { '2:0': 1.5, bad: Number.NaN },
      place_cache: { entries: 2.4, lookups: -1, hits: 3, restores: 4.6, last_reason: 'ok', disk: true },
      calibration: { state: 'applied', scale: 1.5, inliers: 10, score: 0.9, reason: 'good', at: 1234 },
      active: true,
      anchored: true,
      anchor_map_id: 7,
      anchor_floor: 2,
      anchor_source: 'player',
      visible: true,
      lost: true,
      tracking: true,
      circle: { x: 10, y: 20, radius: 30, extra: true },
      scale: 2.5,
      dx: -3,
      dy: 4,
      visible_markers: 4.6,
      calibrating: true,
      pending: true,
      captured_at: 1234,
    });
    expect(result).toEqual({
      enabled: false,
      auto: false,
      dynamicScale: false,
      placeCache: true,
      scaleByMap: { '2:0': 1.5 },
      place_cache: { entries: 2, lookups: 0, hits: 3, restores: 5, last_reason: 'ok', disk: true },
      calibration: { state: 'applied', scale: 1.5, inliers: 10, score: 0.9, reason: 'good', at: 1234 },
      active: true,
      anchored: true,
      anchor_map_id: 7,
      anchor_floor: 2,
      anchor_source: 'player',
      visible: true,
      lost: true,
      tracking: true,
      circle: { x: 10, y: 20, radius: 30 },
      scale: 2.5,
      dx: -3,
      dy: 4,
      visible_markers: 5,
      calibrating: true,
      pending: true,
      captured_at: 1234,
    });
  });

  it('rejects malformed circle, calibration and place cache values', () => {
    expect(sanitizeMinimap({ circle: { x: 1, y: 2, radius: 0 } }).circle).toBeNull();
    expect(sanitizeMinimap({ circle: { x: 1, y: 2, radius: -4 } }).circle).toBeNull();
    expect(sanitizeMinimap({ circle: { x: 1, y: Number.NaN, radius: 3 } }).circle).toBeNull();
    expect(sanitizeMinimap({ circle: { x: 1, y: 2, radius: '3' } }).circle).toBeNull();
    expect(sanitizeMinimap({ circle: 'not-circle' }).circle).toBeNull();

    const badCalibration = sanitizeMinimap({
      calibration: { state: 'unknown', scale: Number.NaN, inliers: '2', score: Number.POSITIVE_INFINITY, reason: 5, at: '1' },
    }).calibration;
    expect(badCalibration).toEqual({ state: 'idle', scale: null, inliers: null, score: null, reason: null, at: null });
    expect(sanitizeMinimap({ calibration: { state: 'manual', reason: '' } }).calibration).toEqual({
      state: 'manual', scale: null, inliers: null, score: null, reason: '', at: null,
    });
    expect(sanitizeMinimap({ calibration: { state: 'off' } }).calibration?.state).toBe('off');

    expect(sanitizeMinimap({ place_cache: null }).place_cache).toBeNull();
    expect(sanitizeMinimap({ place_cache: 'x' }).place_cache).toBeNull();
    expect(sanitizeMinimap({ place_cache: { entries: 1, lookups: 2, hits: 3 } }).place_cache).toBeNull();
    expect(sanitizeMinimap({ place_cache: { entries: 1, lookups: Number.NaN, hits: 3, restores: 4 } }).place_cache).toBeNull();
    const minimalCache = sanitizeMinimap({ place_cache: { entries: 0, lookups: 0, hits: 0, restores: 0 } }).place_cache;
    expect(minimalCache).toEqual({ entries: 0, lookups: 0, hits: 0, restores: 0, last_reason: undefined, disk: false });
    const emptyReason = sanitizeMinimap({ place_cache: { entries: 1, lookups: 1, hits: 1, restores: 1, last_reason: '', disk: 1 } }).place_cache;
    expect(emptyReason?.last_reason).toBe('');
    expect(emptyReason?.disk).toBe(false);
  });

  it('sanitizes anchors, scale, offsets and numeric flags', () => {
    for (const source of ['player', 'center', 'manual', 'auto', 'place']) {
      expect(sanitizeMinimap({ anchor_source: source }).anchor_source).toBe(source);
    }
    expect(sanitizeMinimap({ anchor_source: 'other' }).anchor_source).toBeNull();
    expect(sanitizeMinimap({ anchor_source: 4 }).anchor_source).toBeNull();

    expect(sanitizeMinimap({ anchor_floor: 0 }).anchor_floor).toBeNull();
    expect(sanitizeMinimap({ anchor_floor: -1 }).anchor_floor).toBeNull();
    expect(sanitizeMinimap({ anchor_floor: 1.5 }).anchor_floor).toBeNull();
    expect(sanitizeMinimap({ anchor_floor: '3' }).anchor_floor).toBeNull();
    expect(sanitizeMinimap({ anchor_floor: 4 }).anchor_floor).toBe(4);
    expect(sanitizeMinimap({ anchor_map_id: 0 }).anchor_map_id).toBeNull();
    expect(sanitizeMinimap({ anchor_map_id: -1 }).anchor_map_id).toBeNull();
    expect(sanitizeMinimap({ anchor_map_id: '2' }).anchor_map_id).toBeNull();

    expect(sanitizeMinimap({ scale: 0 }).scale).toBe(1);
    expect(sanitizeMinimap({ scale: -2 }).scale).toBe(1);
    expect(sanitizeMinimap({ scale: Number.NaN }).scale).toBe(1);
    expect(sanitizeMinimap({ scale: '2' }).scale).toBe(1);
    expect(sanitizeMinimap({ dx: Number.NaN, dy: Number.POSITIVE_INFINITY }).dx).toBe(0);
    expect(sanitizeMinimap({ dx: Number.NaN, dy: Number.POSITIVE_INFINITY }).dy).toBe(0);
    expect(sanitizeMinimap({ visible_markers: Number.NaN }).visible_markers).toBe(0);
    expect(sanitizeMinimap({ visible_markers: '3' }).visible_markers).toBe(0);
    expect(sanitizeMinimap({ visible_markers: -2 }).visible_markers).toBe(0);
    expect(sanitizeMinimap({ captured_at: 0 }).captured_at).toBe(0);
    expect(sanitizeMinimap({ captured_at: '0' }).captured_at).toBeUndefined();
    expect(sanitizeMinimap({ captured_at: Number.NaN }).captured_at).toBeUndefined();
    expect(sanitizeMinimap({ captured_at: -1 }).captured_at).toBeUndefined();
    expect(sanitizeMinimap({ active: 1, pending: 0 }).active).toBe(true);
    expect(sanitizeMinimap({ active: 1, pending: 0 }).pending).toBe(false);
  });
});

describe('sanitizeHoyolabMap', () => {
  it('returns defaults for missing or malformed payloads', () => {
    const expected = {
      enabled: false,
      open: false,
      visible: false,
      follow: true,
      manager_open: false,
      manager_visible: false,
      manager_ready: false,
      manager_loading: false,
      manager_error: null,
      opacity: 0.8,
      account: null,
      account_name: null,
      session_source: null,
      page_ready: false,
      tracking: false,
      interaction: false,
      map_id: null,
      area_id: null,
      area_name: null,
      floor: null,
      last_center_at: null,
      last_error: null,
      bounds: null,
      size_max_width: HOYOLAB_MAP_MAX_WIDTH,
    };
    expect(sanitizeHoyolabMap(null)).toEqual(expected);
    expect(sanitizeHoyolabMap(undefined)).toEqual(expected);
    expect(sanitizeHoyolabMap('broken')).toEqual(expected);
    expect(sanitizeHoyolabMap(42)).toEqual(expected);
  });

  it('keeps valid window, manager, session and bounds fields', () => {
    const result = sanitizeHoyolabMap({
      enabled: true,
      open: true,
      visible: true,
      follow: false,
      manager_open: true,
      manager_visible: true,
      manager_ready: true,
      manager_loading: true,
      manager_error: 'err',
      opacity: 0.55,
      account: 'acct',
      account_name: 'name',
      session_source: 'manager',
      page_ready: true,
      tracking: true,
      interaction: true,
      map_id: 2,
      area_id: 0,
      area_name: 'Mondstadt',
      floor: 3,
      last_center_at: 1234,
      last_error: '',
      bounds: { x: 10, y: 20, width: 300, height: 400, extra: true },
      size_max_width: HOYOLAB_MAP_MIN_WIDTH + 10,
    });
    expect(result).toEqual({
      enabled: true,
      open: true,
      visible: true,
      follow: false,
      manager_open: true,
      manager_visible: true,
      manager_ready: true,
      manager_loading: true,
      manager_error: 'err',
      opacity: 0.55,
      account: 'acct',
      account_name: 'name',
      session_source: 'manager',
      page_ready: true,
      tracking: true,
      interaction: true,
      map_id: 2,
      area_id: 0,
      area_name: 'Mondstadt',
      floor: 3,
      last_center_at: 1234,
      last_error: '',
      bounds: { x: 10, y: 20, width: 300, height: 400 },
      size_max_width: HOYOLAB_MAP_MIN_WIDTH + 10,
    });
  });

  it('clamps opacity and size width and rejects malformed values', () => {
    expect(sanitizeHoyolabMap({ opacity: 0.1 }).opacity).toBe(0.3);
    expect(sanitizeHoyolabMap({ opacity: 1.5 }).opacity).toBe(1);
    expect(sanitizeHoyolabMap({ opacity: 0.456 }).opacity).toBe(0.46);
    expect(sanitizeHoyolabMap({ opacity: Number.NaN }).opacity).toBe(0.8);
    expect(sanitizeHoyolabMap({ opacity: '0.5' }).opacity).toBe(0.8);

    expect(sanitizeHoyolabMap({ size_max_width: 10 }).size_max_width).toBe(HOYOLAB_MAP_MIN_WIDTH);
    expect(sanitizeHoyolabMap({ size_max_width: 9999 }).size_max_width).toBe(HOYOLAB_MAP_MAX_WIDTH);
    expect(sanitizeHoyolabMap({ size_max_width: HOYOLAB_MAP_MIN_WIDTH + 20.6 }).size_max_width).toBe(HOYOLAB_MAP_MIN_WIDTH + 21);
    expect(sanitizeHoyolabMap({ size_max_width: '500' }).size_max_width).toBe(HOYOLAB_MAP_MAX_WIDTH);
    expect(sanitizeHoyolabMap({ size_max_width: Number.NaN }).size_max_width).toBe(HOYOLAB_MAP_MAX_WIDTH);
  });

  it('normalizes strings, ids, bounds and flags', () => {
    expect(sanitizeHoyolabMap({ manager_error: '' }).manager_error).toBeNull();
    expect(sanitizeHoyolabMap({ manager_error: 5 }).manager_error).toBeNull();
    expect(sanitizeHoyolabMap({ account: '', account_name: 'x', area_name: '' }).account).toBeNull();
    expect(sanitizeHoyolabMap({ account: '', account_name: 'x', area_name: '' }).account_name).toBe('x');
    expect(sanitizeHoyolabMap({ account: '', account_name: 'x', area_name: '' }).area_name).toBeNull();
    expect(sanitizeHoyolabMap({ last_error: '' }).last_error).toBe('');
    expect(sanitizeHoyolabMap({ last_error: 5 }).last_error).toBeNull();
    expect(sanitizeHoyolabMap({ session_source: 'manager' }).session_source).toBe('manager');
    expect(sanitizeHoyolabMap({ session_source: 'other' }).session_source).toBeNull();

    expect(sanitizeHoyolabMap({ map_id: 0 }).map_id).toBeNull();
    expect(sanitizeHoyolabMap({ map_id: -1 }).map_id).toBeNull();
    expect(sanitizeHoyolabMap({ map_id: 1.5 }).map_id).toBeNull();
    expect(sanitizeHoyolabMap({ map_id: '2' }).map_id).toBeNull();
    expect(sanitizeHoyolabMap({ area_id: -1 }).area_id).toBeNull();
    expect(sanitizeHoyolabMap({ area_id: 0 }).area_id).toBe(0);
    expect(sanitizeHoyolabMap({ floor: 0 }).floor).toBeNull();
    expect(sanitizeHoyolabMap({ floor: 2 }).floor).toBe(2);
    expect(sanitizeHoyolabMap({ last_center_at: 0 }).last_center_at).toBe(0);
    expect(sanitizeHoyolabMap({ last_center_at: Number.NaN }).last_center_at).toBeNull();
    expect(sanitizeHoyolabMap({ last_center_at: '2' }).last_center_at).toBeNull();

    expect(sanitizeHoyolabMap({ bounds: { x: 1, y: 2, width: 3 } }).bounds).toBeNull();
    expect(sanitizeHoyolabMap({ bounds: { x: 1, y: 2, width: 3, height: Number.NaN } }).bounds).toBeNull();
    expect(sanitizeHoyolabMap({ bounds: { x: 1, y: 2, width: 3, height: '4' } }).bounds).toBeNull();
    expect(sanitizeHoyolabMap({ bounds: 'none' }).bounds).toBeNull();
    expect(sanitizeHoyolabMap({ follow: null }).follow).toBe(true);
    expect(sanitizeHoyolabMap({ enabled: 1, open: 'yes', visible: 1 }).enabled).toBe(false);
    expect(sanitizeHoyolabMap({ enabled: 1, open: 'yes', visible: 1 }).open).toBe(false);
    expect(sanitizeHoyolabMap({ enabled: 1, open: 'yes', visible: 1 }).visible).toBe(false);
  });
});
