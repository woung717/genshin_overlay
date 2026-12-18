// 입력 셀프테스트 DOM 이벤트/IPC 호출 도우미.
import { sleep } from '../overlay/probe';
import type { MarkerIpcControlResult, MarkerIpcResult, PressInit } from '../../main-types';
import { S } from '../../main-state';

/** DOM 대상 요소를 찾아 화면 안에 있는 첫 항목/센터 좌표를 돌려주는 JS 스니펫. */
export function domTargetSnippet(selector: string): string {
  return `const els = Array.from(document.querySelectorAll(${JSON.stringify(selector)}));
   const target = els.find(el => { const r = el.getBoundingClientRect(); return r.x >= 0 && r.y >= 0 && r.x < window.innerWidth && r.y < window.innerHeight; }) || els[0];
   if (!target) return false;`;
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
  return `new MouseEvent(${JSON.stringify(kind)}, { bubbles: true, cancelable: true, view: window, ctrlKey: ${init.ctrlKey}, shiftKey: ${init.shiftKey}, altKey: ${init.altKey ?? false}, button: ${init.button}, buttons: ${init.buttons} })`;
}

/**
 * press 상관 헬퍼: (mousedown → up 이벤트)를 한 번에 실행한다.
 * 실제 브라우저 입력과 동일한 down→up 시퀀스로 renderer의 press 기록을 만들고
 * markers:input IPC를 실제 bridge 경로로 통과시킨다.
 */
export function pressClick(kind: 'click' | 'contextmenu', init: PressInit, selector = '[data-marker-hit="1"]'): Promise<boolean> {
  return execDom(
    `(() => { ${domTargetSnippet(selector)}
      target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window, button: 0, buttons: 1 }));
      target.dispatchEvent(${mouseEventScript(kind, init)});
      return true;
    })()`,
  );
}

/** press 시작만(mousedown). renderer가 data-press-id를 기록하고, 식별자를 반환한다. */
export async function pressStart(selector = '[data-marker-hit="1"]'): Promise<number | null> {
  try {
    const result = await S.overlay?.webContents.executeJavaScript(
      `(() => { ${domTargetSnippet(selector)}
        target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window, button: 0, buttons: 1 }));
        const v = Number(target.getAttribute('data-press-id') ?? '0');
        return Number.isFinite(v) && v > 0 ? v : null;
      })()`,
      true,
    );
    return typeof result === 'number' && result > 0 ? result : null;
  } catch { return null; }
}

/** press 종료(click/contextmenu). press 기록이 남은(mousedown된) 화면안 마커 요소에 발행한다. */
export function pressEnd(kind: 'click' | 'contextmenu', init: PressInit): Promise<boolean> {
  const ev = mouseEventScript(kind, init);
  return execDom(
    `(() => {
      const els = Array.from(document.querySelectorAll('[data-marker-hit="1"][data-press-id]'));
      const target = els.find(el => { const result = el.getBoundingClientRect(); return result.x >= 0 && result.y >= 0 && result.x < window.innerWidth && result.y < window.innerHeight; }) || els[0];
      if (!target) return false;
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
