// 캡처 시작 준비와 엔진 호출.
import { checkGameElevation } from '../input/input-diagnostics';
import { clearCalibrationCaches } from '../runtime/calibration/calibration-apply';
import { resetMinimapState } from '../minimap/minimap-state-reset';
import { syncHoyolabMapVisibility } from '../hoyolab/window/hoyolab-map-tracking';
import { S } from '../../main-state';

export function startCapture(source: 'window' | 'fixture'): void {
  S.minimumLocationCapturedAt = 0;
  S.markerZoomSizer.reset();
  S.markerZoomScale = 1;
  clearCalibrationCaches();
  resetMinimapState();
  if (source !== 'fixture' && S.fixtureGuard.denyCapture(`startCapture(${source})`)) return;
  S.startRequested = true;
  // 관리자 권한 게임 포커스 중 조합키 감지 차단 여부를 진단에 반영한다.
  if (source === 'window' && S.selectedPid) checkGameElevation(S.selectedPid);
  S.engineHandleRef?.client.startCapture(source);
  S.engineStarted = true;
  syncHoyolabMapVisibility();
}
