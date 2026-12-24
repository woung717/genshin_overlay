// 패널과 마커가 공유하는 DOM press 상관(마커 입력과 동등한 조작, STEP02A press 모듈화).
// - mousedown마다 press 식별자(id, down 시각, 좌표)를 기록한다.
// - click/contextmenu는 마지막 press의 식별자로 IPC를 보내고, 메인 제스처 트래커는
//   press.downAt이 포함된 물리 제스처 구간만 후보로 본다.
// - mac에서 Ctrl+좌클릭이 contextmenu(button=2)로 보고되어도 물리 정보는 메인이 판정한다.
// - 클릭 모드(수식 키 없이 수신)에서는 mousedown→mouseup 사이의 이동이 임계를 넘으면
//   드래그로 보고 클릭을 보내지 않는다(지도 이동 조작 보호).
// 렌더러가 새로고침(개발 리로드·크래시 복구)되면 모듈 카운터가 0부터 다시 시작한다.
// 메인 제스처 트래커는 프로세스 수명 동안 press.id를 기억하므로, 세션마다 다른 큰
// 시작값을 더해 이전 세션의 press.id와 절대 겹치지 않게 한다.
const PRESS_ID_EPOCH = Date.now() * 1000 + Math.floor(Math.random() * 1000);
let pressCounter = 0;
const presses = new Map<number, { id: number; downAt: number; x: number; y: number }>();

export interface DomPress {
  id: number;
  downAt: number;
}

export function recordPress(el: HTMLElement, at?: { clientX: number; clientY: number }): void {
  pressCounter += 1;
  const p = { id: PRESS_ID_EPOCH + pressCounter, downAt: Date.now(), x: at?.clientX ?? 0, y: at?.clientY ?? 0 };
  presses.set(p.id, p);
  if (presses.size > 64) {
    const key = presses.keys().next().value as number;
    presses.delete(key);
  }
  el.dataset.pressId = String(p.id);
}

export function pressOf(el: HTMLElement): DomPress | null {
  const raw = Number(el.dataset.pressId ?? 0);
  return presses.get(raw) ?? null;
}

/** mousedown부터 지금까지 포인터가 임계 이상 움직였으면 드래그로 본다. */
export function pressDragged(el: HTMLElement, at: { clientX: number; clientY: number }, threshold = 10): boolean {
  const raw = Number(el.dataset.pressId ?? 0);
  const p = presses.get(raw);
  if (!p) return false;
  return Math.hypot(at.clientX - p.x, at.clientY - p.y) > threshold;
}
