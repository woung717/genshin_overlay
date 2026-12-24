// IPC 핸들러: 캡처/인식/입력/마커 상세 관련 채널.
import fs from 'node:fs';
import { log } from '../../data/db';
import { captureSnapshot, publishCaptureDiagnostics } from '../overlay/capture-diagnostics';
import { hideOverlay } from '../overlay/overlay-visibility';
import { resolveDataPath } from '../runtime/engine/engine-config';
import { routeMarkerInput } from '../markers/marker-input-routing';
import { routePanelInput } from '../panel/panel-input-routing';
import { startCapture, stopCapture } from '../overlay/capture-start';
import { broadcastMinimapState } from '../minimap/minimap-state-payload';
import { broadcast } from '../overlay/broadcast';
import { clearLocation } from '../runtime/calibration/location-apply';
import { clearMinimapAnchor } from '../minimap/minimap-anchor-state';
import { resetMinimapState } from '../minimap/minimap-state-reset';
import { syncHoyolabMapVisibility } from '../hoyolab/window/hoyolab-map-tracking';
import { applyShortcuts, setShortcutsCaptureMode } from '../runtime/shortcuts';
import { setClickMode } from '../runtime/tray/tray';
import { resolveMarkerDetail } from '../markers/marker-detail-resolve';
import { logIpcFailure } from '../../support/errorhandler';
import { isOptionalNullablePositiveInt, isRecord, positiveInt } from '../../data/number-guards';
import { S } from '../../main-state';


function broadcastCurrentMarkerShift(): void {
  if (S.minimapRoster) broadcast('markers:shift', S.minimapRosterShift);
}

function readRecognitionCatalog(): unknown {
  try {
    return {
      maps: [
        { id: 2, name: '티바트' },
        { id: 7, name: '연하궁' },
        { id: 9, name: '층암거연 지하' },
        { id: 34, name: '지난날의 바다' },
        { id: 36, name: '태고의 신성한 산' },
        { id: 37, name: '공간의 신전' },
        { id: 40, name: '서리달' },
      ],
      floors: JSON.parse(fs.readFileSync(resolveDataPath('data/floors.json'), 'utf8')),
    };
  } catch (error) {
    logIpcFailure(S.db, 'ipc', 'recognition:catalog', error);
    return { error: `인식 카탈로그를 읽지 못했습니다: ${String(error)}` };
  }
}

function stopCaptureHandler(): { ok: true; capture: ReturnType<typeof captureSnapshot> } {
  stopCapture('캡처 중지');
  return { ok: true, capture: captureSnapshot() };
}

function handleCaptureStart(): unknown {
  if (!S.fixtureMode && S.selectedPid === null) return { ok: false, error: '게임 창을 먼저 선택해야 합니다.' };
  if (!S.fixtureMode && S.selectionState !== 'confirmed') return { ok: false, error: '창 선택 확인이 완료된 뒤 다시 시도해야 합니다.' };
  S.startRequested = true;
  S.captureTelemetry.lastFrameAt = 0;
  startCapture(S.fixtureMode ? 'fixture' : S.currentSource);
  syncHoyolabMapVisibility();
  publishCaptureDiagnostics();
  return { ok: true, capture: captureSnapshot() };
}

function handleCaptureSource(payload: unknown): unknown {
  if (S.fixtureGuard.denyCapture('capture:source(window)')) return { error: 'fixture 모드에서 창 캡처 전환 금지' };
  if (!isRecord(payload)) return { error: '캡처 소스 오류' };
  const source = payload.source;
  if (source !== 'window' && source !== 'fixture') return { error: '캡처 소스 오류' };
  stopCapture('캡처 소스 변경', true);
  S.currentSource = source;
  S.engineHandleRef?.client.setSource(source, S.windowTitleHint);
  if (S.startRequested) S.engineHandleRef?.client.startCapture(source);
  return true;
}

function handleRecognitionLayer(payload: unknown): unknown {
  if (!isRecord(payload)) return { error: '층 모드 오류' };
  const mode = payload.mode;
  if (mode !== 'auto' && mode !== 'surface' && mode !== 'floor') return { error: '층 모드 오류' };
  if (!isOptionalNullablePositiveInt(payload.map_id) || !isOptionalNullablePositiveInt(payload.floor_id)) return { error: '층/지도 값 오류' };
  const nextMapId = (payload.map_id as number | null | undefined) ?? null;
  const nextFloor = mode === 'floor' ? ((payload.floor_id as number | null | undefined) ?? null) : null;
  if (mode === 'floor' && !nextFloor) return { error: '층을 선택해야 합니다' };
  S.manualMapId = nextMapId;
  S.manualFloor = nextFloor;
  clearLocation('인식 범위 변경');
  clearMinimapAnchor();
  broadcastMinimapState();
  S.engineHandleRef?.client.setLayer(mode, S.manualFloor, S.manualMapId);
  return true;
}

function handlePerformanceRendered(payload: unknown, sender?: Electron.WebContents): boolean {
  if (sender !== S.overlay?.webContents || !isRecord(payload)) return false;
  const capturedAt = payload.captured_at;
  const renderMs = payload.render_ms;
  const pixiRenderer = payload.pixi_renderer;
  if (typeof capturedAt === 'number' && Date.now() - capturedAt >= 0 && Date.now() - capturedAt < S.RECENT_PERF_WINDOW_MS) {
    S.trackingPerformance = { ...S.trackingPerformance, renderer_age_ms: Date.now() - capturedAt, render_ms: typeof renderMs === 'number' ? renderMs : undefined };
  }
  if (typeof pixiRenderer === 'string' && pixiRenderer && S.trackingPerformance.pixi_renderer !== pixiRenderer) {
    S.trackingPerformance = { ...S.trackingPerformance, pixi_renderer: pixiRenderer };
    log(S.db, 'info', 'gpu', `Pixi renderer: ${pixiRenderer}`);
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
  return routeMarkerInput(payload, sender ?? null);
}

function handleHoyolabDetail(payload: unknown, sender?: Electron.WebContents): unknown {
  // 말풍선은 오버레이 마커에서만 요청한다. 설정 창/외부 sender의 임의 조회를 막는다.
  if (!S.overlay || S.overlay.isDestroyed() || sender !== S.overlay.webContents) {
    return { ok: false, error: '오버레이에서만 마커 상세를 요청할 수 있습니다.' };
  }
  if (!isRecord(payload) || !positiveInt(payload.point_id)) {
    return { ok: false, error: '마커 ID 오류' };
  }
  return resolveMarkerDetail(payload.point_id);
}

function handlePanelInput(payload: unknown, sender?: Electron.WebContents): unknown {
  return routePanelInput(payload, sender ?? null);
}

function handleShortcutsSet(payload: unknown): unknown {
  if (!isRecord(payload)) return { error: '단축키 형식 오류' };
  for (const key of ['toggle', 'quit', 'clickChord']) {
    if (payload[key] !== undefined && typeof payload[key] !== 'string') return { error: '단축키 값 오류' };
  }
  const toggle = typeof payload.toggle === 'string' && payload.toggle.trim() ? payload.toggle.trim() : undefined;
  const quit = typeof payload.quit === 'string' && payload.quit.trim() ? payload.quit.trim() : undefined;
  const clickChord = typeof payload.clickChord === 'string' && payload.clickChord.trim() ? payload.clickChord.trim() : undefined;
  return applyShortcuts({ toggle, quit, clickChord });
}

function handleShortcutsCaptureMode(payload: unknown): unknown {
  if (!isRecord(payload) || typeof payload.active !== 'boolean') return { ok: false, error: '단축키 캡처 모드 값 오류' };
  setShortcutsCaptureMode(payload.active);
  return { ok: true };
}

function handleInputSetClickMode(payload: unknown, sender?: Electron.WebContents): unknown {
  // 설정 창에서만 바꾼다(오버레이 창이나 외부 sender 조작 차단).
  if (sender && S.mainWin && !S.mainWin.isDestroyed() && sender !== S.mainWin.webContents) {
    return { ok: false, error: '설정 창에서만 클릭 모드를 변경할 수 있습니다.' };
  }
  if (isRecord(payload) && 'enabled' in payload && typeof payload.enabled !== 'boolean') {
    return { ok: false, error: '클릭 모드 값 오류' };
  }
  const enabled = isRecord(payload) && typeof payload.enabled === 'boolean' ? payload.enabled : !S.clickMode;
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
    'shortcuts:capture_mode': handleShortcutsCaptureMode,
    'input:set_click_mode': handleInputSetClickMode,
  };
}
