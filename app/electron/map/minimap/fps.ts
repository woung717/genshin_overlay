// 미니맵 이동 추적 캡처 fps 허용 범위와 기본값.
export const MINIMAP_FPS_MIN = 20;
export const MINIMAP_FPS_DEFAULT = 20;
export const MINIMAP_FPS_MAX = 60;
export const MINIMAP_FPS_STEP = 1;

export function clampMinimapFps(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return MINIMAP_FPS_DEFAULT;
  return Math.min(MINIMAP_FPS_MAX, Math.max(MINIMAP_FPS_MIN, Math.round(n)));
}
