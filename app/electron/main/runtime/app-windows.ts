// 설정/제어 창 생성과 표시.
import { app, BrowserWindow } from 'electron';
import path from 'node:path';
import { broadcastMinimapState } from '../minimap/minimap-state-payload';
import { minimapDataActive } from '../minimap/minimap-runtime-state';
import { hideOverlay, showOverlay } from '../overlay/overlay-visibility';
import { log } from '../../data/db';
import { logFailure } from '../../support/errorhandler';
import { appIconPath, applyDockIcon } from './app-icon';
import { S } from '../../main-state';

function restoreMainWindowAfterFocus(): void {
  if (!S.mainWin || S.mainWin.isDestroyed()) return;
  S.mainWin.setAlwaysOnTop(false);
  S.mainWin.setVisibleOnAllWorkspaces(false);
}

export function showControlWindow(): void {
  if (!S.mainWin || S.mainWin.isDestroyed()) {
    createMainWindow();
    return;
  }
  if (S.mainWin.isMinimized()) S.mainWin.restore();
  if (process.platform === 'darwin') {
    // 다른 Space/전체 화면 게임 위에서도 메뉴 막대 클릭 한 번에 앞으로 오도록
    // 잠시 모든 Space에 표시하고 최상위로 올린 뒤 원래 상태로 되돌린다.
    S.mainWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    S.mainWin.setAlwaysOnTop(true, 'floating');
  }
  S.mainWin.show();
  S.mainWin.moveTop();
  S.mainWin.focus();
  // macOS 메뉴 막대 앱(dock 숨김)은 app.focus가 있어야 다른 앱/전체 화면 위로 올라온다.
  if (!S.fixtureMode && process.platform === 'darwin') app.focus({ steal: true });
  if (process.platform === 'darwin') applyDockIcon();
  if (process.platform === 'darwin') setTimeout(restoreMainWindowAfterFocus, 600);
}

function pollPreviewWindows(): void {
  if (S.fixtureMode || !S.previewsEnabled) return;
  if (!S.mainWin || S.mainWin.isDestroyed() || !S.mainWin.isVisible() || S.mainWin.isMinimized()) return;
  S.engineHandleRef?.client.listWindows();
}

function refreshMinimapOverlay(): void {
  broadcastMinimapState();
  if (minimapDataActive()) {
    showOverlay();
    return;
  }
  if (!(S.mapOpen && S.gameWindowReady)) hideOverlay();
}

function onMainWindowFocus(): void {
  refreshMinimapOverlay();
  setTimeout(refreshMinimapOverlay, 150);
}

function onMainWindowBlur(): void {
  refreshMinimapOverlay();
}

function onMainWindowClosed(): void {
  S.previewsEnabled = false;
  S.windowThumbnails.clear();
  S.mainWin = undefined;
  broadcastMinimapState();
  if (!S.mapOpen && !S.gameWindowReady) hideOverlay();
}

function onMainWindowHide(): void {
  S.windowThumbnails.clear(true);
}

function logControlLoadFailure(error: unknown): void {
  logFailure(S.db, 'error', 'window', 'control renderer load failed', error);
}

export function createMainWindow(): void {
  if (S.mainWin && !S.mainWin.isDestroyed()) { showControlWindow(); return; }
  S.mainWin = new BrowserWindow({
    width: 720, height: 680, show: false,
    title: 'Genshin Overlay',
    icon: appIconPath(),
    webPreferences: { nodeIntegration: false, contextIsolation: true, preload: path.join(S.APP_ROOT, 'dist', 'main', 'preload.js') },
  });
  S.mainWin.webContents.setWindowOpenHandler(denyWindowOpen);
  S.mainWin.webContents.on('did-fail-load', (_e, code, desc, url) => {
    log(S.db, 'error', 'window', `control renderer load failed code=${code} desc=${desc} url=${url}`);
  });
  void S.mainWin.loadURL(new URL(`${asRendererUrl()}?window=control`).href).catch(logControlLoadFailure);
  S.mainWin.show();
  S.mainWin.focus();
  if (!S.fixtureMode && process.platform === 'darwin') app.focus({ steal: true });
  if (!S.previewMonitor) S.previewMonitor = setInterval(pollPreviewWindows, 5000);
  // 설정 창이 앞으로 오면 게임 창이 inactive/not_visible로 바뀌어도 마지막
  // 미니맵 포즈를 유지한다. 설정 창을 닫으면 게임이 활성일 때만 오버레이를 남긴다.
  S.mainWin.on('focus', onMainWindowFocus);
  S.mainWin.on('blur', onMainWindowBlur);
  S.mainWin.on('closed', onMainWindowClosed);
  S.mainWin.on('hide', onMainWindowHide);
  S.mainWin.on('minimize', onMainWindowHide);
}

function denyWindowOpen(): Electron.WindowOpenHandlerResponse {
  return { action: 'deny' };
}

export function asRendererUrl(): string {
  return `file://${path.join(S.APP_ROOT, 'dist', 'renderer', 'index.html')}`;
}

