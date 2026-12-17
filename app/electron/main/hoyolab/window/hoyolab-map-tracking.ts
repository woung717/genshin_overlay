// HoYoLAB 지도 창 추적/표시/위치 동기화.
import { shouldShowHoyolabMapWindow, HOYOLAB_MAP_TICK_MS, WindowBounds, HOYOLAB_MAP_COLLAPSED_HEIGHT, placeHoyolabMapWindow, HOYOLAB_MAP_COLLAPSED_WIDTH, collapsedShellBounds, collapsedShellOffset } from '../../../hoyolab/hoyolab-map';
import { log } from '../../../data/db';
import { setWindowActivationProtection } from '../../../capture/overlay-window';
import path from 'node:path';
import { screen } from 'electron';
import { clearMinimapRoster } from '../../minimap/minimap-roster-push';
import { notifyEngineMinimapAnchor } from '../../minimap/engine-anchor-sync';
import { broadcast } from '../../overlay/broadcast';
import { activeMarkerPose } from '../../minimap/minimap-pose-projection';
import { broadcastMinimapState, logMinimapDiagnostic } from '../../minimap/minimap-state-payload';
import { hoyolabMapEnabled, hoyolabMapVisible } from './hoyolab-map-flags';
import { centerHoyolabMap, hoyolabWindowInteractive } from './hoyolab-map-open';
import { broadcastHoyolabMapState, hoyolabMapFollowGame } from './hoyolab-map-state';
import { ensureHoyolabPageBridge, hoyolabWebContents } from '../hoyolab-page-bridge';
import { S } from '../../../main-state';

function hoyolabVisibilityDecision(): { normalVisible: boolean; shouldShow: boolean; trackingAllowed: boolean } {
  const preview = hoyolabMapSizePreviewActive();
  const normalVisible = shouldShowHoyolabMapWindow({
    enabled: hoyolabMapEnabled(),
    captureStarted: S.startRequested,
    explicitOpen: S.hoyolabMapExplicitlyOpen,
    mapOpen: S.mapOpen,
    preview: false,
    gameMinimized: S.gameWindowMinimized,
  });
  const overlayShouldShow = shouldShowHoyolabMapWindow({
    enabled: hoyolabMapEnabled(),
    captureStarted: S.startRequested,
    explicitOpen: S.hoyolabMapExplicitlyOpen,
    mapOpen: S.mapOpen,
    preview,
    gameMinimized: S.gameWindowMinimized,
  });
  // 같은 페이지를 관리용 일반 창에 붙인 동안에는 오버레이 셸을 숨긴다.
  return {
    normalVisible,
    shouldShow: !S.hoyolabManagerMode && overlayShouldShow,
    trackingAllowed: normalVisible && !S.hoyolabManagerMode,
  };
}

function stopHoyolabTrackingWhenDisallowed(): void {
  if (S.hoyolabMapInteraction && !S.hoyolabManagerMode) stopHoyolabMapInteraction(false);
  void setHoyolabPageMarker(S.minimapHeadingDeg, false);
  notifyEngineMinimapSelfCheck(false);
  stopHoyolabMapTracking();
}

function showHoyolabWindow(win: NonNullable<typeof S.hoyolabMapWin>, normalVisible: boolean): void {
  if (!win.isVisible()) {
    if (S.hoyolabManagerMode) win.show();
    else win.showInactive();
    if (normalVisible && !S.hoyolabManagerMode) applyHoyolabMapFollow(true);
  }
}

/** 캡처 중이 아니거나 설정이 꺼졌거나 게임 큰 지도가 열려 있으면 숨기고, 월드 캡처 중에만 보여 준다. */
export function syncHoyolabMapVisibility(): void {
  const win = S.hoyolabMapWin;
  if (!win || win.isDestroyed() || S.shuttingDown) return;
  const { normalVisible, shouldShow, trackingAllowed } = hoyolabVisibilityDecision();
  if (!trackingAllowed) stopHoyolabTrackingWhenDisallowed();
  if (!shouldShow) {
    if (win.isVisible()) win.hide();
    return;
  }
  showHoyolabWindow(win, normalVisible);
  if (trackingAllowed && !S.hoyolabMapTimer) {
    startHoyolabMapTracking();
    notifyEngineMinimapSelfCheck(true);
  }
}

/** 지도창이 열려 있는 동안 미니맵→atlas 위치 대조(5초 간격)를 켜고 끈다. */
export function notifyEngineMinimapSelfCheck(enabled: boolean): void {
  S.engineHandleRef?.client.setMinimapSelfCheck(enabled, 5);
}

/** 크기 슬라이더를 조절하는 동안 지도 창을 잠시 보여 주기 위한 상태. */
export function hoyolabMapSizePreviewActive(): boolean {
  return Date.now() < S.hoyolabMapSizePreviewUntil;
}

export function startHoyolabMapTracking(): void {
  if (S.hoyolabMapTimer) return;
  S.hoyolabMapTimer = setInterval(() => { void tickHoyolabMap(); }, HOYOLAB_MAP_TICK_MS);
  void tickHoyolabMap();
}

export function clearHoyolabInteractionTimer(): void {
  if (!S.hoyolabMapInteractionTimer) return;
  clearTimeout(S.hoyolabMapInteractionTimer);
  S.hoyolabMapInteractionTimer = undefined;
}

export function clearHoyolabMapInteraction(): boolean {
  clearHoyolabInteractionTimer();
  if (!S.hoyolabMapInteraction) return false;
  S.hoyolabMapInteraction = false;
  return true;
}

export function clearHoyolabMapInteractionAndArea(): boolean {
  const changed = clearHoyolabMapInteraction();
  // 조작 모드에서 페이지의 지역을 직접 바꿨을 수 있다. 다음 추적 tick에
  // 페이지의 실제 선택을 다시 읽고 게임 위치와 맞춘다.
  if (changed) invalidateHoyolabAreaSelection();
  return changed;
}

export function stopHoyolabMapInteraction(logChange = false): void {
  if (!clearHoyolabMapInteractionAndArea()) return;
  if (S.hoyolabManagerMode) {
    // 같은 창이 관리 모드로 열려 있으면 포커스/이동 가능 상태를 유지한다.
    if (logChange) log(S.db, 'info', 'hoyolab-map', '지도 조작 모드 종료(관리 모드 유지)');
    broadcastHoyolabMapState(true);
    return;
  }
  const win = S.hoyolabMapWin;
  if (win && !win.isDestroyed()) {
    try {
      win.setFocusable(false);
      win.setMovable(false);
      win.blur();
      void setWindowActivationProtection(win, path.join(S.APP_ROOT, 'native'), true).then((result) => {
        if (!result.ok) log(S.db, 'warn', 'hoyolab-map', `지도 창 활성화 보호 재적용 실패: ${result.error ?? ''}`);
      });
    } catch (error) {
      log(S.db, 'warn', 'hoyolab-map', `지도 창 플레이 모드 전환 실패: ${String(error)}`);
    }
  }
  if (logChange) log(S.db, 'info', 'hoyolab-map', '지도 창 플레이 모드(비활성 클릭)');
  broadcastHoyolabMapState(true);
}

/** 사용자가 페이지에서 지역을 직접 바꿨을 수 있으므로 다음 tick에 페이지 상태를 다시 읽는다. */
export function invalidateHoyolabAreaSelection(): void {
  S.hoyolabMapPageAreaId = null;
  S.hoyolabMapPageAreaMapId = null;
  S.hoyolabMapLastAreaId = null;
  S.hoyolabMapLastAreaName = null;
  S.hoyolabMapLastAreaMapId = null;
}

function shouldShowHoyolabMapMarker(markerWanted: boolean, centered: { ok?: boolean; paused?: boolean }): boolean {
  if (!markerWanted) return false;
  if (S.mapOpen) return false;
  return centered.ok !== false && centered.paused !== true;
}

async function hideHoyolabMapMarkerQuietly(): Promise<void> {
  try { await setHoyolabPageMarker(S.minimapHeadingDeg, false); } catch { /* page may be navigating */ }
}

async function performHoyolabMapTick(): Promise<void> {
  if (Date.now() < S.hoyolabMapRetryAt) {
    await setHoyolabPageMarker(S.minimapHeadingDeg, false);
    return;
  }
  const pose = activeMarkerPose();
  if (!pose) {
    await setHoyolabPageMarker(S.minimapHeadingDeg, false);
    return;
  }
  const markerWanted = pose.mode === 'minimap' && !S.mapOpen;
  S.hoyolabMapLastMapId = pose.mapId;
  S.hoyolabMapLastFloor = pose.floor ?? null;
  const centered = await centerHoyolabMap(false);
  await setHoyolabPageMarker(S.minimapHeadingDeg, shouldShowHoyolabMapMarker(markerWanted, centered));
}

function hoyolabMapTickAllowed(): boolean {
  if (S.shuttingDown || S.fixtureMode || S.hoyolabMapTickBusy) return false;
  return hoyolabMapVisible();
}

async function handleHoyolabMapTickError(error: unknown): Promise<void> {
  S.hoyolabMapLastError = String(error).slice(0, 180);
  S.hoyolabMapRetryAt = Date.now() + S.HOYOLAB_CENTER_RETRY_MS;
  await hideHoyolabMapMarkerQuietly();
}

export async function tickHoyolabMap(): Promise<void> {
  if (!hoyolabMapTickAllowed()) return;
  applyHoyolabMapFollow();
  S.hoyolabMapTickBusy = true;
  try {
    await performHoyolabMapTick();
  } catch (error) {
    await handleHoyolabMapTickError(error);
  } finally {
    S.hoyolabMapTickBusy = false;
    broadcastHoyolabMapState();
  }
}

function boundsNearlyEqual(a: WindowBounds, b: WindowBounds): boolean {
  return Math.abs(a.x - b.x) <= 1
    && Math.abs(a.y - b.y) <= 1
    && Math.abs(a.width - b.width) <= 1
    && Math.abs(a.height - b.height) <= 1;
}

function updateExpandedBoundsForCollapsedFollow(target: WindowBounds): void {
  if (!S.hoyolabMapCollapsed || !S.hoyolabMapExpandedBounds) return;
  // 접힌 셸은 펼친 창의 세로 중앙에 놓이므로, 펼친 창의 위쪽 좌표를
  // 되돌려 보존한다(접힘/펼침 사이 버튼 화면 위치 유지).
  S.hoyolabMapExpandedBounds = { ...S.hoyolabMapExpandedBounds, x: target.x, y: target.y - collapsedShellOffset(S.hoyolabMapExpandedBounds.height) };
}

/** 게임 창 이동/지도 개폐/미니맵 위치 변화에 지도 창을 맞춘다. */
export function applyHoyolabMapFollow(force = false): void {
  const win = S.hoyolabMapWin;
  if (!win || win.isDestroyed() || !win.isVisible() || hoyolabWindowInteractive()) return;
  const target = hoyolabMapFollowTarget();
  if (!target) return;
  let current: WindowBounds;
  try { current = win.getBounds(); } catch { return; }
  if (!force && boundsNearlyEqual(target, current)) return;
  updateExpandedBoundsForCollapsedFollow(target);
  try {
    win.setBounds(target, false);
    if (S.hoyolabMapCollapsed) syncHoyolabViewBounds();
  } catch (error) {
    log(S.db, 'warn', 'hoyolab-map', `지도 창 위치 이동 실패: ${String(error)}`);
  }
}

function followWindowAndWorkArea(): { win: NonNullable<typeof S.hoyolabMapWin>; current: WindowBounds; workArea: WindowBounds | null } | null {
  if (!hoyolabMapFollowGame() || hoyolabWindowInteractive()) return null;
  const win = S.hoyolabMapWin;
  if (!win || win.isDestroyed() || !win.isVisible()) return null;
  // 창을 드래그하는 동안 게임이 잠깐 inactive로 보고되어도 마지막 content rect는
  // 유효하다. 최소화/숨김만 제외해 위치 추적이 끊기지 않게 한다.
  if (!S.gameWindowReady && !S.gameWindowVisible) return null;
  if (![S.gameContent.x, S.gameContent.y, S.gameContent.width, S.gameContent.height].every((v) => Number.isFinite(v))) return null;
  if (S.gameContent.width < 64 || S.gameContent.height < 64) return null;
  let current: WindowBounds;
  try { current = win.getBounds(); } catch { return null; }
  let workArea: WindowBounds | null = null;
  try {
    workArea = screen.getDisplayMatching({ x: S.gameContent.x, y: S.gameContent.y, width: S.gameContent.width, height: S.gameContent.height }).workArea;
  } catch { /* ignore */ }
  return { win, current, workArea };
}

function collapsedFollowBounds(placed: WindowBounds, expandedHeight: number): WindowBounds {
  // 접힌 동안에도 셸을 펼친 창의 왼쪽 가장자리 세로 중앙에 둔다.
  return collapsedShellBounds({ ...placed, height: expandedHeight });
}

export function hoyolabMapFollowTarget(): WindowBounds | null {
  const context = followWindowAndWorkArea();
  if (!context) return null;
  const expandedFromState = S.hoyolabMapCollapsed ? S.hoyolabMapExpandedBounds : null;
  const expanded = expandedFromState ?? context.current;
  const placed = placeHoyolabMapWindow({
    game: S.gameContent,
    mapOpen: S.mapOpen,
    // 접힌 동안에도 펼친 창 크기를 기준으로 위치를 계산해 위쪽 가장자리를
    // 유지한다. 셸 높이만 접힌 높이로 바꾼다.
    size: { width: expanded.width, height: expanded.height },
    workArea: context.workArea,
  });
  if (!placed) return null;
  return expandedFromState ? collapsedFollowBounds(placed, expanded.height) : placed;
}

export function syncHoyolabViewBounds(): void {
  const view = S.hoyolabView;
  const shell = S.hoyolabViewShell;
  if (!view || !shell || view.webContents.isDestroyed() || shell.isDestroyed()) return;
  try {
    const bounds = shell.getContentBounds();
    if (shell === S.hoyolabMapWin && S.hoyolabMapCollapsed && S.hoyolabMapExpandedBounds) {
      // 접힌 동안에도 페이지 뷰는 펼친 크기를 유지한다. 그러지 않으면 페이지가
      // 38px 높이로 재레이아웃되어 지도/버튼/팝업 위치가 흔들린다.
      view.setBounds({
        x: 0,
        y: 0,
        width: S.hoyolabMapExpandedBounds.width,
        height: S.hoyolabMapExpandedBounds.height,
      });
      return;
    }
    if (bounds.width > 0 && bounds.height > 0) {
      view.setBounds({ x: 0, y: 0, width: bounds.width, height: bounds.height });
    }
  } catch { /* shell may be closing */ }
}

/** 지도 컨테이너 중앙에 캐릭터 위치/방향 마커를 표시하거나 숨긴다. */
export async function setHoyolabPageMarker(heading: number, visible: boolean): Promise<boolean> {
  if (!visible && S.hoyolabMapMarkerHidden) return true;
  const wc = hoyolabWebContents();
  if (!wc || wc.isLoading()) return false;
  try {
    if (!(await ensureHoyolabPageBridge())) return false;
    const result = await wc.executeJavaScript(
      `window.__genshinOverlayHoyolab.setPlayerMarker(${Number(heading).toFixed(1)}, ${visible ? 'true' : 'false'})`,
      true,
    ) as { ok?: unknown; paused?: unknown } | null;
    const ok = result?.ok === true;
    if (ok) S.hoyolabMapMarkerHidden = !visible;
    return ok && result?.paused !== true;
  } catch {
    S.hoyolabMapBridgeReady = false;
    return false;
  }
}

export function stopHoyolabMapTracking(): void {
  if (S.hoyolabMapTimer) {
    clearInterval(S.hoyolabMapTimer);
    S.hoyolabMapTimer = undefined;
  }
  if (S.hoyolabMapTickSoonTimer) {
    clearTimeout(S.hoyolabMapTickSoonTimer);
    S.hoyolabMapTickSoonTimer = undefined;
  }
}
