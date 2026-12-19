// 입력 셀프테스트 DOM 이벤트/IPC 호출 도우미.
import { sleep } from '../overlay/probe';
import type { MarkerIpcControlResult, MarkerIpcResult, PressInit } from '../../main-types';
import { S } from '../../main-state';

export const MARKER_HIT_LAYER_SELECTOR = '[data-marker-hit-layer="1"]';

/** DOM 대상 요소를 찾아 화면 안에 있는 첫 항목/센터 좌표를 돌려주는 JS 스니펫. */
export function domTargetSnippet(selector: string): string {
  return `const els = Array.from(document.querySelectorAll(${JSON.stringify(selector)}));
   const target = els.find(el => { const r = el.getBoundingClientRect(); return r.x >= 0 && r.y >= 0 && r.x < window.innerWidth && r.y < window.innerHeight; }) || els[0];
   if (!target) return false;`;
}

/**
 * DOM 대상+이벤트 좌표 결정 스니펫.
 * 마커 단일 히트 레이어는 실제 첫 표시 마커의 기하 히트박스 중심(clientX/Y)으로
 * 이벤트를 보내야 공용 기하 히트 테스트가 마커를 찾는다. 그 외 DOM 대상은 요소 중앙.
 */
function targetWithPointSnippet(selector: string, point?: { x: number; y: number }): string {
  return `${domTargetSnippet(selector)}
   let point = ${point ? JSON.stringify(point) : 'null'};
   if (!point) {
     if (target.hasAttribute('data-marker-hit-layer')) {
       const probe = window.__genshinOverlayProbe ? window.__genshinOverlayProbe() : null;
       const m = probe && probe.firstDomMarker;
       if (!m || !(m.w > 0) || !(m.h > 0)) return false;
       point = { x: m.x + m.w / 2, y: m.y + m.h / 2 };
     } else {
       const r = target.getBoundingClientRect();
       point = { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
     }
   }`;
}

/** 패널 press 시나리오: 커서를 대상 요소 중앙으로 이동시켜 overTarget/수신을 성립시킨다. */
export async function aimCursorAt(selector: string): Promise<boolean> {
  try {
    const result = await S.overlay?.webContents.executeJavaScript(
      `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const result = el.getBoundingClientRect(); return { x: Math.round(result.x + result.width / 2), y: Math.round(result.y + result.height / 2) }; })()`,
      true,
    ) as { x: number; y: number } | null;
    if (!result) return false;
    S.fakeCursor = { x: result.x, y: result.y };
    await sleep(40);
    return true;
  } catch { return false; }
}

export async function execDom(script: string): Promise<boolean> {
  try {
    const result = await S.overlay?.webContents.executeJavaScript(script, true);
    return Boolean(result);
  } catch { return false; }
}

function mouseEventScript(kind: string, init: PressInit): string {
  return `new MouseEvent(${JSON.stringify(kind)}, { bubbles: true, cancelable: true, view: window, clientX: point.x, clientY: point.y, ctrlKey: ${init.ctrlKey}, shiftKey: ${init.shiftKey}, altKey: ${init.altKey ?? false}, button: ${init.button}, buttons: ${init.buttons} })`;
}

function mouseDownScript(): string {
  return `new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window, clientX: point.x, clientY: point.y, button: 0, buttons: 1 })`;
}

/**
 * press 상관 헬퍼: (mousedown → up 이벤트)를 한 번에 실행한다.
 * 실제 브라우저 입력과 동일한 down→up 시퀀스로 renderer의 press 기록을 만들고
 * markers:input IPC를 실제 bridge 경로로 통과시킨다.
 */
export function pressClick(
  kind: 'click' | 'contextmenu',
  init: PressInit,
  selector = MARKER_HIT_LAYER_SELECTOR,
  point?: { x: number; y: number },
): Promise<boolean> {
  return execDom(
    `(() => { ${targetWithPointSnippet(selector, point)}
      target.dispatchEvent(${mouseDownScript()});
      target.dispatchEvent(${mouseEventScript(kind, init)});
      return true;
    })()`,
  );
}

/** press 시작만(mousedown). renderer가 data-press-id를 기록하고, 식별자를 반환한다. */
export async function pressStart(
  selector = MARKER_HIT_LAYER_SELECTOR,
  point?: { x: number; y: number },
): Promise<number | null> {
  try {
    const result = await S.overlay?.webContents.executeJavaScript(
      `(() => { ${targetWithPointSnippet(selector, point)}
        target.dispatchEvent(${mouseDownScript()});
        const v = Number(target.getAttribute('data-press-id') ?? '0');
        return Number.isFinite(v) && v > 0 ? v : null;
      })()`,
      true,
    );
    return typeof result === 'number' && result > 0 ? result : null;
  } catch { return null; }
}

/** press 종료(click/contextmenu). press 기록이 남은 단일 마커 히트 레이어에 첫 마커 중심으로 발행한다. */
export function pressEnd(
  kind: 'click' | 'contextmenu',
  init: PressInit,
  point?: { x: number; y: number },
): Promise<boolean> {
  const ev = mouseEventScript(kind, init);
  return execDom(
    `(() => {
      const els = Array.from(document.querySelectorAll('[data-marker-hit-layer="1"][data-press-id]'));
      const target = els.find(el => { const result = el.getBoundingClientRect(); return result.x >= 0 && result.y >= 0 && result.x < window.innerWidth && result.y < window.innerHeight; }) || els[0];
      if (!target) return false;
      let point = ${point ? JSON.stringify(point) : 'null'};
      if (!point) {
        const probe = window.__genshinOverlayProbe ? window.__genshinOverlayProbe() : null;
        const m = probe && probe.firstDomMarker;
        if (!m || !(m.w > 0) || !(m.h > 0)) return false;
        point = { x: m.x + m.w / 2, y: m.y + m.h / 2 };
      }
      target.dispatchEvent(${ev});
      return true;
    })()`,
  );
}

/** renderer에서 직접 markers:input IPC를 호출한다(DOM press 없는 지연/직접 경로 검증용). */
export async function invokeMarkersIpc(payload: Record<string, unknown>): Promise<MarkerIpcResult> {
  try {
    const result = await S.overlay?.webContents.executeJavaScript(
      `window.genshinOverlay ? window.genshinOverlay.invoke('markers:input', ${JSON.stringify(payload)}) : null`,
      true,
    );
    return result as { ok: boolean; reason?: string; mutated?: string } | null;
  } catch { return null; }
}

/** control 창의 webContents에서 같은 채널을 호출해 sender 검증을 통과시키지 못하게 한다. */
export async function invokeMarkersIpcFromControl(payload: Record<string, unknown>): Promise<MarkerIpcControlResult> {
  if (!S.mainWin || S.mainWin.isDestroyed()) return null;
  try {
    const result = await S.mainWin.webContents.executeJavaScript(
      `window.genshinOverlay ? window.genshinOverlay.invoke('markers:input', ${JSON.stringify(payload)}) : null`,
      true,
    );
    return result as { ok: boolean; reason?: string } | null;
  } catch { return null; }
}
