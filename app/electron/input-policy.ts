// overlay-smoke의 입력 정책을 그대로 이식한다.
// - 마우스 버튼 16(좌) / 32(우)가 살짝만 눌려도 라우팅을 바꾸지 않는다(게임 드래그 보호).
// - 토큰 유실 시 즉시 통과로 복구한다.
import {DEFAULT_CLICK_CHORD, isMinimapClickChord, matchesClickChord} from './click-chord';

export const OVERLAY_CHORD = DEFAULT_CLICK_CHORD; // 기본 Control + Shift, no Alt/Command

/** 클릭 수신 조합키. 큰 지도·패널·미니맵 모두 이 조합키를 공유한다(모드는 서로 배타적).
 *  게임 마우스 커서용 Alt는 여분으로 눌러도 일치한다(matchesClickChord 참조). */
export function isOverlayChord(state: number, mask: number = OVERLAY_CHORD): boolean {
  return matchesClickChord(state, mask);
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
  chordMask = OVERLAY_CHORD,
  minimap = false,
}: {
  state: number;
  overTarget: boolean;
  visible: boolean;
  healthy: boolean;
  wasReceiving: boolean;
  chordMask?: number;
  /** 미니맵 입력 모드: 설정 조합키 외에 Alt 단독·Command/Windows 단독도 수신 허용. */
  minimap?: boolean;
}): boolean {
  if (!visible || !healthy) return false;
  // 드래그 도중에는 라우팅을 바꾸지 않는다. 실패(토큰 유실) 시에도 즉시 통과로 복구한다.
  if (state & 48) return wasReceiving;
  const chord = minimap ? isMinimapClickChord(state, chordMask) : matchesClickChord(state, chordMask);
  return chord && overTarget;
}
