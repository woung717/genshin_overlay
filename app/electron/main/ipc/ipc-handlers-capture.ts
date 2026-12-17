// IPC 핸들러: 캡처/인식/입력/마커 상세 관련 채널.
import fs from 'node:fs';
import { log } from '../../data/db';
import { captureSnapshot, publishCaptureDiagnostics } from '../overlay/capture-diagnostics';
import { hideOverlay } from '../overlay/overlay-visibility';
import { resolveDataPath } from '../runtime/engine/engine-config';
import { routeMarkerInput } from '../markers/marker-input-routing';
import { routePanelInput } from '../panel/panel-input-routing';
import { startCapture } from '../overlay/capture-start';
import { broadcastMinimapState } from '../minimap/minimap-state-payload';
import { broadcast } from '../overlay/broadcast';
import { clearLocation } from '../runtime/calibration/location-apply';
import { clearMinimapAnchor } from '../minimap/minimap-anchor-state';
import { resetMinimapState } from '../minimap/minimap-state-reset';
import { syncHoyolabMapVisibility } from '../hoyolab/window/hoyolab-map-tracking';
import { applyShortcuts } from '../runtime/shortcuts';
import { setClickMode } from '../runtime/tray/tray';
import { resolveMarkerDetail } from '../markers/marker-detail-resolve';
import { S } from '../../main-state';

function broadcastCurrentMarkerShift(): void {
  if (S.minimapRoster) broadcast('markers:shift', S.minimapRosterShift);
}

function readRecognitionCatalog(): unknown {
  try {
    return {
      maps: [{ id: 2, name: '테이바트' }, { id: 7, name: '연하궁' }, { id: 9, name: '층암거연 지하' }, { id: 34, name: '지난날의 바다' }],
      floors: JSON.parse(fs.readFileSync(resolveDataPath('data/floors.json'), 'utf8')),
    };
  } catch (error) {
    return { error: `인식 카탈로그를 읽지 못했습니다: ${String(error)}` };
  }
}

function stopCaptureHandler(): { ok: true; capture: ReturnType<typeof captureSnapshot> } {
  S.startRequested = false;
  S.hoyolabMapExplicitlyOpen = false;
  S.engineStarted = false;
  S.gameWindowReady = S.fixtureMode;
  S.gameWindowVisible = false;
  S.gameWindowActive = false;
  S.gameWindowMinimized = false;
  S.mapOpen = false;
  hideOverlay();
  clearLocation('캡처 중지');
  resetMinimapState();
  broadcast('engine:map', { open: false, minimap: false });
  S.engineHandleRef?.client.stopCapture();
  syncHoyolabMapVisibility();
  publishCaptureDiagnostics();
  return { ok: true, capture: captureSnapshot() };
}

function handleCaptureStart(): unknown {
  if (!S.fixtureMode && S.selectedPid === null) return { ok: false, error: '게임 창을 먼저 선택해 주세요.' };
  if (!S.fixtureMode && S.selectionState !== 'confirmed') return { ok: false, error: '창 선택 확인이 완료된 뒤 다시 시도해 주세요.' };
  S.startRequested = true;
  S.captureTelemetry.lastFrameAt = 0;
  startCapture(S.fixtureMode ? 'fixture' : S.currentSource);
  syncHoyolabMapVisibility();
  publishCaptureDiagnostics();
  return { ok: true, capture: captureSnapshot() };
}

function handleCaptureSource(payload: unknown): unknown {
  if (S.fixtureGuard.denyCapture('capture:source(window)')) return { error: 'fixture 모드에서 창 캡처 전환 금지' };
  const p = payload as { source: 'window' | 'fixture' };
  if (p.source !== 'window' && p.source !== 'fixture') return { error: '캡처 소스 오류' };
  S.currentSource = p.source;
  S.gameWindowReady = S.fixtureMode;
  S.mapOpen = false;
  hideOverlay();
  clearLocation('캡처 소스 변경');
  resetMinimapState();
  S.engineHandleRef?.client.stopCapture();
  S.engineHandleRef?.client.setSource(p.source, S.windowTitleHint);
  if (S.startRequested) S.engineHandleRef?.client.startCapture(p.source);
  return true;
}

function handleRecognitionLayer(payload: unknown): unknown {
  const p = payload as { mode: 'auto' | 'surface' | 'floor'; map_id?: number | null; floor_id?: number | null };
  if (!p || !['auto', 'surface', 'floor'].includes(p.mode)) return { error: '층 모드 오류' };
  const nextMapId = p.map_id ?? null;
  const nextFloor = p.mode === 'floor' ? p.floor_id ?? null : null;
  if (p.mode === 'floor' && !nextFloor) return { error: '층을 선택하세요' };
  S.manualMapId = nextMapId;
  S.manualFloor = nextFloor;
  clearLocation('인식 범위 변경');
  clearMinimapAnchor();
  broadcastMinimapState();
  S.engineHandleRef?.client.setLayer(p.mode, S.manualFloor, S.manualMapId);
  return true;
}

function handlePerformanceRendered(payload: unknown, sender?: Electron.WebContents): boolean {
  if (sender !== S.overlay?.webContents || !payload || typeof payload !== 'object') return false;
  const p = payload as { captured_at?: number; render_ms?: number; pixi_renderer?: unknown };
  if (typeof p.captured_at === 'number' && Date.now() - p.captured_at >= 0 && Date.now() - p.captured_at < S.RECENT_PERF_WINDOW_MS) {
    S.trackingPerformance = { ...S.trackingPerformance, renderer_age_ms: Date.now() - p.captured_at, render_ms: p.render_ms };
  }
  if (typeof p.pixi_renderer === 'string' && p.pixi_renderer && S.trackingPerformance.pixi_renderer !== p.pixi_renderer) {
    S.trackingPerformance = { ...S.trackingPerformance, pixi_renderer: p.pixi_renderer };
    log(S.db, 'info', 'gpu', `Pixi renderer: ${p.pixi_renderer}`);
  }
  return true;
}

function handleMarkersCurrent(): typeof S.currentMarkers {
  // snapshot 응답이 renderer에 적용된 뒤 현재 shift를 다시 보내 마커가
  // 원점에 잠깐 머무는 것을 막는다(렌더러 리로드·초기 snapshot 경로).
  if (S.minimapRoster) setImmediate(broadcastCurrentMarkerShift);
  return S.currentMarkers;
}

function handleMarkersInput(payload: unknown, sender?: Electron.WebContents): unknown {
  return routeMarkerInput(payload as { kind: 'click' | 'contextmenu'; map_id: number; point_id: number; press?: { id: number; downAt: number } | null }, sender ?? null);
}

function handleHoyolabDetail(payload: unknown, sender?: Electron.WebContents): unknown {
  // 말풍선은 오버레이 마커에서만 요청한다. 설정 창/외부 sender의 임의 조회를 막는다.
  if (!S.overlay || S.overlay.isDestroyed() || sender !== S.overlay.webContents) {
    return { ok: false, error: '오버레이에서만 마커 상세를 요청할 수 있습니다.' };
  }
  const pointId = Number((payload as { point_id?: unknown } | null)?.point_id);
  return resolveMarkerDetail(pointId);
}

function handlePanelInput(payload: unknown, sender?: Electron.WebContents): unknown {
  return routePanelInput(payload, sender ?? null);
}

function handleShortcutsSet(payload: unknown): unknown {
  const p = payload as { toggle?: string; quit?: string; clickChord?: string };
  return applyShortcuts({
    toggle: typeof p.toggle === 'string' && p.toggle.trim() ? p.toggle.trim() : undefined,
    quit: typeof p.quit === 'string' && p.quit.trim() ? p.quit.trim() : undefined,
    clickChord: typeof p.clickChord === 'string' && p.clickChord.trim() ? p.clickChord.trim() : undefined,
  });
}

function handleInputSetClickMode(payload: unknown, sender?: Electron.WebContents): unknown {
  // 설정 창에서만 바꾼다(오버레이 창이나 외부 sender 조작 차단).
  if (sender && S.mainWin && !S.mainWin.isDestroyed() && sender !== S.mainWin.webContents) {
    return { ok: false, error: '설정 창에서만 클릭 모드를 변경할 수 있습니다.' };
  }
  const p = payload as { enabled?: unknown } | null;
  const enabled = p && typeof p.enabled === 'boolean' ? p.enabled : !S.clickMode;
  return setClickMode(enabled, '설정 창');
}

export function buildCaptureInputHandlers(): Record<string, (payload: unknown, sender?: Electron.WebContents) => Promise<unknown> | unknown> {
  return {
    'capture:start': handleCaptureStart,
    'capture:stop': stopCaptureHandler,
    'capture:source': handleCaptureSource,
    'recognition:catalog': readRecognitionCatalog,
    'recognition:layer': handleRecognitionLayer,
    'performance:rendered': handlePerformanceRendered,
    'markers:current': handleMarkersCurrent,
    'markers:input': handleMarkersInput,
    'hoyolab:detail': handleHoyolabDetail,
    'panel:input': handlePanelInput,
    'shortcuts:set': handleShortcutsSet,
    'input:set_click_mode': handleInputSetClickMode,
  };
}
