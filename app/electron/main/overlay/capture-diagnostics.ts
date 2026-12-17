// 캡처 진단 스냅샷과 상태 방송.
import { captureFeedback, CaptureDiagnostics } from '../../capture/capture-status';
import { broadcast } from './broadcast';
import { S } from '../../main-state';

export function publishCaptureDiagnostics(): void {
  S.captureRevision++;
  const d=captureSnapshot();
  const feedback=captureFeedback(d);
  const summary=feedback.title;
  if(summary!==S.lastCaptureSummary){S.lastCaptureSummary=summary;S.captureEvents.unshift({at:Date.now(),text:summary});S.captureEvents.splice(12);}
  broadcast('capture:status',captureSnapshot());
}

export function captureSnapshot(): CaptureDiagnostics & {performance:Record<string,unknown>} {
  return {...S.captureTelemetry,performance:S.trackingPerformance,revision:S.captureRevision,selected:S.selectedWindow,selection:S.selectionState,requested:S.startRequested,
    engineState: S.engineState,detail:S.engineDetail,mapOpen: S.mapOpen,located:S.mapLocated,mapId:S.currentMapId,floorId:S.lastFloor,
    markers:S.currentMarkers.length,overlayVisible: S.overlayVisible,testUntil:S.overlayTestUntil,events:[...S.captureEvents],inputError:S.overlayActivationProtection.error};
}

