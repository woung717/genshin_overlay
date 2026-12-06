import type { GameWindowMessage, RectF } from './protocol';

/** Windows coordinates arrive physical, macOS Quartz coordinates arrive DIP.
 * Let Electron map the physical rectangle on the correct monitor. Dividing the
 * desktop origin by a monitor scale is incorrect on mixed-DPI desktops.
 */
export function windowGeometry(
  msg: GameWindowMessage & { coordinate_space?: 'dip' | 'physical'; capture_width?: number; capture_height?: number },
  physicalToDip: (rect: RectF) => RectF,
): { rect: RectF; scale: { x: number; y: number } } | null {
  const r = msg.content_rect;
  if (!r || ![r.x, r.y, r.width, r.height].every(Number.isFinite) || r.width <= 0 || r.height <= 0) return null;
  const rect = msg.coordinate_space === 'physical' ? physicalToDip(r) : { ...r };
  if (![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) || rect.width <= 0 || rect.height <= 0) return null;
  const width = msg.capture_width ?? r.width * (msg.scale_x || 1);
  const height = msg.capture_height ?? r.height * (msg.scale_y || 1);
  const scale = { x: width / rect.width, y: height / rect.height };
  if (!Number.isFinite(scale.x) || !Number.isFinite(scale.y) || scale.x <= 0 || scale.y <= 0) return null;
  return { rect: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) }, scale };
}
