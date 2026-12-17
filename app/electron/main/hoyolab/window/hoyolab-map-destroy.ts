// HoYoLAB 지도 창 파괴/상태 초기화.
import { log } from '../../../data/db';
import { pushMarkers } from '../../minimap/minimap-roster-push';
import { clearHoyolabMapAccountState, resolveHoyolabManagerWaiters } from '../hoyolab-manager-state';
import { stopHoyolabMapTracking } from './hoyolab-map-tracking';
import { applyHoyolabCollapseVisuals, clearHoyolabMapSizePreview, saveHoyolabMapBounds } from './hoyolab-page-view';
import { broadcastHoyolabMapState } from './hoyolab-map-state';
import { resetHoyolabMapWindowSharedState } from './hoyolab-map-window-state';
import { disableHoyolabMapSetting } from './hoyolab-map-flags';
import { notifyEngineMinimapSelfCheck, stopHoyolabMapInteraction } from './hoyolab-map-tracking';
import { S } from '../../../main-state';

function persistHoyolabDisabledIfRequested(disableSetting: boolean): void {
  if (disableSetting) disableHoyolabMapSetting();
}

function destroyWindowSafely(): void {
  const win = S.hoyolabMapWin;
  if (win && !win.isDestroyed()) {
    try { win.destroy(); } catch { /* already gone */ }
  }
}

function resetHoyolabMapRuntimeAfterDestroy(): void {
  S.hoyolabMapDestroying = false;
  S.hoyolabManagerMode = false;
  S.hoyolabManagerReady = false;
  S.hoyolabManagerLoading = false;
  S.hoyolabManagerLastError = null;
  if (S.sync) S.sync.clearTransport();
  S.hoyolabFilterSyncState.resetSource('mapWindow');
  clearHoyolabMapAccountState();
  resolveHoyolabManagerWaiters(false);
  resetHoyolabMapWindowSharedState();
}

export function destroyHoyolabMapWindow(reason: string, disableSetting = false): void {
  const win = S.hoyolabMapWin;
  if (!win || win.isDestroyed()) {
    persistHoyolabDisabledIfRequested(disableSetting);
    return;
  }
  saveHoyolabMapBounds();
  S.hoyolabMapDestroying = true;
  S.hoyolabMapWin = undefined;
  S.hoyolabMapExplicitlyOpen = false;
  if (S.hoyolabMapPendingMarkedTimer) {
    clearTimeout(S.hoyolabMapPendingMarkedTimer);
    S.hoyolabMapPendingMarkedTimer = undefined;
  }
  S.hoyolabMapPendingMarked.clear();
  stopHoyolabMapTracking();
  stopHoyolabMapInteraction();
  notifyEngineMinimapSelfCheck(false);
  clearHoyolabMapSizePreview();
  S.hoyolabMapCollapsed = false;
  S.hoyolabMapExpandedBounds = null;
  applyHoyolabCollapseVisuals();
  destroyWindowSafely();
  persistHoyolabDisabledIfRequested(disableSetting);
  resetHoyolabMapRuntimeAfterDestroy();
  log(S.db, 'info', 'hoyolab-map', `HoYoLAB 지도 창 닫기 (${reason})`);
  broadcastHoyolabMapState(true);
  pushMarkers();
}

