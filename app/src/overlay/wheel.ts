// Electron 창의 통과 정책과 별개로 잔여 wheel/관성 이벤트도 조합키를 재확인한다.
import {
  CHORD_ALT, CHORD_CTRL, CHORD_META, CHORD_SHIFT, DEFAULT_CLICK_CHORD, matchesClickChord,
} from '../../electron/input/click-chord';

function eventModifierMask(event: { ctrlKey: boolean; shiftKey: boolean; altKey: boolean; metaKey: boolean }): number {
  return (event.ctrlKey ? CHORD_CTRL : 0)
    | (event.shiftKey ? CHORD_SHIFT : 0)
    | (event.altKey ? CHORD_ALT : 0)
    | (event.metaKey ? CHORD_META : 0);
}

/** 현재 조합키와 일치하고 native armed일 때만 패널 스크롤을 허용한다.
 *  게임 마우스 커서용 Alt가 함께 눌린 휠도 허용한다(matchesClickChord 규칙). */
export function canScrollOverlay(
  armed: boolean,
  event: { ctrlKey: boolean; shiftKey: boolean; altKey: boolean; metaKey: boolean },
  chordMask: number = DEFAULT_CLICK_CHORD,
): boolean {
  return armed && matchesClickChord(eventModifierMask(event), chordMask);
}

export function installOverlayWheelGate(
  root: Document,
  isArmed: () => boolean,
  chordMask: () => number = () => DEFAULT_CLICK_CHORD,
): () => void {
  const wheel = (event: WheelEvent) => {
    // 조합키 휠의 Chromium 확대 및 슬라이더 값 변경도 막고 목록 스크롤만 수행한다.
    event.preventDefault();
    if (!canScrollOverlay(isArmed(), event, chordMask()) || !(event.target instanceof Element)) return;
    const panel = event.target.closest<HTMLElement>('[data-panel-root="1"]');
    if (!panel) return;
    let node: HTMLElement | null = event.target instanceof HTMLElement ? event.target : event.target.parentElement;
    while (node && panel.contains(node)) {
      const style = getComputedStyle(node);
      if (/auto|scroll/.test(style.overflowY) && node.scrollHeight > node.clientHeight) {
        const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? node.clientHeight : 1;
        // Shift+휠은 OS/Chromium에서 가로축으로 전달될 수 있다.
        // 목록은 세로이므로 세로 입력을 우선하고, 없으면 가로 입력을 사용한다.
        node.scrollTop += (event.deltaY || event.deltaX) * unit;
        return;
      }
      node = node.parentElement;
    }
  };
  root.addEventListener('wheel', wheel, { capture: true, passive: false });
  return () => root.removeEventListener('wheel', wheel, true);
}
