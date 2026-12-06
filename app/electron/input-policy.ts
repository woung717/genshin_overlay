// overlay-smoke의 입력 정책을 그대로 이식한다.
// - 마우스 버튼 16(좌) / 32(우)가 살짝만 눌려도 라우팅을 바꾸지 않는다(게임 드래그 보호).
// - 토큰 유실 시 즉시 통과로 복구한다.

export const OVERLAY_CHORD = 1 | 2; // Control + Shift, no Alt/Command

export function isOverlayChord(state: number): boolean {
  return (state & 15) === OVERLAY_CHORD;
}

/** 미니맵 마커: 조합키(Ctrl+Shift) 없이 Command만 누른 채 클릭한다.
 *  게임 내 마우스 포인터를 살리는 Alt는 함께 눌러도 된다. Ctrl/Shift는 제외해
 *  큰 지도·패널 입력과 섞이지 않게 한다. */
export const MINIMAP_CHORD = 8; // Command / Windows key

export function isMinimapChord(state: number): boolean {
  return (state & MINIMAP_CHORD) !== 0 && (state & (1 | 2)) === 0;
}

/** Physical game presses invalidate the view before the next capture arrives. */
export function shouldHideForGamePress(previous:number,current:number,gameViewVisible:boolean,overlayReceiving:boolean):boolean {
  return gameViewVisible && !overlayReceiving && !(previous & 16) && !!(current & 16);
}

export function shouldReceiveMouse({
  state,
  overTarget,
  visible,
  healthy,
  wasReceiving,
  minimap = false,
}: {
  state: number;
  overTarget: boolean;
  visible: boolean;
  healthy: boolean;
  wasReceiving: boolean;
  minimap?: boolean;
}): boolean {
  if (!visible || !healthy) return false;
  // 드래그 도중에는 라우팅을 바꾸지 않는다. 실패(토큰 유실) 시에도 즉시 통과로 복구한다.
  if (state & 48) return wasReceiving;
  return (minimap ? isMinimapChord(state) : isOverlayChord(state)) && overTarget;
}
