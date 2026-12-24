// IPC 핸들러: 게임 창 선택/미리보기/오버레이 테스트 채널.
import { isRecord } from '../../data/number-guards';
import { screen } from 'electron';
import { log } from '../../data/db';
import { hideOverlay, raiseOverlay, showOverlay } from '../overlay/overlay-visibility';
import { publishCaptureDiagnostics } from '../overlay/capture-diagnostics';
import { captureSnapshot } from '../overlay/capture-diagnostics';
import { onEngineMessage } from '../runtime/engine/engine-messages';
import { clearLocation } from '../runtime/calibration/location-apply';
import { resetMinimapState } from '../minimap/minimap-state-reset';
import { syncHoyolabMapVisibility } from '../hoyolab/window/hoyolab-map-tracking';
import { S } from '../../main-state';

const WINDOW_SELECT_TIMEOUT_MS = 10000;

function parseWindowSelection(payload: unknown): { pid: number; title: string; window_id?: string } | null {
  if (!isRecord(payload)) return null;
  if (typeof payload.pid !== 'number' || !Number.isSafeInteger(payload.pid) || payload.pid <= 0) return null;
  if (typeof payload.title !== 'string') return null;
  if (payload.window_id !== undefined && typeof payload.window_id !== 'string') return null;
  return { pid: payload.pid, title: payload.title, ...(payload.window_id !== undefined ? { window_id: payload.window_id } : {}) };
}

function finishOverlayTest(): void {
  S.overlayTestUntil = 0;
  if (S.mapOpen && S.gameWindowReady) showOverlay();
  else hideOverlay();
  publishCaptureDiagnostics();
}

function notifySyntheticWindowSelected(): void {
  onEngineMessage({ v: 2, type: 'engine.status', seq: 0, state: 'primary_ok', detail: '합성 창 선택됨', fps: 0 });
}

function isValidWindowSelection(p: { pid: number; title: string; window_id?: string }): boolean {
  if (!Number.isSafeInteger(p?.pid) || p.pid <= 0 || typeof p.title !== 'string') return false;
  const windows = S.gameWindowsService.list();
  return windows.some((w) => w.pid === p.pid && (p.window_id === undefined || w.window_id === p.window_id));
}

function findSelectedGameWindowTarget(): { content_rect?: { x: number; y: number; width: number; height: number } | null; coordinate_space?: string } | undefined {
  const selected = S.selectedWindow;
  if (!selected) return undefined;
  return S.gameWindowsService.list().find((w) => w.pid === selected.pid && w.window_id === selected.window_id);
}

function thumbnailFailureRows(rows: Array<{ window_id: string; pid: number; reason: string | null; detail?: string }>): Array<{ window_id: string; pid: number; reason: string; detail: string }> {
  const failures: Array<{ window_id: string; pid: number; reason: string; detail: string }> = [];
  for (const row of rows) {
    if (!row.reason || !row.detail) continue;
    failures.push({ window_id: row.window_id, pid: row.pid, reason: row.reason, detail: row.detail });
  }
  return failures;
}

function handleWindowSelectTimeout(): void {
  if (S.selectionState !== 'pending') return;
  S.selectionState = 'failed';
  S.engineDetail = '창 선택 응답이 10초 안에 도착하지 않았습니다. 엔진 상태를 확인해야 합니다.';
  publishCaptureDiagnostics();
}

function startWindowSelectTimeout(): void {
  if (S.selectionTimer) clearTimeout(S.selectionTimer);
  S.selectionTimer = setTimeout(handleWindowSelectTimeout, WINDOW_SELECT_TIMEOUT_MS);
}

function selectGameWindow(p: { pid: number; title: string; window_id?: string }): { ok: true; capture: ReturnType<typeof captureSnapshot> } {
  S.selectedPid = p.pid;
  S.selectedWindow = { pid: p.pid, title: p.title, window_id: p.window_id };
  S.engineState = 'idle'; S.engineDetail = '창 선택 확인 중';
  S.selectionState = 'pending';
  S.startRequested = false;
  S.gameWindowMinimized = false;
  syncHoyolabMapVisibility();
  S.captureTelemetry.window = null;
  S.captureTelemetry.lastFrameAt = 0;
  S.captureTelemetry.frames = 0; S.captureTelemetry.width = 0; S.captureTelemetry.height = 0;
  startWindowSelectTimeout();
  S.windowTitleHint = p.title;
  S.persist.setSetting('game.window', { pid: p.pid, title: p.title });
  S.currentSource = 'window';
  S.gameWindowReady = false;
  S.gameWindowVisible = false;
  S.gameWindowActive = false;
  hideOverlay();
  clearLocation('게임 창 변경');
  resetMinimapState();
  S.engineHandleRef?.client.selectWindow(p.pid, p.title, p.window_id);
  if (S.feedbackSelftest) setImmediate(notifySyntheticWindowSelected);
  publishCaptureDiagnostics();
  return { ok: true, capture: captureSnapshot() };
}

function handleGameWindowSelect(payload: unknown): unknown {
  if (!S.feedbackSelftest && S.fixtureGuard.denyCapture('game:window_select')) return { error: 'fixture 모드에서 게임 창 선택 금지' };
  const p = parseWindowSelection(payload);
  if (!p || !isValidWindowSelection(p)) return { ok: false, error: '게임 창 목록을 새로 고친 뒤 다시 선택해야 합니다.' };
  if (S.feedbackSelftest && p.window_id !== 'diagnostic-fixture') return { ok: false, error: '합성 창만 선택할 수 있습니다.' };
  return selectGameWindow(p);
}

function handleGameWindowList(): unknown {
  if (S.fixtureMode) return [];
  S.engineHandleRef?.client.listWindows();
  return S.gameWindowsService.list();
}

function handleGamePreviewEnabled(value: unknown, sender?: Electron.WebContents): boolean {
  if (!S.mainWin || S.mainWin.isDestroyed() || sender !== S.mainWin.webContents) return false;
  S.previewsEnabled = value === true;
  if (!S.previewsEnabled) S.windowThumbnails.clear();
  return true;
}

async function handleGameThumbnails(_payload: unknown, sender?: Electron.WebContents): Promise<unknown> {
  if (!S.mainWin || S.mainWin.isDestroyed() || sender !== S.mainWin.webContents || !S.mainWin.isVisible() || S.mainWin.isMinimized()) return [];
  const rows = S.startRequested && S.gameWindowReady ? S.windowThumbnails.peek(S.gameWindowsService.list()) : await S.windowThumbnails.get(S.gameWindowsService.list());
  const failures = thumbnailFailureRows(rows);
  const signature = JSON.stringify(failures);
  if (failures.length && signature !== S.lastThumbnailError) log(S.db, 'warn', 'thumbnail', '미리보기 실패', failures.slice(0, 5));
  S.lastThumbnailError = signature;
  return rows;
}

function overlayTestRect(): { x: number; y: number; width: number; height: number } | null {
  const target = findSelectedGameWindowTarget();
  const rect = target?.content_rect;
  if (!rect) {
    return S.fixtureMode ? null : screen.getPrimaryDisplay().workArea;
  }
  if (target?.coordinate_space === 'physical' && process.platform === 'win32') {
    return screen.screenToDipRect(null, rect);
  }
  return rect;
}

function handleOverlayTest(): unknown {
  const testOverlay = S.overlay;
  if (!testOverlay || testOverlay.isDestroyed()) return { ok: false, error: '오버레이 창 준비 중입니다.' };
  S.overlayTestUntil = Date.now() + S.OVERLAY_TEST_MS;
  if (S.overlayTestTimer) clearTimeout(S.overlayTestTimer);
  S.gestureTracker.invalidate('표시 테스트'); S.receiving = false;
  const rect = overlayTestRect();
  if (rect) testOverlay.setBounds(rect);
  raiseOverlay();
  testOverlay.setIgnoreMouseEvents(true, { forward: true });
  testOverlay.showInactive();
  publishCaptureDiagnostics();
  S.overlayTestTimer = setTimeout(finishOverlayTest, S.OVERLAY_TEST_MS);
  return { ok: true, capture: captureSnapshot() };
}

export function buildWindowOverlayHandlers(): Record<string, (payload: unknown, sender?: Electron.WebContents) => Promise<unknown> | unknown> {
  return {
    'game:window_select': handleGameWindowSelect,
    'game:window_list': handleGameWindowList,
    'capture:status': captureSnapshot,
    'game:preview_enabled': handleGamePreviewEnabled,
    'game:thumbnails': handleGameThumbnails,
    'overlay:test': handleOverlayTest,
  };
}
