// 미니맵 추적 상태 초기화/검증 대기 정리.
import { clearMinimapRoster } from './minimap-roster-push';
import { clearMinimapAnchor } from './minimap-anchor-state';
import { notifyEngineMinimapAnchor } from './engine-anchor-sync';
import { broadcast } from '../overlay/broadcast';
import { broadcastMinimapState, logMinimapDiagnostic } from './minimap-state-payload';
import { hideOverlay } from '../overlay/overlay-visibility';
import { S } from '../../main-state';

export function resetMinimapState(): void {
  disarmMapResumeGrace();
  S.gameWindowSuspended = false;
  S.restoreGeometryPending = false;
  S.restoreGeometryWaitLogged = false;
  clearMinimapAnchor();
  S.minimapAutoStatus = S.minimapSettingsCache?.auto === false ? { state: 'off' } : { state: 'idle' };
  S.minimapPendingLogged = false;
  S.minimapCircleCapture = null;
  S.minimapCircleDip = null;
  S.minimapVisible = false;
  S.minimapLost = false;
  S.minimapPlaceStats = null;
  S.minimapPlaceStatsSignature = '';
  S.minimapSession = -1;
  S.minimapCorrectionSession = -1;
  S.minimapCorrectionId = -1;
  S.minimapPlaceGraceUntil = 0;
  S.minimapMapClosedAt = 0;
  clearMinimapCloseVerify();
  S.minimapCapturedAt = 0;
  S.minimapMarkerCount = 0;
  clearMinimapRoster();
  if (!S.mapOpen) {
    S.currentMarkers = [];
    S.rosterSignature = '';
    broadcast('markers:set', []);
    broadcast('engine:location', { located: false, reason: '미니맵 기준 초기화' });
    hideOverlay();
  }
  notifyEngineMinimapAnchor(null, true);
  broadcastMinimapState();
  logMinimapDiagnostic('reset');
}

/** 지도 닫힘 지형 확인 대기 상태와 그 기준 앵커를 버린다. */
export function clearMinimapCloseVerify(): void {
  S.minimapCloseVerifyPending = false;
  S.minimapCloseAnchor = null;
  S.minimapCloseTrack = null;
  S.minimapCloseScale = 0;
  if (S.minimapCloseVerifyTimer) {
    clearTimeout(S.minimapCloseVerifyTimer);
    S.minimapCloseVerifyTimer = undefined;
  }
}

export function disarmMapResumeGrace(): void {
  S.mapResumeGraceUntil = 0;
  S.mapResumeMaskLogged = false;
  if (S.mapResumeGraceTimer) {
    clearTimeout(S.mapResumeGraceTimer);
    S.mapResumeGraceTimer = undefined;
  }
}

