import type { GameWindowMessage, RectF } from '../data/protocol/protocol';
import type { CoordinateSpace } from '../data/protocol/protocol-game';

/**
 * 최소화 복귀 애니메이션 중 macOS는 실제 게임 창 대신 아주 작은(예: 111×155)
 * content rect를 잠깐 보고한다. 이 값을 그대로 쓰면 배율(scale)이 16배까지
 * 튀어 미니맵 원과 마커가 잘못 투영되고, 캡처 래스터 변경으로 로스터까지
 * 비워진다. 게임 창으로 볼 수 있는 최소 크기·가로세로비만 통과시킨다.
 */
export function isPlausibleGameContent(rect: RectF): boolean {
  if (![rect.width, rect.height].every(Number.isFinite)) return false;
  if (rect.width < 320 || rect.height < 180) return false;
  const aspect = rect.width / rect.height;
  // Genshin supports 16:9, 16:10 and ultrawide windows; 11:9~4:1 is generous.
  return aspect >= 1.1 && aspect <= 4;
}

/** Windows coordinates arrive physical, macOS Quartz coordinates arrive DIP.
 * Let Electron map the physical rectangle on the correct monitor. Dividing the
 * desktop origin by a monitor scale is incorrect on mixed-DPI desktops.
 */
export function windowGeometry(
  msg: GameWindowMessage & { coordinate_space?: CoordinateSpace; capture_width?: number; capture_height?: number },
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
