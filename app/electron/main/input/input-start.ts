// 입력 정책 시작: 네이티브 수식 키 모니터 연결과 주기 입력 갱신.
import path from 'node:path';
import { log } from '../../data/db';
import { shouldHideForGamePress } from '../../input/input-policy';
import { matchesClickChord, clickChordLabel } from '../../input/click-chord';
import { monitorModifiers } from '../../input/modifier-monitor';
import { onNativeState } from './input-native-state';
import { clearLocation } from '../runtime/calibration/location-apply';
import { broadcastInputState, updateInput } from '../overlay/overlay-input';
import { logFailure } from '../../support/errorhandler';
import { S } from '../../main-state';

function startNativeModifierMonitor(): void {
  try {
    S.stopModifiers = monitorModifiers(
      path.join(S.APP_ROOT, 'native'),
      (state: number) => handleNativeModifierState(state),
      (m: string) => handleModifierMonitorFailure(m),
    );
    log(S.db, 'info', 'input', `수식 키 모니터 시작 (${process.platform === 'win32' ? 'modifiers-windows.exe/PS 폴백' : 'modifiers-macos'})`);
  } catch (error) {
    logFailure(S.db, 'error', 'input', '수식 키 모니터 로드 실패', error);
  }
}

function handleNativeModifierState(state: number): void {
  // The physical helper is disabled in fixtures. Synthetic gesture
  // samples remain separate from this hardware presentation hint.
  const hide = shouldHideForGamePress(S.modifierState, state, S.startRequested && S.gameWindowReady && S.mapOpen && S.mapLocated, S.receiving);
  const previousModifiers = S.modifierState & 15;
  onNativeState(state, Date.now());
  if ((state & 15) !== previousModifiers) {
    log(S.db, 'info', 'input', `수식 키 ${previousModifiers} → ${state & 15} (받기=${matchesClickChord(state, S.overlayChordMask) ? '조합 일치' : '불일치'}, 설정=${clickChordLabel(S.overlayChordMask)})`);
  }
  if (!hide) return;
  S.minimumLocationCapturedAt = Date.now();
  clearLocation('지도 조작 시작 · 마커 숨김');
  S.engineHandleRef?.client.invalidateView();
}

function handleModifierMonitorFailure(message: string): void {
  log(S.db, 'warn', 'input', `수식 키 모니터: ${message}`);
  S.lastModifierAt = 0;
  broadcastInputState(true);
}

export function startInputPolicy(): void {
  const selftestInputOnly = process.argv.includes('--selftest-input');
  const selftest = process.argv.includes('--selftest');
  if (!S.fixtureMode && !selftestInputOnly && !selftest) startNativeModifierMonitor();
  S.inputTimer = setInterval(updateInput, 8);
}
