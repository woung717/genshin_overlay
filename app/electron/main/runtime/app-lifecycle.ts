// 앱 종료 정리와 리소스 해제.
import { app, globalShortcut } from 'electron';
import { stopEngine } from '../../support/engine-launcher';
import { clearHoyolabInteractionTimer, stopHoyolabMapTracking } from '../hoyolab/window/hoyolab-map-tracking';
import { S } from '../../main-state';

export function exitApp(code: number): void { cleanup(); app.exit(code); }

function clearAppTimers(): void {
  if (S.inputTimer) clearInterval(S.inputTimer);
  if (S.selectionTimer) clearTimeout(S.selectionTimer);
  if (S.previewMonitor) clearInterval(S.previewMonitor);
  if (S.overlayTestTimer) clearTimeout(S.overlayTestTimer);
  for (const timer of Object.values(S.hoyolabFilterSyncRetryTimers)) {
    if (timer) clearTimeout(timer);
  }
  if (S.hoyolabMapBoundsTimer) clearTimeout(S.hoyolabMapBoundsTimer);
  clearHoyolabInteractionTimer();
  if (S.hoyolabMapPendingMarkedTimer) clearTimeout(S.hoyolabMapPendingMarkedTimer);
}

function rejectManagerWaiters(): void {
  for (const waiter of S.hoyolabManagerReadyWaiters) {
    if (waiter.timer) clearTimeout(waiter.timer);
    waiter.resolve(false);
  }
  S.hoyolabManagerReadyWaiters.clear();
}

function destroyHoyolabResources(): void {
  if (S.hoyolabMapWin && !S.hoyolabMapWin.isDestroyed()) { try { S.hoyolabMapWin.destroy(); } catch { /* already gone */ } }
  if (S.hoyolabManagerShell && !S.hoyolabManagerShell.isDestroyed()) { try { S.hoyolabManagerShell.destroy(); } catch { /* already gone */ } }
  if (S.hoyolabView && !S.hoyolabView.webContents.isDestroyed()) { try { S.hoyolabView.webContents.close(); } catch { /* already gone */ } }
}

export function cleanup(): void {
  if (S.shuttingDown) return;
  S.shuttingDown = true;
  clearAppTimers();
  stopHoyolabMapTracking();
  S.hoyolabMapPendingMarked.clear();
  rejectManagerWaiters();
  destroyHoyolabResources();
  try { S.stopModifiers(); } catch { /* already stopped */ }
  globalShortcut.unregisterAll();
  if (S.engineHandleRef) stopEngine(S.engineHandleRef);
}

