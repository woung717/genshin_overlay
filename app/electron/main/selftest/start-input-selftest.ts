// 입력 셀프테스트 진입점(준비/시나리오/종료 오케스트레이션).
import { CHORD_CTRL, CHORD_SHIFT } from '../../input/click-chord';
import { broadcastInputState, updateInput } from '../overlay/overlay-input';
import { finishInputSelftest } from '../input/input-native-state';
import { prepareInputFixtures, waitForInputSelftestReady } from './input-selftest-fixtures';
import { runBasicClickScenarios, runGestureOwnershipScenarios } from './input-selftest-basic';
import { runPendingCorrelationScenarios } from './input-selftest-pending';
import { runOverlayTargetScenarios } from './input-selftest-overlay';
import { readPanelCountsBefore, runPanelBasicScenarios } from './input-selftest-panel-basic';
import { runPanelSettingsScenarios } from './input-selftest-panel-settings';
import { S } from '../../main-state';

export async function startInputSelftest(): Promise<void> {
  // selftest의 물리 상태/이벤트는 Ctrl+Shift(3)로 고정되어 있다. 기본값 변경과 무관하게
  // 복합 조합 경로를 그대로 검증하도록 조합키를 명시한다(프로세스 종료 시 저장하지 않음).
  S.overlayChordMask = CHORD_CTRL | CHORD_SHIFT;
  broadcastInputState(true);
  updateInput();
  const started = Date.now();
  const ready = await waitForInputSelftestReady(started);
  if (!ready.markers || !ready.targets || S.inputTargets.length === 0) {
    finishInputSelftest();
    return;
  }
  if (!(await prepareInputFixtures())) {
    finishInputSelftest();
    return;
  }
  await runBasicClickScenarios();
  await runGestureOwnershipScenarios();
  await runPendingCorrelationScenarios();
  await runOverlayTargetScenarios();
  const countsBefore = await readPanelCountsBefore();
  await runPanelBasicScenarios(countsBefore);
  await runPanelSettingsScenarios();
}

