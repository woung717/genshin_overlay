// 엔진 인바운드 메시지 디스패치.
import type { EngineMessage, DetectionMessage, LocationMessage, MinimapMessage, MinimapPlaceMessage, GameWindowMessage, MinimapPlaceStats } from '../../../data/protocol/protocol';
import { log } from '../../../data/db';
import { clearLocation, handleLocation } from '../calibration/location-apply';
import { minimapDataActive } from '../../minimap/minimap-runtime-state';
import { broadcast } from '../../overlay/broadcast';
import { clearMinimapCloseVerify, resetMinimapState } from '../../minimap/minimap-state-reset';
import { notifyEngineMinimapSelfCheck } from '../../hoyolab/window/hoyolab-map-tracking';
import { hoyolabMapOpen } from '../../hoyolab/window/hoyolab-map-state';
import { broadcastMinimapState } from '../../minimap/minimap-state-payload';
import { hideOverlay, showOverlay } from '../../overlay/overlay-visibility';
import { publishCaptureDiagnostics } from '../../overlay/capture-diagnostics';
import { handleDetection, handleGameWindow } from '../../overlay/detection-handlers';
import { handleMinimap, handleMinimapPlace } from '../../minimap/minimap-messages';
import { notifyEngineMinimapAnchor } from '../../minimap/engine-anchor-sync';
import { S } from '../../../main-state';

type EngineHelloMessage = Extract<EngineMessage, { type: 'engine.hello' }>;
type EngineStatusMessage = Extract<EngineMessage, { type: 'engine.status' }>;
type EngineErrorMessage = Extract<EngineMessage, { type: 'engine.error' }>;
type EngineGameWindowsMessage = Extract<EngineMessage, { type: 'engine.game_windows' }>;

function handleEngineHello(msg: EngineHelloMessage): void {
  S.captureTelemetry.engineReady = true;
  log(S.db, 'info', 'engine', `엔진 READY; cockpit=${msg.engine} py=${msg.python} cv2=${msg.cv2} numpy=${msg.numpy}`);
  // 재연결/재시작 후 엔진이 현재 앵커·캐시 사용 상태를 알 수 있게 한다.
  notifyEngineMinimapAnchor(null, true);
  notifyEngineMinimapSelfCheck(hoyolabMapOpen());
}

function updateEngineSelectionState(state: string): void {
  if (S.selectionState !== 'pending' || !(state === 'primary_ok' || state === 'failed')) return;
  S.selectionState = state === 'primary_ok' ? 'confirmed' : 'failed';
  if (S.selectionTimer) clearTimeout(S.selectionTimer);
}

function updateMinimapPlaceStats(place: MinimapPlaceStats | null | undefined): void {
  if (!place) return;
  const signature = JSON.stringify(place);
  if (signature === S.minimapPlaceStatsSignature) return;
  S.minimapPlaceStatsSignature = signature;
  S.minimapPlaceStats = place;
  broadcastMinimapState();
}

function handleEngineStatus(msg: EngineStatusMessage): void {
  S.engineState = msg.state;
  S.engineDetail = msg.detail;
  if (msg.match_count !== undefined) {
    S.trackingPerformance = { ...S.trackingPerformance, match_count: msg.match_count, settled: msg.detail === '지도 정지 · 기존 마커 유지' };
  }
  S.captureTelemetry = {
    ...S.captureTelemetry,
    frames: msg.frame_count ?? S.captureTelemetry.frames,
    lastFrameAt: msg.last_frame_at ?? S.captureTelemetry.lastFrameAt,
    width: msg.frame_width ?? S.captureTelemetry.width,
    height: msg.frame_height ?? S.captureTelemetry.height,
    score: msg.detection_score ?? S.captureTelemetry.score,
  };
  updateEngineSelectionState(msg.state);
  updateMinimapPlaceStats(msg.minimap_place);
  broadcast('engine:status', { state: S.engineState, detail: S.engineDetail, fps: msg.fps });
}

function handleEngineError(msg: EngineErrorMessage): void {
  if (S.selectionState === 'pending') {
    S.selectionState = 'failed';
    if (S.selectionTimer) clearTimeout(S.selectionTimer);
  }
  S.engineState = 'failed';
  S.engineDetail = `${msg.scope}: ${msg.message}`;
  S.gameWindowReady = false;
  S.gameWindowVisible = false;
  S.gameWindowActive = false;
  S.gameWindowMinimized = false;
  hideOverlay();
  clearLocation(S.engineDetail);
  resetMinimapState();
  log(S.db, 'error', 'engine', S.engineDetail, msg.circumstance);
  broadcast('engine:status', { state: S.engineState, detail: S.engineDetail, fps: 0 });
}

function handleGameWindowsList(msg: EngineGameWindowsMessage): void {
  S.gameWindowsService.setList(
    msg.windows.map((w) => ({
      title: w.title,
      process_name: w.process_name,
      pid: w.pid,
      window_id: w.window_id,
      coordinate_space: w.coordinate_space,
      active: w.active,
      visible: w.visible,
      minimized: w.minimized,
      content_rect: w.content_rect ? { ...w.content_rect } : null,
    })),
  );
  broadcast('game:windows', S.gameWindowsService.list());
  if (S.previewsEnabled && !S.startRequested && msg.windows.some((w) => w.active && w.visible && !w.minimized)) {
    void S.windowThumbnails.get(S.gameWindowsService.list()).catch(() => undefined);
  }
}

export function onEngineMessage(msg: EngineMessage): void {
  try {
    switch (msg.type) {
      default:
        break;
      case 'engine.hello':
        handleEngineHello(msg);
        break;
      case 'engine.status':
        handleEngineStatus(msg);
        break;
      case 'engine.error':
        handleEngineError(msg);
        break;
      case 'engine.detection': handleDetection(msg as DetectionMessage); break;
      case 'engine.location': handleLocation(msg as LocationMessage); break;
      case 'engine.minimap': handleMinimap(msg as MinimapMessage); break;
      case 'engine.minimap.place': handleMinimapPlace(msg as MinimapPlaceMessage); break;
      case 'engine.game_window': handleGameWindow(msg as GameWindowMessage); break;
      case 'engine.game_windows':
        handleGameWindowsList(msg);
        break;
    }
    publishCaptureDiagnostics();
  } catch (error) {
    const detail = `엔진 메시지 처리 실패 type=${msg?.type ?? 'unknown'}: ${String(error)}`;
    try { log(S.db, 'error', 'engine', detail); } catch { console.error(detail); }
    S.engineDetail = detail;
    if (S.fixtureMode) throw error;
  }
}

