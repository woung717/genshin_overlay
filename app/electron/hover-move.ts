// 오버레이 DOM 호버용 합성 mousemove 스로틀.
//
// macOS의 비활성 패널(type:panel + focusable:false + _setPreventsActivation)은
// setIgnoreMouseEvents(false)로 클릭을 받는 동안 실제 마우스 이동(mousemove)을
// 전달하지 않을 수 있다. 클릭은 오지만 호버가 갱신되지 않아 마커 말풍선이
// 클릭 전까지 뜨지 않는 문제가 생긴다. 메인이 폴링한 커서 위치를 합성
// mousemove로 주입해 이 경로를 우회한다.
export const HOVER_MOVE_MIN_INTERVAL_MS = 16;

export interface HoverMoveState {
  x: number;
  y: number;
  at: number;
}

export interface HoverMovePlan {
  send: boolean;
  state: HoverMoveState;
}

/**
 * 다음 합성 mousemove 전송 여부를 계산한다.
 * - 같은(반올림) 위치면 보내지 않는다. force면 같은 위치라도 보낸다.
 * - 이동했어도 최소 간격 안이면 보내지 않고, 상태를 갱신하지 않는다.
 *   → 간격에 걸린 마지막 위치는 다음 tick에서 전송된다(끝 위치 유실 없음).
 */
export function planHoverMove(
  last: HoverMoveState | null,
  x: number,
  y: number,
  at: number,
  force = false,
  minInterval = HOVER_MOVE_MIN_INTERVAL_MS,
): HoverMovePlan {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(at)) {
    return { send: false, state: last ?? { x: 0, y: 0, at: 0 } };
  }
  const rx = Math.round(x);
  const ry = Math.round(y);
  if (force) return { send: true, state: { x: rx, y: ry, at } };
  if (last && last.x === rx && last.y === ry) return { send: false, state: last };
  if (last && at - last.at < Math.max(0, minInterval)) return { send: false, state: last };
  return { send: true, state: { x: rx, y: ry, at } };
}
