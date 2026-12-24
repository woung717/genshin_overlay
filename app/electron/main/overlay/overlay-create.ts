// 오버레이 BrowserWindow 생성과 활성화 보호 적용.
import { BrowserWindow } from 'electron';
import { overlayWindowOptions, protectOverlayActivation } from '../../capture/overlay-window';
import path from 'node:path';
import { log } from '../../data/db';
import { logFailure } from '../../support/errorhandler';
import { asRendererUrl } from '../runtime/app-windows';
import { captureOverlayEnabled } from './overlay-settings';
import { broadcastInputState, updateInput } from './overlay-input';
import { handleOverlayIpcMessage } from './overlay-input-targets';
import { S } from '../../main-state';

function logOverlayLoadFailure(error: unknown): void {
  logFailure(S.db, 'error', 'overlay', 'renderer loadURL 실패', error);
}

function logOverlayPreloadError(_event: Electron.Event, _file: string, error: unknown): void {
  logFailure(S.db, 'error', 'overlay', 'preload 실패', error);
}

function logOverlayProcessGone(_event: Electron.Event, details: Electron.RenderProcessGoneDetails): void {
  log(S.db, 'error', 'overlay', `render process gone: ${JSON.stringify(details)}`);
}

function logOverlayDidFailLoad(_event: Electron.Event, code: number, desc: string, url: string): void {
  log(S.db, 'error', 'overlay', `renderer load failed code=${code} desc=${desc} url=${url}`);
}

export function createOverlay(): void {
  S.overlay = new BrowserWindow(overlayWindowOptions(S.gameContent,path.join(S.APP_ROOT,'dist','main','preload.js')));
  // Windows는 Electron의 focusable:false(WS_EX_NOACTIVATE)가 활성화 방지를 담당한다.
  // 헬퍼는 스타일 재강조가 전부이므로 실패해도 입력을 차단하지 않고 경고만 남긴다(fail-open).
  // macOS는 네이티브 활성화 방지가 필수라 기존대로 fail-closed다.
  S.overlayActivationProtection = process.platform === 'win32' ? {ok:true} : {ok:false};
  applyOverlayProtection(0);
  S.overlay.setAlwaysOnTop(true, 'screen-saver');
  // Windows excludes the overlay from supported desktop-capture paths. macOS
  // captures the selected CGWindow itself, never the composited screen.
  // 디버그 설정이 켜져 있으면 마커 위치 확인을 위해 캡처에 포함한다.
  S.overlay.setContentProtection(!captureOverlayEnabled());
  if (captureOverlayEnabled()) log(S.db, 'warn', 'overlay', '디버그: 오버레이 캡처 허용이 켜져 있습니다.');
  // forward:true — 클릭은 게임으로 통과시키면서 마우스 이동만 렌더러에 전달해
  // 마커 호버 말풍선이 조합키 없이도 동작하게 한다(macOS/Windows 지원).
  S.overlay.setIgnoreMouseEvents(true, { forward: true });
  if (process.platform === 'darwin') {
    S.overlay.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    S.overlay.setHiddenInMissionControl(true);
  }
  S.overlay.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  S.overlay.webContents.on('will-navigate', (e) => e.preventDefault());
  S.overlay.webContents.on('preload-error', logOverlayPreloadError);
  S.overlay.webContents.on('ipc-message', (_e, channel, ...args) => handleOverlayIpcMessage(channel, args));
  S.overlay.webContents.on('render-process-gone', logOverlayProcessGone);
  S.overlay.webContents.on('did-fail-load', logOverlayDidFailLoad);
  // 렌더러 리로드 시 press 카운터가 새 세션으로 초기화되므로 이전 세션의 press 판정 기록을 정리한다.
  S.overlay.webContents.on('did-finish-load', () => {
    S.gestureTracker.resetPressHistory();
    S.directPressConsumed.clear();
  });
  void S.overlay.loadURL(new URL(`${asRendererUrl()}?window=overlay`).href).catch(logOverlayLoadFailure);
  S.overlay.hide();
}

/** 지정한 회차의 보호 적용을 지연 재시도로 예약한다. */
function scheduleOverlayProtectionRetry(attempt: number): void {
  setTimeout(() => { if (!S.shuttingDown) applyOverlayProtection(attempt + 1); }, 1000 * (attempt + 1));
}

const MAX_OVERLAY_PROTECTION_ATTEMPTS = 3;

function handleOverlayProtectionSuccess(attempt: number): void {
  S.overlayActivationProtection = {ok: true};
  log(S.db, 'info', 'input', `오버레이 활성화 보호 적용${attempt > 0 ? ` (재시도 ${attempt} 성공)` : ''}`);
  updateInput();
  broadcastInputState(true);
}

function handleOverlayProtectionFailure(attempt: number, result: { error?: string }): void {
  if (process.platform === 'win32' && attempt + 1 < MAX_OVERLAY_PROTECTION_ATTEMPTS) {
    log(S.db, 'warn', 'input', `오버레이 활성화 보호 실패(${attempt + 1}/${MAX_OVERLAY_PROTECTION_ATTEMPTS}): ${result.error} — 재시도`);
    scheduleOverlayProtectionRetry(attempt);
    return;
  }
  if (process.platform === 'win32') {
    S.overlayActivationProtection = {ok: true, error: result.error};
    log(S.db, 'warn', 'input', `오버레이 활성화 보호를 적용하지 못했지만 입력은 계속 동작합니다: ${result.error}`);
  } else {
    S.overlayActivationProtection = { ok: false, ...(result.error === undefined ? {} : { error: result.error }) };
    log(S.db, 'error', 'input', result.error ?? 'overlay activation protection failed');
  }
  updateInput();
  broadcastInputState(true);
}

/**
 * Windows 오버레이 활성화 방지 헬퍼를 비동기로 적용한다(최대 3회 재시도).
 * - SetWindowLongPtr은 대상 창 메시지 루프가 살아 있어야 끝나므로 메인 스레드를 막지 않는다.
 * - Windows에서 최종 실패 시에도 입력은 계속 허용하고 경고만 표시한다(fail-open).
 */
export function applyOverlayProtection(attempt: number): void {
  if (!S.overlay || S.overlay.isDestroyed()) return;
  void protectOverlayActivation(S.overlay, path.join(S.APP_ROOT, 'native')).then(result => {
    if (S.shuttingDown || !S.overlay || S.overlay.isDestroyed()) return;
    if (result.ok) {
      handleOverlayProtectionSuccess(attempt);
      return;
    }
    handleOverlayProtectionFailure(attempt, result);
  });
}

