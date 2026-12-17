// HoYoLAB 지도 창 크기/기본 위치/화면 클램프 계산.
import { isFiniteNumber } from '../../data/number-guards';
import type { WindowBounds } from './geometry';

/** 기본 창 크기. 이전 520×720/468×648보다 한 단계 더 줄인 값. */
export const HOYOLAB_MAP_DEFAULT_WIDTH = 432;
export const HOYOLAB_MAP_DEFAULT_HEIGHT = 600;
/** 크기 슬라이더 범위(DIP). 높이는 기본 비율(432:600)을 유지한다. */
export const HOYOLAB_MAP_MIN_WIDTH = 320;
export const HOYOLAB_MAP_MAX_WIDTH = 720;
export const HOYOLAB_MAP_SIZE_STEP = 4;
export const HOYOLAB_MAP_ASPECT = HOYOLAB_MAP_DEFAULT_WIDTH / HOYOLAB_MAP_DEFAULT_HEIGHT;

const HOYOLAB_MAP_EDGE_MARGIN = 24;
const LEGACY_HOYOLAB_MAP_SIZES: ReadonlyArray<readonly [number, number]> = [
  [520, 720],
  [468, 648],
];

export interface HoyolabMapSize {
  width: number;
  height: number;
}

/**
 * 가로 폭 기준으로 기본 비율을 유지한 창 크기를 계산한다.
 * 화면 작업 영역이 작으면 높이가 넘치지 않도록 폭도 함께 줄인다.
 */
export function hoyolabMapSizeForWidth(
  requestedWidth: number,
  workArea?: { width: number; height: number } | null,
): HoyolabMapSize {
  const maxByWidth = workArea && workArea.width > 0 ? workArea.width - HOYOLAB_MAP_EDGE_MARGIN : HOYOLAB_MAP_MAX_WIDTH;
  const maxByHeight = workArea && workArea.height > 0
    ? (workArea.height - HOYOLAB_MAP_EDGE_MARGIN) * HOYOLAB_MAP_ASPECT
    : HOYOLAB_MAP_MAX_WIDTH;
  const maxWidth = Math.max(
    HOYOLAB_MAP_MIN_WIDTH,
    Math.min(HOYOLAB_MAP_MAX_WIDTH, maxByWidth, maxByHeight),
  );
  const base = Number.isFinite(requestedWidth) ? requestedWidth : HOYOLAB_MAP_DEFAULT_WIDTH;
  const stepped = Math.round(Math.max(HOYOLAB_MAP_MIN_WIDTH, Math.min(maxWidth, base)) / HOYOLAB_MAP_SIZE_STEP) * HOYOLAB_MAP_SIZE_STEP;
  const width = Math.max(HOYOLAB_MAP_MIN_WIDTH, Math.min(maxWidth, stepped));
  return { width: Math.round(width), height: Math.round(width / HOYOLAB_MAP_ASPECT) };
}

/** 기본 창 위치: 화면 왼쪽에 완전히 붙이고 세로 중앙에 둔다. */
export function defaultHoyolabMapBounds(workArea: WindowBounds): WindowBounds {
  const margin = 8;
  const width = Math.max(320, Math.min(HOYOLAB_MAP_DEFAULT_WIDTH, workArea.width));
  const height = Math.max(280, Math.min(HOYOLAB_MAP_DEFAULT_HEIGHT, workArea.height - margin * 2));
  return {
    x: Math.round(workArea.x),
    y: Math.round(workArea.y + Math.max(0, (workArea.height - height) / 2)),
    width: Math.round(width),
    height: Math.round(height),
  };
}

/** 이전 기본 크기(520×720, 468×648)만 현재 기본 크기로 줄인다. 사용자가 직접 맞춘 크기는 유지. */
export function shrinkLegacyHoyolabMapBounds(bounds: WindowBounds): WindowBounds {
  if (LEGACY_HOYOLAB_MAP_SIZES.some(([w, h]) => bounds.width === w && bounds.height === h)) {
    return { ...bounds, width: HOYOLAB_MAP_DEFAULT_WIDTH, height: HOYOLAB_MAP_DEFAULT_HEIGHT };
  }
  return { ...bounds };
}

function overlap(a: WindowBounds, b: WindowBounds): { x: number; y: number } {
  return {
    x: Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)),
    y: Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)),
  };
}

/** 저장된 창 위치가 최소 일부라도 화면 안에 있는지 검증한다. 아니면 기본값으로 되돌린다. */
export function sanitizeHoyolabMapBounds(
  value: unknown,
  workAreas: WindowBounds[],
  fallback: WindowBounds,
  minVisible = 96,
): WindowBounds {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ...fallback };
  const v = value as Partial<WindowBounds>;
  const x = v.x, y = v.y, rawWidth = v.width, rawHeight = v.height;
  if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(rawWidth) || !isFiniteNumber(rawHeight)) return { ...fallback };
  if (rawWidth < 320 || rawHeight < 240) return { ...fallback };
  const width = Math.round(Math.min(rawWidth, 1800));
  const height = Math.round(Math.min(rawHeight, 1400));
  const candidate: WindowBounds = { x: Math.round(x), y: Math.round(y), width, height };
  const visible = workAreas.some((area) => {
    const o = overlap(candidate, area);
    return o.x >= minVisible && o.y >= minVisible;
  });
  return visible ? candidate : { ...fallback };
}

export interface HoyolabMapPlacementInput {
  /** 게임 콘텐츠 화면 영역(DIP). */
  game: WindowBounds;
  mapOpen: boolean;
  /** 현재 창 크기(사용자가 조절한 크기를 유지한다). */
  size: { width: number; height: number };
  /** 창이 완전히 벗어나지 않도록 클램프할 디스플레이 작업 영역. */
  workArea?: WindowBounds | null;
  margin?: number;
}

/**
 * 게임 화면 기준으로 지도 창 위치를 계산한다.
 * - 월드에서는 게임 화면 왼쪽 가장자리에 완전히 붙인다.
 * - 큰 지도가 열려 있으면(지도 창을 숨기기 전) 게임 지도 영역 중앙.
 * - 크기는 유지하고, 작업 영역 안으로 클램프한다.
 */
export function placeHoyolabMapWindow(input: HoyolabMapPlacementInput): WindowBounds | null {
  const { game, size } = input;
  if (![game.x, game.y, game.width, game.height, size.width, size.height].every(isFiniteNumber)) return null;
  if (game.width < 64 || game.height < 64) return null;
  const width = Math.max(320, Math.min(size.width, 1800));
  const height = Math.max(240, Math.min(size.height, 1400));
  const margin = isFiniteNumber(input.margin) ? Math.max(0, input.margin) : 0;
  let x: number;
  let y: number;
  if (input.mapOpen) {
    x = game.x + (game.width - width) / 2;
    y = game.y + (game.height - height) / 2;
  } else {
    // 왼쪽에 완전히 붙이고 세로로만 게임 화면 중앙에 맞춘다.
    x = game.x + margin;
    y = game.y + (game.height - height) / 2;
  }
  if (input.workArea) {
    const wa = input.workArea;
    const maxX = wa.x + Math.max(0, wa.width - width);
    const maxY = wa.y + Math.max(8, wa.height - height - 8);
    // 왼쪽은 화면 경계에 여백 없이 붙일 수 있게 한다.
    x = Math.min(Math.max(x, wa.x), maxX);
    y = Math.min(Math.max(y, wa.y + 8), maxY);
  }
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}
