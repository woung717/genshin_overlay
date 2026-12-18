// HoYoLAB 공유 WebContentsView 생성/셸 부착/관리 어댑터 주입.
import { BaseWindow, screen, WebContentsView } from 'electron';
import { log } from '../../../data/db';
import { HOYOLAB_MAP_BOUNDS_SETTING, HOYOLAB_MAP_PARTITION, HOYOLAB_MAP_URL, isAllowedHoyolabUrl, isAllowedHoyolabAuthUrl, type WindowBounds } from '../../../hoyolab/hoyolab-map';
import path from 'node:path';
import fs from 'node:fs';
import { clearHoyolabMapInteractionAndArea, syncHoyolabMapVisibility, syncHoyolabViewBounds } from './hoyolab-map-tracking';
import { broadcastHoyolabMapState } from './hoyolab-map-state';
import { warnHoyolabMapSettingFailure } from './hoyolab-map-flags';
import { ensureHoyolabPageBridge, sendHoyolabCollapseState } from '../hoyolab-page-bridge';
import { failHoyolabManagerReady, isHoyolabManagerMapUrl, refreshHoyolabMapAccount, resetHoyolabMapAreas, resetHoyolabPageLifecycle, resolveHoyolabManagerWaiters } from '../hoyolab-manager-state';
import { snapshotHoyolabManagerLabelFiltersOnce } from '../hoyolab-filter-events';
import { maybeFocusBrowserMap } from './hoyolab-browser-focus';
import { logFailure } from '../../../support/errorhandler';
import { S } from '../../../main-state';
import { DIST_MAIN_DIR } from '../../../main-state';

export function clearHoyolabMapSizePreview(): void {
  if (S.hoyolabMapSizePreviewTimer) {
    clearTimeout(S.hoyolabMapSizePreviewTimer);
    S.hoyolabMapSizePreviewTimer = undefined;
  }
  S.hoyolabMapSizePreviewUntil = 0;
}

function onManagerShellResize(this: BaseWindow): void {
  if (S.hoyolabViewShell === this) syncHoyolabViewBounds();
}

function onManagerShellShow(this: BaseWindow): void {
  if (S.hoyolabViewShell === this) syncHoyolabViewBounds();
  broadcastHoyolabMapState(true);
}

function onManagerShellHide(): void {
  broadcastHoyolabMapState(true);
}

function onManagerShellClose(this: BaseWindow, event: Electron.Event): void {
  if (S.shuttingDown || S.hoyolabMapDestroying) return;
  event.preventDefault();
  exitHoyolabManagerMode(true);
}

function onManagerShellClosed(this: BaseWindow): void {
  if (S.hoyolabManagerShell === this) S.hoyolabManagerShell = undefined;
  broadcastHoyolabMapState(true);
}

function bindManagerShellEvents(shell: BaseWindow): void {
  shell.on('resize', onManagerShellResize);
  shell.on('show', onManagerShellShow);
  shell.on('hide', onManagerShellHide);
  shell.on('close', onManagerShellClose);
  shell.on('closed', onManagerShellClosed);
}

export function ensureHoyolabManagerShell(): BaseWindow | null {
  if (S.fixtureMode) return null;
  if (S.hoyolabManagerShell && !S.hoyolabManagerShell.isDestroyed()) return S.hoyolabManagerShell;
  const primary = screen.getPrimaryDisplay().workArea;
  const width = Math.round(Math.min(1120, Math.max(760, primary.width - 80)));
  const height = Math.round(Math.min(820, Math.max(600, primary.height - 80)));
  const x = Math.round(primary.x + Math.max(0, (primary.width - width) / 2));
  const y = Math.round(primary.y + Math.max(0, (primary.height - height) / 2));
  const shell = new BaseWindow({
    x, y, width, height,
    minWidth: 720,
    minHeight: 520,
    show: false,
    frame: true,
    title: 'HoYoLAB 관리',
    backgroundColor: S.HOYOLAB_VIEW_BACKGROUND,
    autoHideMenuBar: true,
  });
  S.hoyolabManagerShell = shell;
  bindManagerShellEvents(shell);
  log(S.db, 'info', 'hoyolab-manager', `HoYoLAB 관리 셸 생성 ${width}x${height} frame=true`);
  return shell;
}

export function exitHoyolabManagerMode(logChange = false): void {
  if (!S.hoyolabManagerMode) return;
  S.hoyolabManagerMode = false;
  clearHoyolabMapInteractionAndArea();
  const shell = S.hoyolabManagerShell;
  if (shell && !shell.isDestroyed() && shell.isVisible()) shell.hide();
  // 같은 페이지를 오버레이 셸로 되돌린다. 오버레이 표시 규칙에 따라 보이거나 숨는다.
  const overlay = S.hoyolabMapWin;
  if (overlay && !overlay.isDestroyed()) attachHoyolabViewToShell(overlay);
  sendHoyolabCollapseState();
  syncHoyolabMapVisibility();
  if (logChange) log(S.db, 'info', 'hoyolab-manager', 'HoYoLAB 관리 모드 종료(공유 페이지 유지)');
  broadcastHoyolabMapState(true);
}

export function scheduleHoyolabMapBoundsSave(): void {
  // 접힘/펼침으로 발생한 셸 resize/move는 저장 대상이 아니다.
  if (S.hoyolabMapCollapsed) return;
  if (S.hoyolabMapBoundsTimer) clearTimeout(S.hoyolabMapBoundsTimer);
  S.hoyolabMapBoundsTimer = setTimeout(() => {
    S.hoyolabMapBoundsTimer = undefined;
    saveHoyolabMapBounds();
    broadcastHoyolabMapState(true);
  }, 400);
}

export function saveHoyolabMapBounds(): void {
  const win = S.hoyolabMapWin;
  if (!win || win.isDestroyed() || S.shuttingDown) return;
  let bounds: WindowBounds;
  try {
    // 접힌 동안에는 셸 높이가 아닌 펼친 크기를 저장해 다음 실행/펼치기에서 복원한다.
    bounds = (S.hoyolabMapCollapsed && S.hoyolabMapExpandedBounds)
      ? { ...S.hoyolabMapExpandedBounds }
      : win.getBounds();
  } catch { return; /* window may be closing */ }
  if (![bounds.x, bounds.y, bounds.width, bounds.height].every((v) => Number.isFinite(v))) return;
  try {
    S.persist.setSetting(HOYOLAB_MAP_BOUNDS_SETTING, { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height });
  } catch (error) {
    warnHoyolabMapSettingFailure('지도 창 경계 저장 실패', error);
  }
}

/** 같은 HoYoLAB 페이지(view)를 현재 모드의 셸(오버레이/관리)에 붙인다. */
export function attachHoyolabViewToShell(shell: BaseWindow): void {
  const view = S.hoyolabView;
  if (!view || view.webContents.isDestroyed() || shell.isDestroyed()) return;
  const previous = S.hoyolabViewShell;
  if (previous === shell) {
    applyHoyolabCollapseVisuals();
    syncHoyolabViewBounds();
    return;
  }
  if (previous && !previous.isDestroyed()) {
    try { previous.contentView.removeChildView(view); } catch { /* ignore */ }
  }
  try { shell.contentView.addChildView(view); } catch { /* already attached */ }
  S.hoyolabViewShell = shell;
  applyHoyolabCollapseVisuals();
  syncHoyolabViewBounds();
}

/** 접힌 오버레이 셸은 투명하게 두어 페이지 내용 없이 맨 위 버튼만 보이게 한다. */
export function applyHoyolabCollapseVisuals(): void {
  const hidePage = S.hoyolabMapCollapsed && !S.hoyolabManagerMode;
  const view = S.hoyolabView;
  if (view && !view.webContents.isDestroyed()) {
    try { view.setBackgroundColor(hidePage ? '#00000000' : S.HOYOLAB_VIEW_BACKGROUND); } catch { /* ignore */ }
  }
  const win = S.hoyolabMapWin;
  if (win && !win.isDestroyed()) {
    try { win.setBackgroundColor(hidePage ? '#00000000' : S.HOYOLAB_VIEW_BACKGROUND); } catch { /* ignore */ }
  }
}

function isCurrentHoyolabPage(view: WebContentsView, wc?: Electron.WebContents): boolean {
  if (S.hoyolabView !== view || S.shuttingDown) return false;
  return !wc || !wc.isDestroyed();
}

async function injectBridgeAndAdapter(view: WebContentsView, seq: number): Promise<void> {
  try {
    if (!(await ensureHoyolabPageBridge())) return;
    if (!isCurrentHoyolabPage(view, view.webContents) || seq !== S.hoyolabManagerNavigationSeq) return;
    await installHoyolabManagerAdapter(view);
  } catch (error) {
    reportManagerPrepareFailure(view, view.webContents, seq, error);
  }
}

interface PageNavigationStart {
  url?: string;
  isMainFrame: boolean;
  isSameDocument: boolean;
}

function handlePageNavigationStart(view: WebContentsView, details: PageNavigationStart): void {
  if (!isCurrentHoyolabPage(view) || !details.isMainFrame || details.isSameDocument) return;
  S.hoyolabManagerNavigationSeq += 1;
  resetHoyolabPageLifecycle(true);
  broadcastHoyolabMapState(true);
  log(S.db, 'info', 'hoyolab-manager', `HoYoLAB 페이지 이동 시작: ${String(details.url ?? '').slice(0, 160)}`);
}

function handlePageFinishedLoad(view: WebContentsView): void {
  if (!isCurrentHoyolabPage(view)) return;
  resetHoyolabPageLifecycle(true);
  S.hoyolabMapLastError = null;
  resetHoyolabMapAreas();
  broadcastHoyolabMapState(true);
  // 같은 페이지에 먼저 지도 브리지를 주입한 뒤 관리 어댑터를 주입한다.
  // 어댑터는 지도 브리지가 있으면 중복 핀/필터 훅을 설치하지 않는다.
  void injectBridgeAndAdapter(view, S.hoyolabManagerNavigationSeq);
}

function handlePageFailLoad(view: WebContentsView, code: number, desc: string, url: string, isMainFrame: boolean | undefined): void {
  if (S.hoyolabView !== view) return;
  S.hoyolabMapPageReady = false;
  S.hoyolabMapLastError = `페이지 로드 실패(${code}): ${desc}`;
  log(S.db, 'warn', 'hoyolab-map', `${S.hoyolabMapLastError} ${String(url).slice(0, 160)}`);
  if (isMainFrame !== false && code !== -3) {
    failHoyolabManagerReady(`HoYoLAB 지도 페이지 로드 실패(${code}): ${desc}`);
  }
  broadcastHoyolabMapState(true);
}

function handlePageProcessGone(view: WebContentsView, details: Electron.RenderProcessGoneDetails): void {
  if (S.hoyolabView !== view) return;
  S.hoyolabMapPageReady = false;
  S.hoyolabMapBridgeReady = false;
  resetHoyolabMapAreas();
  S.hoyolabMapLastError = `지도 페이지 프로세스 종료: ${details.reason}`;
  log(S.db, 'warn', 'hoyolab-map', S.hoyolabMapLastError);
  failHoyolabManagerReady(`HoYoLAB 지도 페이지 프로세스 종료: ${details.reason}`);
}

function handlePageLoadUrlFailure(view: WebContentsView, error: unknown): void {
  S.hoyolabMapLastError = `페이지 로드 실패: ${String(error).slice(0, 160)}`;
  logFailure(S.db, 'warn', 'hoyolab-map', 'HoYoLAB 지도 페이지 로드 실패', error);
  if (S.hoyolabView === view) failHoyolabManagerReady(`HoYoLAB 지도 페이지 로드 실패: ${String(error).slice(0, 160)}`);
  broadcastHoyolabMapState(true);
}

function onHoyolabPreloadError(_e: Electron.Event, _file: string, error: unknown): void {
  logFailure(S.db, 'warn', 'hoyolab-map', 'HoYoLAB 지도 페이지 preload 실패', error);
}

function onHoyolabNavigationStart(this: Electron.WebContents, details: PageNavigationStart): void {
  const view = S.hoyolabView;
  if (view) handlePageNavigationStart(view, details);
}

function onHoyolabFinishedLoad(): void {
  const view = S.hoyolabView;
  if (view) handlePageFinishedLoad(view);
}

function onHoyolabFailLoad(_e: Electron.Event, code: number, desc: string, url: string, isMainFrame: boolean | undefined): void {
  const view = S.hoyolabView;
  if (view) handlePageFailLoad(view, code, desc, url, isMainFrame);
}

function onHoyolabProcessGone(_e: Electron.Event, details: Electron.RenderProcessGoneDetails): void {
  const view = S.hoyolabView;
  if (view) handlePageProcessGone(view, details);
}

function bindHoyolabPageEvents(view: WebContentsView, wc: Electron.WebContents): void {
  wc.on('preload-error', onHoyolabPreloadError);
  // did-start-loading은 하위 프레임/리소스 로딩에도 발생할 수 있어 메인 프레임의
  // 실제 문서 이동만 추적한다. 관리 어댑터/지도 브리지 준비 상태를 함께 초기화한다.
  wc.on('did-start-navigation', onHoyolabNavigationStart);
  wc.on('did-finish-load', onHoyolabFinishedLoad);
  wc.on('did-fail-load', onHoyolabFailLoad);
  wc.on('render-process-gone', onHoyolabProcessGone);
  void wc.loadURL(HOYOLAB_MAP_URL).catch((error) => handlePageLoadUrlFailure(view, error));
}

export function createHoyolabPageView(): WebContentsView | null {
  if (S.hoyolabView && !S.hoyolabView.webContents.isDestroyed()) return S.hoyolabView;
  const view = new WebContentsView({
    webPreferences: {
      partition: HOYOLAB_MAP_PARTITION,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      contextIsolation: true,
      sandbox: true,
      webviewTag: false,
      spellcheck: false,
      preload: path.join(S.APP_ROOT, 'dist', 'main', 'hoyolab-map-preload.js'),
    },
  });
  // WebContentsView의 기본 배경은 흰색이다. 첫 프레임이 그려지기 전이나
  // 표시 전환 중에 흰 화면이 드러나지 않도록 셸과 같은 어두운 색으로 둔다.
  view.setBackgroundColor(S.HOYOLAB_VIEW_BACKGROUND);
  S.hoyolabView = view;
  const wc = view.webContents;
  S.hoyolabManagerNavigationSeq += 1;
  resetHoyolabPageLifecycle(true);
  configureHoyolabManagerContents(wc);
  bindHoyolabPageEvents(view, wc);
  return view;
}

function hoyolabPopupWindowOptions() {
  return {
    width: 640,
    height: 720,
    autoHideMenuBar: true,
    backgroundColor: '#0f1216',
    webPreferences: {
      partition: HOYOLAB_MAP_PARTITION,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      contextIsolation: true,
      sandbox: true,
      webviewTag: false,
      spellcheck: false,
    },
  };
}

function onHoyolabWindowOpen(url: string): Electron.WindowOpenHandlerResponse {
  if (!isAllowedHoyolabManagerUrl(url)) {
    log(S.db, 'warn', 'hoyolab-manager', `HoYoLAB 외부 팝업 차단: ${url.slice(0, 160)}`);
    return { action: 'deny' };
  }
  return { action: 'allow', overrideBrowserWindowOptions: hoyolabPopupWindowOptions() };
}

function onHoyolabWindowOpenDetails(details: Electron.HandlerDetails): Electron.WindowOpenHandlerResponse {
  return onHoyolabWindowOpen(details.url);
}

function blockExternalHoyolabNavigation(event: Electron.Event, url: string): void {
  if (isAllowedHoyolabManagerUrl(url)) return;
  event.preventDefault();
  log(S.db, 'warn', 'hoyolab-manager', `HoYoLAB 외부 이동 차단: ${url.slice(0, 160)}`);
}

function onHoyolabChildWindowCreated(child: Electron.BrowserWindow): void {
  configureHoyolabManagerContents(child.webContents, true);
}

/** HoYoLAB 페이지와 OAuth 팝업의 이동/새 창 정책과 UA( Electron 제거 )를 설정한다. */
export function configureHoyolabManagerContents(wc: Electron.WebContents, isPopup = false): void {
  wc.setUserAgent(wc.getUserAgent().replace(/ Electron\/\S+/, ''));
  wc.setWindowOpenHandler(onHoyolabWindowOpenDetails);
  wc.on('will-navigate', blockExternalHoyolabNavigation);
  wc.on('will-redirect', blockExternalHoyolabNavigation);
  if (!isPopup) {
    wc.on('did-create-window', onHoyolabChildWindowCreated);
  }
}

export function isAllowedHoyolabManagerUrl(url: string): boolean {
  return isAllowedHoyolabUrl(url) || isAllowedHoyolabAuthUrl(url);
}

function clearManagerStateForNonMapPage(url: string): void {
  // 로그인/OAuth 페이지 등 지도가 아닌 허용 페이지에서는 어댑터를 주입하지 않는다.
  // 지도로 돌아오면 did-finish-load에서 다시 준비한다.
  log(S.db, 'info', 'hoyolab-manager', `HoYoLAB 페이지가 지도 페이지가 아닌 화면입니다(어댑터 대기): ${url.slice(0, 160)}`);
  resetHoyolabPageLifecycle(false);
  broadcastHoyolabMapState(true);
}

async function injectManagerAdapterScript(wc: Electron.WebContents): Promise<void> {
  const installed = await wc.executeJavaScript(
    `Boolean(window.__genshinOverlayHoyolabManager && window.__genshinOverlayHoyolabManager.version === 1)`,
    true,
  );
  if (!installed) await wc.executeJavaScript(loadHoyolabManagerAdapterScript(), true);
}

function reportManagerPrepareFailure(view: WebContentsView, wc: Electron.WebContents, seq: number, error: unknown): void {
  if (S.hoyolabView !== view || wc.isDestroyed() || seq !== S.hoyolabManagerNavigationSeq) return;
  logFailure(S.db, 'warn', 'hoyolab-manager', 'HoYoLAB 페이지 준비 실패', error);
  failHoyolabManagerReady(`HoYoLAB 페이지 준비 실패: ${String(error).slice(0, 180)}`);
}

function markManagerAdapterReady(): void {
  S.hoyolabManagerReady = true;
  S.hoyolabManagerLoading = false;
  S.hoyolabManagerLastError = null;
  S.sync.setTransport(S.hoyolabManagerTransport);
  S.hoyolabFilterSyncState.resetSource('mapWindow');
  resolveHoyolabManagerWaiters(true);
  broadcastHoyolabMapState(true);
  log(S.db, 'info', 'hoyolab-manager', 'HoYoLAB 지도 페이지 준비됨(어댑터 주입)');
}

const MANAGER_REFRESH_FAILURE_LOG_INTERVAL_MS = 5_000;
let lastManagerAccountRefreshFailureLogAt = 0;

function logManagerAccountRefreshFailure(error: unknown): null {
  const now = Date.now();
  if (now - lastManagerAccountRefreshFailureLogAt >= MANAGER_REFRESH_FAILURE_LOG_INTERVAL_MS) {
    lastManagerAccountRefreshFailureLogAt = now;
    logFailure(S.db, 'warn', 'hoyolab-manager', '관리 창 계정 갱신 실패', error);
  }
  return null;
}

async function refreshManagerStateAfterReady(view: WebContentsView): Promise<void> {
  if (S.hoyolabView !== view || !S.hoyolabManagerReady || S.shuttingDown) return;
  const result = await refreshHoyolabMapAccount('manager').catch(logManagerAccountRefreshFailure);
  if (S.hoyolabView !== view || !S.hoyolabManagerReady) return;
  if (result?.ok) S.sync.scheduleFlush();
  maybeFocusBrowserMap({ force: true, requireSetting: true });
  void snapshotHoyolabManagerLabelFiltersOnce(view).catch((error) => {
    logFailure(S.db, 'warn', 'hoyolab-manager', '마커 표시 선택 초기 읽기 실패', error);
  });
}

function logManagerStateRefreshFailure(error: unknown): void {
  logFailure(S.db, 'warn', 'hoyolab-manager', '관리 창 상태 갱신 실패', error);
}

function scheduleManagerStateRefresh(view: WebContentsView): void {
  setTimeout(() => {
    void refreshManagerStateAfterReady(view).catch(logManagerStateRefreshFailure);
  }, 1000);
}

export async function installHoyolabManagerAdapter(view: WebContentsView): Promise<void> {
  const wc = view.webContents;
  if (wc.isDestroyed()) return;
  const seq = S.hoyolabManagerNavigationSeq;
  let url = '';
  try { url = wc.getURL(); } catch { /* ignore */ }
  if (!url || !isAllowedHoyolabUrl(url)) {
    failHoyolabManagerReady('HoYoLAB 페이지가 허용된 페이지가 아닙니다.');
    return;
  }
  if (!isHoyolabManagerMapUrl(url)) {
    clearManagerStateForNonMapPage(url);
    return;
  }
  try {
    await injectManagerAdapterScript(wc);
  } catch (error) {
    reportManagerPrepareFailure(view, wc, seq, error);
    return;
  }
  // 주입 도중 새 메인 프레임 이동이 시작됐다면 그 페이지의 did-finish-load에서 다시 준비한다.
  if (!isCurrentHoyolabPage(view, wc) || seq !== S.hoyolabManagerNavigationSeq) return;
  markManagerAdapterReady();
  // 페이지 초기화(Vuex/로그인 SDK)가 끝난 뒤 계정과 표시 선택을 한 번 읽는다.
  scheduleManagerStateRefresh(view);
}

export function loadHoyolabManagerAdapterScript(): string {
  if (S.hoyolabManagerAdapterScript !== null) return S.hoyolabManagerAdapterScript;
  const file = path.join(DIST_MAIN_DIR, 'hoyolab-manager-adapter.js');
  try {
    S.hoyolabManagerAdapterScript = fs.readFileSync(file, 'utf8');
  } catch (error) {
    throw new Error(`관리 창 어댑터를 읽지 못했습니다(${file}): ${String(error).slice(0, 160)}`, { cause: error });
  }
  return S.hoyolabManagerAdapterScript;
}
