// 네이티브 수식 키/버튼 sample 처리와 입력 셀프테스트 시나리오/종료.
import fs from 'node:fs';
import { reportError } from '../../support/errorhandler';
import type { GestureBeginContext } from '../../input/gesture';
import { isMinimapClickChord, matchesClickChord } from '../../input/click-chord';
import { isMinimapInputMode } from '../minimap/minimap-runtime-state';
import { isOverlayWindowAlive, computeOverTarget } from '../overlay/overlay-input';
import { exitApp } from '../runtime/app-lifecycle';
import { sleep } from '../overlay/probe';
import { aimCursorAt, pressClick } from '../selftest/input-selftest-dom';
import { S } from '../../main-state';

/** selftest: native 수식 키/버튼 비트를 가짜 스트림으로 공급. */
export function onNativeNative(state: number): void {
  onNativeState(state, Date.now());
}

/** native 수식 키/버튼 sample 수신(모니터또는 selftest 가짜 공급). */
export function onNativeState(state: number, at: number): void {
  // down edge에서 보관할 시작 맥락은 sample 적용 전의 심박 상태로 평가한다.
  // → 오랜 공백 직후 첫 sample의 제스처는 무소유로 시작해 claim 불가(무효화 정책과 정합).
  const beginCtx = gestureBeginContext(state, at);
  S.modifierState = state;
  S.lastModifierAt = at;
  S.gestureTracker.push(state, at, beginCtx);
}

/** 물리 down 시점의 제스처 소유권 맥락 — review 1차 항목: 시작 조건 보관. */
export function gestureBeginContext(state: number, at: number): GestureBeginContext {
  const visible = isOverlayWindowAlive() && S.overlayVisible;
  const healthy = visible && S.overlayActivationProtection.ok && at - S.lastModifierAt < 350;
  // down sample 자체에 조합키가 포함되어야 소유권 생김. 미니맵은 Alt/Command(Win)
  // 단독도 조합키로 인정하고, 클릭 모드에서는 수신 중(receiving)이면 소유권을 준다.
  const chord = S.clickMode
    ? S.receiving
    : isMinimapInputMode() ? isMinimapClickChord(state, S.overlayChordMask) : matchesClickChord(state, S.overlayChordMask);
  const overTarget = computeOverTarget();
  const owned = S.receiving && chord && healthy && overTarget && visible;
  return { owned, overTarget, visible, healthy };
}

/** 패널 press 한 번 물리 스케줄: aim → chord arm(심박 유지) → 좌/우 down → dispatch → release. */
export async function panelPress(kind: 'click' | 'contextmenu', selector: string, nativeState = 19): Promise<boolean> {
  await aimCursorAt(selector);
  await onNativeNative(3); await sleep(40);
  await onNativeNative(nativeState); await sleep(25);
  const clickResult = await pressClick(kind, { ctrlKey: true, shiftKey: true, altKey: false, button: kind === 'contextmenu' ? 2 : 0, buttons: nativeState === 35 ? 2 : 1 }, selector);
  await onNativeNative(3); await sleep(40);
  await sleep(250);
  return clickResult;
}

export function finishInputSelftest(): void {
  const ok = S.inputChecks.every((c) => c.pass);
  const result = {
    ok,
    checks: S.inputChecks,
    routeLog: S.inputRouteLog,
    receivingTimeline: S.receivingTimeline,
    /** 무효화 기록(helper 공백/숨김/지도 종료 시 claim 불가로 만든 제스처 수) */
    invalidations: S.gestureTracker.invalidations,
    /** 등록된 실제 히트타깃(클리핑 통과 마커)과 rect 수 */
    registeredMarkerCount: S.registeredMarkerKeys.size,
    inputTargets: S.inputTargets.length,
  };
  const out = process.env.GENSHIN_OVERLAY_SELFTEST_OUT;
  try {
    if (out) fs.writeFileSync(out, JSON.stringify(result, null, 2), { mode: 0o600 });
  } catch (e) { reportError('input selftest 결과 기록 실패', e); exitApp(5); return; }
  const fails = S.inputChecks.filter((c) => !c.pass).map((c) => `${c.name}(${c.detail})`).join(', ');
  console.log(`INPUT_SELFTEST_${ok ? 'OK' : 'FAIL'}. checks=${S.inputChecks.length} fails=${fails || 'none'}`);
  exitApp(ok ? 0 : 5);
}
