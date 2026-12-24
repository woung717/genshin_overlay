// HoYoLAB 관리 창 포커스/준비 대기/지도 tick 스케줄.
import { app } from 'electron';
import { openHoyolabManagerWindow } from './hoyolab-map-window';
import { hoyolabWebContents } from '../hoyolab-page-bridge';
import { waitForHoyolabManagerReady } from '../hoyolab-manager-state';
import { hoyolabMapVisible } from './hoyolab-map-flags';
import { applyHoyolabMapFollow, tickHoyolabMap } from './hoyolab-map-tracking';
import type { HoyolabManagerReadyResult } from '../../../main-types';
import { logFailure } from '../../../support/errorhandler';
import { S } from '../../../main-state';

export function focusHoyolabManagerWindow(): void {
  const shell = S.hoyolabManagerShell;
  if (!shell || shell.isDestroyed()) return;
  try {
    if (shell.isMinimized()) shell.restore();
    if (!shell.isVisible()) shell.show();
    shell.focus();
    hoyolabWebContents()?.focus();
    if (process.platform === 'darwin') app.focus({ steal: true });
  } catch (error) {
    logFailure(S.db, 'warn', 'hoyolab-map', 'HoYoLAB 관리 창 포커스 실패', error);
  }
}

/** 사용자가 설정 창에서 시작한 원격 작업 전에 같은 HoYoLAB 창을 관리 모드로 열고 어댑터 준비를 기다린다. */
export async function ensureHoyolabManagerReady(timeoutMs = 20000): Promise<HoyolabManagerReadyResult> {
  const opened = openHoyolabManagerWindow(true);
  if (!opened.ok) return { ok: false, error: opened.error };
  const win = S.hoyolabManagerShell ?? S.hoyolabMapWin;
  if (!win) return { ok: false, error: 'HoYoLAB 지도 창을 만들지 못했습니다.' };
  if (S.hoyolabManagerReady) return { ok: true };
  const ready = await waitForHoyolabManagerReady(win, timeoutMs);
  if (!ready) {
    return {
      ok: false,
      error: S.hoyolabManagerLastError ?? 'HoYoLAB 지도 페이지가 준비되지 않았습니다. 페이지가 열릴 때까지 기다린 뒤 다시 시도해야 합니다.',
    };
  }
  return { ok: true };
}

function scheduleHoyolabMapTickSoon(delayMs: number): void {
  S.hoyolabMapTickSoonTimer = setTimeout(() => {
    S.hoyolabMapTickSoonTimer = undefined;
    void tickHoyolabMap();
  }, Math.max(0, delayMs));
}

/** 미니맵/게임 창 갱신 직후 지도 창을 즉시 따라가게 한다. 여러 메시지는 한 번으로 합친다. */
export function scheduleHoyolabMapTick(delayMs = 16): void {
  if (S.shuttingDown || S.fixtureMode || !hoyolabMapVisible()) return;
  // 페이지가 느려 center 호출이 끝나지 않아도 창 위치는 바로 따라가게 한다.
  applyHoyolabMapFollow();
  if (S.hoyolabMapTickSoonTimer) return;
  scheduleHoyolabMapTickSoon(delayMs);
}

