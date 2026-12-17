// HoYoLAB 지도/관리 창 생성, 표시 설정, 불투명도.
import { app, BaseWindow, screen } from 'electron';
import { defaultHoyolabMapBounds, HOYOLAB_MAP_BOUNDS_SETTING, sanitizeHoyolabMapBounds, shrinkLegacyHoyolabMapBounds, HOYOLAB_MAP_SETTING, shouldShowHoyolabMapWindow, type WindowBounds } from '../../../hoyolab/hoyolab-map';
import { log } from '../../../data/db';
import { setWindowActivationProtection } from '../../../capture/overlay-window';
import path from 'node:path';
import { applyHoyolabCollapseVisuals, attachHoyolabViewToShell, clearHoyolabMapSizePreview, createHoyolabPageView, ensureHoyolabManagerShell, exitHoyolabManagerMode, saveHoyolabMapBounds, scheduleHoyolabMapBoundsSave } from './hoyolab-page-view';
import { resetHoyolabMapWindowSharedState } from './hoyolab-map-window-state';
import { applyHoyolabMapFollow, clearHoyolabMapInteraction, clearHoyolabMapInteractionAndArea, notifyEngineMinimapSelfCheck, startHoyolabMapTracking, stopHoyolabMapInteraction, syncHoyolabMapVisibility, syncHoyolabViewBounds, stopHoyolabMapTracking } from './hoyolab-map-tracking';
import { hoyolabWebContents, sendHoyolabCollapseState } from '../hoyolab-page-bridge';
import { broadcastHoyolabMapState, hoyolabManagerVisible, hoyolabMapOpacity } from './hoyolab-map-state';
import { resetHoyolabMapAreas } from '../hoyolab-manager-state';
import { pushMarkers } from '../../minimap/minimap-roster-push';
import { applyOverlayContentProtection, captureOverlayEnabled } from '../../overlay/overlay-settings';
import { requestTrayMenuRefresh } from '../../runtime/tray/tray-refresh';
import { disableHoyolabMapSetting, hoyolabMapEnabled, hoyolabMapVisible } from './hoyolab-map-flags';
import { S } from '../../../main-state';

function clearMapInteractionBeforeManagerOpen(): void {
  clearHoyolabMapInteractionAndArea();
}

function focusManagerShell(shell: BaseWindow): void {
  try {
    if (shell.isMinimized()) shell.restore();
    if (!shell.isVisible()) shell.show();
    shell.focus();
    hoyolabWebContents()?.focus();
    if (process.platform === 'darwin') app.focus({ steal: true });
  } catch { /* window may be closing */ }
}

export function openHoyolabManagerWindow(focus = true): { ok: boolean; open?: boolean; visible?: boolean; ready?: boolean; error?: string } {
  if (S.fixtureMode) return { ok: false, error: 'fixture 모드에서는 HoYoLAB 관리 창을 열지 않습니다.' };
  // 같은 HoYoLAB 페이지(view)를 관리용 일반 창 셸에 옮겨 붙인다.
  if (!S.hoyolabView || S.hoyolabView.webContents.isDestroyed()) {
    if (!createHoyolabMapWindow()) return { ok: false, error: 'HoYoLAB 지도 페이지를 만들지 못했습니다.' };
  }
  const shell = ensureHoyolabManagerShell();
  if (!shell) return { ok: false, error: 'HoYoLAB 관리 창을 만들지 못했습니다.' };
  S.hoyolabManagerMode = true;
  clearMapInteractionBeforeManagerOpen();
  if (S.hoyolabMapWin && !S.hoyolabMapWin.isDestroyed() && S.hoyolabMapWin.isVisible()) S.hoyolabMapWin.hide();
  attachHoyolabViewToShell(shell);
  sendHoyolabCollapseState();
  syncHoyolabMapVisibility();
  if (focus) focusManagerShell(shell);
  broadcastHoyolabMapState(true);
  return { ok: true, open: true, visible: hoyolabManagerVisible(), ready: S.hoyolabManagerReady };
}

function resolveHoyolabMapBounds(): WindowBounds {
  const primary = screen.getPrimaryDisplay().workArea;
  const workAreas = screen.getAllDisplays().map((d) => d.workArea);
  const fallback = defaultHoyolabMapBounds(primary);
  let saved: unknown = null;
  try { saved = S.persist.getSetting(HOYOLAB_MAP_BOUNDS_SETTING, null); } catch (error) { log(S.db, 'warn', 'hoyolab-map', `지도 창 경계 읽기 실패: ${String(error)}`); }
  let bounds = sanitizeHoyolabMapBounds(saved, workAreas, fallback);
  const reduced = shrinkLegacyHoyolabMapBounds(bounds);
  if (reduced.width !== bounds.width || reduced.height !== bounds.height) {
    bounds = reduced;
    try { S.persist.setSetting(HOYOLAB_MAP_BOUNDS_SETTING, bounds); } catch (error) { log(S.db, 'warn', 'hoyolab-map', `지도 창 경계 저장 실패: ${String(error)}`); }
  }
  return bounds;
}

function createHoyolabMapShell(bounds: WindowBounds): BaseWindow {
  return new BaseWindow({
    ...bounds,
    minWidth: 320,
    minHeight: 240,
    show: false,
    frame: false,
    // 접힌 동안 셸을 완전히 투명하게 만들어 맨 위 접기/펼치기 버튼만 남긴다.
    transparent: true,
    hasShadow: false,
    title: 'HoYoLAB 지도',
    backgroundColor: S.HOYOLAB_VIEW_BACKGROUND,
    autoHideMenuBar: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: false,
    movable: false,
    resizable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    ...(process.platform === 'darwin' ? { type: 'panel' as const, acceptFirstMouse: true, enableLargerThanScreen: true } : {}),
  });
}

function resetHoyolabMapWindowState(): void {
  S.hoyolabMapDestroying = false;
  resetHoyolabMapWindowSharedState();
  clearHoyolabMapInteraction();
  S.hoyolabMapCollapsed = false;
  S.hoyolabMapExpandedBounds = null;
}

function applyHoyolabMapShellPlatformSetup(win: BaseWindow): void {
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setContentProtection(!captureOverlayEnabled());
  applyHoyolabMapOpacity(win);
  if (process.platform === 'darwin') {
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.setHiddenInMissionControl(true);
  }
}

function handleHoyolabMapCloseRequest(event: Electron.Event): void {
  if (S.shuttingDown || S.hoyolabMapDestroying) return;
  // 창 닫기도 페이지를 파괴하지 않고 숨김으로 처리해 로그인 세션을 유지한다.
  event.preventDefault();
  if (S.hoyolabManagerMode) {
    exitHoyolabManagerMode(true);
    return;
  }
  saveHoyolabMapBounds();
  S.hoyolabMapExplicitlyOpen = false;
  disableHoyolabMapSetting();
  syncHoyolabMapVisibility();
  broadcastHoyolabMapState(true);
  requestTrayMenuRefresh();
  log(S.db, 'info', 'hoyolab-map', 'HoYoLAB 지도 창 숨김 (창 닫기)');
}

function handleHoyolabMapWindowClosed(win: BaseWindow): void {
  const wasCurrent = S.hoyolabMapWin === win;
  if (wasCurrent) S.hoyolabMapWin = undefined;
  if (S.hoyolabViewShell === win) {
    if (S.hoyolabView && !S.hoyolabView.webContents.isDestroyed()) {
      try { win.contentView.removeChildView(S.hoyolabView); } catch { /* ignore */ }
    }
    S.hoyolabViewShell = undefined;
  }
  stopHoyolabMapTracking();
  stopHoyolabMapInteraction();
  notifyEngineMinimapSelfCheck(false);
  clearHoyolabMapSizePreview();
  S.hoyolabMapCollapsed = false;
  S.hoyolabMapExpandedBounds = null;
  applyHoyolabCollapseVisuals();
  S.hoyolabMapBridgeReady = false;
  S.hoyolabMapPageReady = false;
  S.hoyolabMapMarkerHidden = false;
  S.hoyolabMapLastSent = null;
  S.hoyolabMapLastTargetAt = 0;
  S.hoyolabMapLastCenterAt = 0;
  S.hoyolabMapLastMapId = null;
  S.hoyolabMapLastFloor = null;
  resetHoyolabMapAreas();
  if (wasCurrent && !S.hoyolabView && !S.shuttingDown) {
    broadcastHoyolabMapState(true);
    pushMarkers();
    requestTrayMenuRefresh();
  }
}

function onHoyolabMapMove(this: BaseWindow): void {
  if (S.hoyolabMapCollapsed) return;
  scheduleHoyolabMapBoundsSave();
}

function onHoyolabMapResize(this: BaseWindow): void {
  if (S.hoyolabViewShell === this) syncHoyolabViewBounds();
  if (S.hoyolabMapCollapsed) return;
  scheduleHoyolabMapBoundsSave();
}

function onHoyolabMapShow(this: BaseWindow): void {
  applyHoyolabMapOpacity(this);
  applyHoyolabCollapseVisuals();
  if (S.hoyolabViewShell === this) syncHoyolabViewBounds();
  sendHoyolabCollapseState();
  broadcastHoyolabMapState(true);
  pushMarkers();
}

function onHoyolabMapHide(): void {
  broadcastHoyolabMapState(true);
  pushMarkers();
}

function onHoyolabMapClose(this: BaseWindow, event: Electron.Event): void {
  handleHoyolabMapCloseRequest(event);
}

function onHoyolabMapClosed(this: BaseWindow): void {
  handleHoyolabMapWindowClosed(this);
}

function bindHoyolabMapWindowEvents(win: BaseWindow): void {
  win.on('move', onHoyolabMapMove);
  win.on('resize', onHoyolabMapResize);
  win.on('show', onHoyolabMapShow);
  win.on('hide', onHoyolabMapHide);
  win.on('close', onHoyolabMapClose);
  win.on('closed', onHoyolabMapClosed);
}

function protectHoyolabMapWindow(win: BaseWindow): void {
  void setWindowActivationProtection(win, path.join(S.APP_ROOT, 'native'), true).then((result) => {
    if (!result.ok) log(S.db, 'warn', 'hoyolab-map', `지도 창 활성화 보호 실패(클릭 시 앱이 활성화될 수 있음): ${result.error ?? ''}`);
  });
}

function maybeShowHoyolabMapOnCreate(win: BaseWindow): void {
  if (!shouldShowHoyolabMapWindow({
    enabled: hoyolabMapEnabled(),
    captureStarted: S.startRequested,
    explicitOpen: S.hoyolabMapExplicitlyOpen,
    mapOpen: S.mapOpen,
    preview: false,
    gameMinimized: S.gameWindowMinimized,
  })) return;
  win.showInactive();
}

export function createHoyolabMapWindow(): BaseWindow | null {
  if (S.fixtureMode) return null;
  if (S.hoyolabMapWin && !S.hoyolabMapWin.isDestroyed()) {
    if (!S.hoyolabView || S.hoyolabView.webContents.isDestroyed()) createHoyolabPageView();
    if (S.hoyolabView && !S.hoyolabManagerMode && S.hoyolabViewShell !== S.hoyolabMapWin) attachHoyolabViewToShell(S.hoyolabMapWin);
    return S.hoyolabMapWin;
  }
  const bounds = resolveHoyolabMapBounds();
  const win = createHoyolabMapShell(bounds);
  S.hoyolabMapWin = win;
  resetHoyolabMapWindowState();
  applyHoyolabMapShellPlatformSetup(win);
  bindHoyolabMapWindowEvents(win);
  const view = createHoyolabPageView();
  if (view) attachHoyolabViewToShell(win);
  applyHoyolabCollapseVisuals();
  applyOverlayContentProtection();
  protectHoyolabMapWindow(win);
  maybeShowHoyolabMapOnCreate(win);
  applyHoyolabMapFollow(true);
  log(S.db, 'info', 'hoyolab-map', `HoYoLAB 지도 창 열기 bounds=${bounds.x},${bounds.y},${bounds.width}x${bounds.height} opacity=${Math.round(hoyolabMapOpacity() * 100)}% frame=none (overlay shell + shared page)`);
  if (S.startRequested && !S.mapOpen) startHoyolabMapTracking();
  notifyEngineMinimapSelfCheck(S.startRequested && !S.mapOpen);
  broadcastHoyolabMapState(true);
  return win;
}

function failHoyolabMapEnable(error: string): { ok: boolean; enabled: boolean; error: string } {
  S.hoyolabMapExplicitlyOpen = false;
  disableHoyolabMapSetting();
  broadcastHoyolabMapState(true);
  return S.enableFailure(error);
}

function openHoyolabMapEnabled(): { ok: boolean; enabled: boolean; error?: string } {
  if (S.fixtureMode) return failHoyolabMapEnable('fixture 모드에서는 HoYoLAB 지도 창을 열지 않습니다.');
  let win: BaseWindow | null = null;
  try {
    win = createHoyolabMapWindow();
  } catch (error) {
    log(S.db, 'warn', 'hoyolab-map', `지도 창 생성 실패: ${String(error)}`);
    return failHoyolabMapEnable(`HoYoLAB 지도 창을 만들지 못했습니다: ${String(error)}`);
  }
  if (!win) return failHoyolabMapEnable('HoYoLAB 지도 창을 만들지 못했습니다.');
  syncHoyolabMapVisibility();
  return { ok: true, enabled: true };
}

function closeHoyolabMapEnabled(): { ok: boolean; enabled: boolean } {
  // 페이지를 파괴하지 않고 숨겨서 같은 HoYoLAB 세션/로그인 상태를 계속 쓴다.
  clearHoyolabMapSizePreview();
  saveHoyolabMapBounds();
  exitHoyolabManagerMode();
  syncHoyolabMapVisibility();
  return { ok: true, enabled: false };
}

export function setHoyolabMapEnabled(enabled: boolean, source: string): { ok: boolean; enabled: boolean; error?: string } {
  const next = enabled === true;
  try { S.persist.setSetting(HOYOLAB_MAP_SETTING, next); } catch (error) { return { ok: false, enabled: hoyolabMapEnabled(), error: String(error) }; }
  if (S.hoyolabManagerMode) exitHoyolabManagerMode();
  S.hoyolabMapExplicitlyOpen = next;
  const result = next ? openHoyolabMapEnabled() : closeHoyolabMapEnabled();
  if (!result.ok) return result;
  log(S.db, 'info', 'hoyolab-map', `HoYoLAB 지도 창 ${next ? '켜짐' : '숨김'} (${source})`);
  pushMarkers();
  broadcastHoyolabMapState(true);
  requestTrayMenuRefresh();
  return { ok: true, enabled: next };
}


export function applyHoyolabMapOpacity(win: BaseWindow, opacity = hoyolabMapOpacity()): void {
  try { win.setOpacity(opacity); } catch (error) {
    log(S.db, 'warn', 'hoyolab-map', `지도 창 불투명도 적용 실패: ${String(error)}`);
  }
}
