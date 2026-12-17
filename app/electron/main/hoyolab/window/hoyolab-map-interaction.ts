// HoYoLAB 지도 창 조작 모드(키보드/포커스) 전환.
import { log } from '../../../data/db';
import { setWindowActivationProtection } from '../../../capture/overlay-window';
import path from 'node:path';
import { hoyolabWebContents } from '../hoyolab-page-bridge';
import { broadcastHoyolabMapState } from './hoyolab-map-state';
import { clearHoyolabInteractionTimer, invalidateHoyolabAreaSelection, stopHoyolabMapInteraction } from './hoyolab-map-tracking';
import type { HoyolabInteractionResult } from '../../../main-types';
import { S } from '../../../main-state';

const INTERACTION_TIMEOUT_MS = 120_000;

function interactionGuardError(next: boolean): string | null {
  if (next && S.mapOpen && !S.hoyolabManagerMode) return '게임 지도 화면에서는 지도 창을 숨깁니다. 지도를 닫은 뒤 다시 시도해 주세요.';
  if (next && S.gameWindowMinimized && !S.hoyolabManagerMode) return '게임 창이 최소화되어 지도 창을 표시하지 않습니다.';
  return null;
}

function scheduleInteractionTimeout(): void {
  clearHoyolabInteractionTimer();
  S.hoyolabMapInteractionTimer = setTimeout(() => stopHoyolabMapInteraction(true), INTERACTION_TIMEOUT_MS);
}

async function enableHoyolabMapInteraction(win: NonNullable<typeof S.hoyolabMapWin>): Promise<void> {
  win.setFocusable(true);
  win.setMovable(true);
  // macOS의 비활성 패널 태그를 먼저 풀어야 포커스/키보드 입력이 들어간다.
  const protection = await setWindowActivationProtection(win, path.join(S.APP_ROOT, 'native'), false);
  if (!protection.ok) log(S.db, 'warn', 'hoyolab-map', `지도 창 활성화 보호 해제 실패: ${protection.error ?? ''}`);
  win.show();
  win.focus();
  hoyolabWebContents()?.focus();
  scheduleInteractionTimeout();
}

function reapplyProtectionAfterPlayMode(win: NonNullable<typeof S.hoyolabMapWin>): void {
  void setWindowActivationProtection(win, path.join(S.APP_ROOT, 'native'), true).then((result) => {
    if (!result.ok) log(S.db, 'warn', 'hoyolab-map', `지도 창 활성화 보호 재적용 실패: ${result.error ?? ''}`);
  });
}

function disableHoyolabMapInteraction(win: NonNullable<typeof S.hoyolabMapWin>): void {
  win.setFocusable(false);
  win.setMovable(false);
  win.blur();
  reapplyProtectionAfterPlayMode(win);
}

export async function setHoyolabMapInteraction(enabled: boolean): Promise<HoyolabInteractionResult> {
  const next = enabled === true;
  const win = S.hoyolabMapWin;
  if (!win || win.isDestroyed()) return Promise.resolve({ ok: false, interaction: S.hoyolabMapInteraction, error: 'HoYoLAB 지도 창이 열려 있지 않습니다.' });
  const guardError = interactionGuardError(next);
  if (guardError) return Promise.resolve({ ok: false, interaction: S.hoyolabMapInteraction, error: guardError });
  if (next === S.hoyolabMapInteraction) {
    if (next) scheduleInteractionTimeout();
    return Promise.resolve({ ok: true, interaction: next });
  }
  clearHoyolabInteractionTimer();
  S.hoyolabMapInteraction = next;
  if (!next) invalidateHoyolabAreaSelection();
  try {
    if (!(!next && S.hoyolabManagerMode)) {
      if (next) await enableHoyolabMapInteraction(win);
      else disableHoyolabMapInteraction(win);
    }
  } catch (error) {
    S.hoyolabMapInteraction = !next;
    return { ok: false, interaction: S.hoyolabMapInteraction, error: String(error) };
  }
  log(S.db, 'info', 'hoyolab-map', `지도 창 ${next ? '조작 모드(키보드 허용, 2분)' : '플레이 모드(비활성 클릭)'}`);
  broadcastHoyolabMapState(true);
  return { ok: true, interaction: next };
}
