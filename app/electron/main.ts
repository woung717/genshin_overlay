// Genshin Overlay(원신) 메인 프로세스.
// - 오버레이 창은 게임 콘텐츠 영역을 덮는 투명 프레임리스 창. 입력 정책은 overlay-smoke 이식.
// - Python 엔진을 자식 프로세스로 띄워 루프백 WS로 인증 통신. 지도 열림 판별과 위치 인식은 분리.
// - SQLite로 필터·수집·즐겨찾기·설정·동기화 큐 영속화. 브라우저 없이도 로컬 동작 보장.
import { app, BaseWindow, BrowserWindow, WebContentsView, screen, ipcMain, globalShortcut, Tray, Menu, nativeImage, dialog, desktopCapturer, systemPreferences, shell } from 'electron';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { execFile, spawn } from 'node:child_process';
import { spawnEngineProcess, stopEngine, findVenvPython } from './engine-launcher';
import { shouldReceiveMouse, shouldHideForGamePress } from './input-policy';
import { CHORD_CTRL, CHORD_SHIFT, DEFAULT_CLICK_CHORD, DEFAULT_CLICK_CHORD_TEXT, clickChordFromSetting, clickChordLabel, isMinimapClickChord, matchesClickChord, parseClickChord } from './click-chord';
import { FixtureGuard } from './guard';
import { isPlausibleGameContent, windowGeometry } from './window-geometry';
import { GestureTracker, type ClaimDecision, type GestureBeginContext, type ResolvedClaim } from './gesture';
import { sanitizePanelActionPayload, sanitizePanelSettings } from './panel-schema';
import { applyShortcutPlan } from './shortcuts';
import { openDb, log, type Db } from './db';
import { Persist } from './persist';
import { importProfile } from './progress';
import { captureMacThumbnails } from './macos-thumbnails';
import { WindowThumbnails } from './window-thumbnails';
import { runCaptureFeedbackSelftest } from './capture-feedback-selftest';
import { emptyCaptureDiagnostics, captureFeedback, type CaptureDiagnostics } from './capture-status';
import { runProfileSelftest } from './profile-selftest';
import { HoYoSync, parseReusableSnapshot, type RemoteSnapshotReuse, type HoyolabDetailResponse, type HoyolabFocusResponse } from './hoyolab';
import { createHoyolabManagerTransport, validateManagerDetailResponse, HOYOLAB_MANAGER_NOT_READY_MESSAGE } from './hoyolab-manager';
import { withDeadline } from './deadline';
import { HOYOLAB_ATLAS_OFFSETS as HOYOLAB_OFFSET, focusPointFromPose, shouldFocus, pickStaleFocus, type FocusPoint, type LastFocusPoint } from './browser-focus';
import { HOYOLAB_MAP_SETTING, HOYOLAB_MAP_FOLLOW_SETTING, HOYOLAB_MAP_BOUNDS_SETTING, HOYOLAB_MAP_OPACITY_SETTING, HOYOLAB_MAP_DEFAULT_OPACITY, HOYOLAB_MAP_DEFAULT_WIDTH, HOYOLAB_MAP_DEFAULT_HEIGHT, HOYOLAB_MAP_MAX_WIDTH, HOYOLAB_MAP_COLLAPSED_HEIGHT, HOYOLAB_MAP_COLLAPSED_WIDTH, HOYOLAB_MAP_URL, HOYOLAB_MAP_PARTITION, HOYOLAB_MAP_TICK_MS, buildHoyolabPageBridgeScript, defaultHoyolabMapBounds, hoyolabMapSizeForWidth, hoyolabMapTarget, isAllowedHoyolabAuthUrl, isAllowedHoyolabUrl, nextMinimapHeading, parseHoyolabAreas, findWholeMapArea, placeHoyolabMapWindow, sanitizeHoyolabMapBounds, sanitizeHoyolabMapOpacity, shouldCenterHoyolabMap, shouldShowHoyolabMapWindow, shrinkLegacyHoyolabMapBounds, type HoyolabArea, type HoyolabMapFocusPoint, type WindowBounds } from './hoyolab-map';
import { HoyolabFilterSyncState, HOYOLAB_FILTER_SYNC_RETRY_MS, collectHoyolabLabelFilterChanges, sanitizeHoyolabLabelVisibilityRows, type HoyolabFilterSource, type HoyolabLabelVisibility } from './hoyolab-filter-sync';
import { GameWindowService, isTransientWindowLoss, nextGameWindowMinimized } from './game-window';
import { affineScale, projectMarkerDip, viewBBox } from './projection';
import { SpatialCache } from './spatial-cache';
import {gameHudExclusions,markerFloorVisible,markerVisible,panelExclusionFromCapture,type Exclusion,type FloorRect} from './marker-visibility';
import {regionLabelEnabled,setRegionLabels} from './region-filters';
import {MarkerZoomSizer,markerMetrics,minimapMarkerMetrics} from './marker-sizing';
import {buildField,capturePointAtlas as calibrationCapturePointAtlas,isCollectibleLabel,KIND_LABELS,pairIcons,syntheticPointId,type CalibrationField,type IconPair,type MapIconKind} from './map-calibration';
import {CAPTURE_OVERLAY_SETTING,parseCaptureOverlayPayload} from './debug-settings';
import {anchorFromMinimapCalibration,calibrationPlayer,centerAnchorAgrees,insideMinimapCircle,minimapCircleToDip,minimapCloseVerificationPose,minimapCorrectionAccepted,minimapCorrectionPose,minimapMarkerShift,minimapPlaceAccepted,minimapPlacePose,minimapPose,minimapScaleFromReference,minimapScaleVerified,minimapScaleKey,minimapScaleToReference,minimapStoredScale,playerFromMinimapTrack,rebaseMinimapAnchor,rescaleMinimapCircle,rescaleMinimapTrack,snapMinimapScaleFactor,type MinimapAnchor,type MinimapCircle,type MinimapPlace,type MinimapTrack} from './minimap';
import {overlayWindowOptions,protectOverlayActivation,setWindowActivationProtection,shouldRaiseSettingsOnActivation,windowsOverlayChromiumFlags} from './overlay-window';
import { PROTOCOL_VERSION, type EngineMessage, type EngineCommand, type GameWindowMessage, type LocationMessage, type DetectionMessage, type MinimapMessage, type MinimapCorrectionMessage, type MinimapCloseVerificationMessage, type MinimapResyncMessage, type MinimapPlaceMessage, type MinimapAnchorCommand, type MinimapPlaceStats } from './protocol';
import { RELEASES_PAGE_URL, buildMacApplyScript, buildWindowsApplyScript, downloadReleaseAsset, fetchLatestRelease, isUpdateAvailable, macAppBundlePath, type ReleaseInfo } from './updater';
import { DETAIL_CACHE_MAX, DETAIL_CACHE_TTL_MS, normalizeDetailContent, normalizeDetailImageUrl, type MarkerDetail, type MarkerDetailResult } from './marker-detail';
import { planHoverMove, type HoverMoveState } from './hover-move';

const APP_ROOT = path.resolve(__dirname, '..', '..'); // dist/main → app
const REPO_ROOT = path.normalize(path.join(APP_ROOT, '..'));
const userDataDir = process.env.GENSHIN_OVERLAY_USER_DATA || path.join(os.homedir(), '.genshin-overlay');
fs.mkdirSync(userDataDir,{recursive:true});
app.setPath('userData',userDataDir);
// app 준비 전에 Chromium 스위치를 넣어야 한다. Windows 전체 화면 게임 위에서도
// 공유 HoYoLAB WebContentsView가 가림 계산으로 렌더링을 멈추지 않게 한다.
for (const flag of windowsOverlayChromiumFlags()) app.commandLine.appendSwitch(flag.name, flag.value);
const primaryInstance = app.requestSingleInstanceLock();
if (!primaryInstance) app.quit();

export const gameWindowsService = new GameWindowService(() => engineHandleRef?.client ?? null);

interface EngineProcessHandle {
  client: import('./engine-client').EngineClient;
  child: import('node:child_process').ChildProcess;
}

let db!: Db;
let persist!: Persist;
let profileEpoch = 0;
let profileSwitchedAt = 0;
let sync!: HoYoSync;
let engineHandleRef: EngineProcessHandle | null = null;
let wsPort = 0;      // 파이썬 엔진 루프백 포트
// ── GitHub Release 기반 업데이트 상태 ──
interface UpdateDownloadState { phase: 'idle' | 'downloading' | 'downloaded' | 'error'; receivedBytes: number; totalBytes: number; path: string; error: string }
let updateCache: { at: number; info: ReleaseInfo } | null = null;
let updateDownload: UpdateDownloadState = { phase: 'idle', receivedBytes: 0, totalBytes: 0, path: '', error: '' };
let updateAbort: AbortController | null = null;
let downloadedUpdate: { info: ReleaseInfo; path: string } | null = null;
const UPDATE_CHECK_TTL_MS = 60 * 60 * 1000;
let wsToken = '';
let overlay: BrowserWindow | undefined;
let mainWin: BrowserWindow | undefined;
let tray: Tray | undefined;
let trayMenuTemplate: Electron.MenuItemConstructorOptions[] = [];

// ==================== HoYoLAB 지도 창 ====================
// 실제 HoYoLAB 인터랙티브 맵은 하나의 WebContentsView(페이지)만 로딩하고,
// 오버레이용 프레임 없는 셸과 관리용 일반 창 셸 사이에서 같은 페이지를 옮겨 보여 준다.
let hoyolabView: WebContentsView | undefined;
let hoyolabViewShell: BaseWindow | undefined;
let hoyolabMapWin: BaseWindow | undefined; // 오버레이 셸(프레임 없음, 항상 위)
let hoyolabManagerShell: BaseWindow | undefined; // 관리 모드 일반 창 셸(타이틀바 있음)
// 같은 페이지가 관리(로그인/동기화) 모드로 일반 창에 붙어 있는지.
let hoyolabManagerMode = false;
let hoyolabManagerReady = false;
let hoyolabManagerLoading = false;
let hoyolabManagerLastError: string | null = null;
let hoyolabManagerAdapterScript: string | null = null;
/** 메인 프레임 문서 이동마다 증가한다. 이동 중 끝난 이전 페이지 주입 결과를 버리는 데 쓴다. */
let hoyolabManagerNavigationSeq = 0;
const hoyolabManagerReadyWaiters = new Set<{ resolve: (ok: boolean) => void; timer: NodeJS.Timeout }>();
let hoyolabMapTimer: NodeJS.Timeout | undefined;
let hoyolabMapTickSoonTimer: NodeJS.Timeout | undefined;
let hoyolabMapBoundsTimer: NodeJS.Timeout | undefined;
let hoyolabMapInteractionTimer: NodeJS.Timeout | undefined;
let hoyolabMapSizePreviewTimer: NodeJS.Timeout | undefined;
let hoyolabMapSizePreviewUntil = 0;
let hoyolabMapTickBusy = false;
let hoyolabMapDestroying = false;
let hoyolabMapInteraction = false;
/** 위쪽 접기 버튼으로 오버레이 셸 높이를 접었는지. 펼친 크기는 따로 보존한다. */
let hoyolabMapCollapsed = false;
let hoyolabMapExpandedBounds: WindowBounds | null = null;
let hoyolabMapBridgeReady = false;
let hoyolabMapPageReady = false;
/** 페이지 로드 완료 시각. 로그인 SDK가 준비되기 전에 쿠키를 덮어쓰지 않기 위해 쓴다. */
let hoyolabMapMarkerHidden = false;
let hoyolabMapRetryAt = 0;
let hoyolabMapLastSent: HoyolabMapFocusPoint | null = null;
let hoyolabMapLastTargetAt = 0;
let hoyolabMapLastCenterAt = 0;
let hoyolabMapLastError: string | null = null;
let hoyolabMapLastMapId: number | null = null;
let hoyolabMapLastFloor: number | null = null;
let hoyolabMapStateSignature = '';
/** 사용자가 이번 세션에 지도 창 열기를 눌렀는지. 앱 시작 시 숨김 로딩을 유지한다. */
let hoyolabMapExplicitlyOpen = false;
interface HoyolabMarkedChange { point_id: number; marked: boolean; id?: number; label_id?: number }
interface HoyolabPendingMarked { change: HoyolabMarkedChange; version: number; at: number }
/** 앱/다른 페이지의 핀 변경을 지도 창 페이지에 적용하기 전 잠시 보관하는 대기열. */
let hoyolabMapPendingMarked = new Map<number, Map<number, HoyolabPendingMarked>>();
let hoyolabMapPendingMarkedTimer: NodeJS.Timeout | undefined;
let hoyolabMapPendingMarkedVersion = 0;
let hoyolabMapPendingMarkedRetries = 0;
let hoyolabMapMarkedApplyBusy = false;
/** 페이지 지역(area) 목록. 페이지가 준 실제 경계를 그대로 쓴다. */
let hoyolabMapAreas: HoyolabArea[] | null = null;
let hoyolabMapAreasAt = 0;
let hoyolabMapAreasRetryAt = 0;
let hoyolabMapAreaBusy = false;
let hoyolabMapPageAreaId: number | null = null;
let hoyolabMapPageAreaMapId: number | null = null;
let hoyolabMapLastAreaId: number | null = null;
let hoyolabMapLastAreaName: string | null = null;
let hoyolabMapLastAreaMapId: number | null = null;
let hoyolabMapAreaErrorAt = 0;
let hoyolabMapAccount: string | null = null;
let hoyolabMapAccountName: string | null = null;
let hoyolabMapSessionSource: 'manager' | null = null;
/** HoYoLAB 지도 셸/페이지 기본 배경. WebContentsView 기본 흰 배경이 드러나지 않게 맞춘다. */
const HOYOLAB_VIEW_BACKGROUND = '#0f1216';
/** 브라우저 탭 ↔ 앱 지도 창 마커 표시 선택 이벤트 동기화(세션 기준, 오버레이 필터와 별개). */
const hoyolabFilterSyncState = new HoyolabFilterSyncState();
/** 양쪽 이벤트를 순서대로 처리하는 체인(동시 적용 경합 방지). */
let hoyolabFilterSyncChain: Promise<void> = Promise.resolve();
const hoyolabFilterSyncRetryTimers: Record<HoyolabFilterSource, NodeJS.Timeout | undefined> = { manager: undefined, mapWindow: undefined };
const hoyolabFilterSyncRetryAttempts: Record<HoyolabFilterSource, number> = { manager: 0, mapWindow: 0 };
let hoyolabFilterSyncErrorLogAt = 0;

let overlayVisible = false;
let selectedPid: number | null = null;
let selectedWindow: CaptureDiagnostics['selected'] = null;
/** 설정 창이 게임을 가려도 보정을 유지하기 위한 프로세스 생존 확인 캐시. */
let selectedPidAliveCache = { pid: 0, at: 0, alive: false };
let selectionState: CaptureDiagnostics['selection'] = 'none';
let captureTelemetry = emptyCaptureDiagnostics();
let overlayTestUntil = 0;
let overlayTestTimer: NodeJS.Timeout | undefined;
const captureEvents: Array<{at:number;text:string}> = [];
let lastCaptureSummary = '';
let captureRevision=0;
let selectionTimer: NodeJS.Timeout | undefined;
let gameContent = { x: 0, y: 0, width: 1280, height: 720 }; // 데스크톱 DIP 기준 content rect
let gameScale = { x: 1, y: 1 }; // measured capture px per DIP on each axis
let lastCaptureRaster={width:0,height:0};
let gameWindowReady = false;
/** 게임 창이 화면에 보이는가(다른 앱이 활성화돼도 캡처는 계속된다). */
let gameWindowVisible = false;
let gameWindowActive = false;
/** 게임 창이 최소화된 동안에는 그 위에 붙는 HoYoLAB 오버레이 지도도 숨긴다. */
let gameWindowMinimized = false;
/** 최소화·숨김으로 캡처가 멈춘 동안 지도/미니맵 상태를 보존 중인가. */
let gameWindowSuspended = false;
/** 복귀 애니메이션의 비정상 content rect를 무시한 사실을 한 번만 기록. */
let restoreGeometryWaitLogged = false;
/** 복귀 애니메이션 동안 도착한 미니맵 프레임은 옛 앵커에 적용하지 않는다. */
let restoreGeometryPending = false;
let mapOpen = false;
/** 캡처 일시정지/비활성에서 돌아온 직후, 보존한 포즈를 새 세션으로 오인하지 않는 유예. */
let mapResumeGraceUntil = 0;
let mapResumeGraceTimer: NodeJS.Timeout | undefined;
let mapResumeMaskLogged = false;
const MAP_RESUME_GRACE_MS = 3000;
let mapLocated = false;
let gamePanelRect: Exclusion | null = null;
let latestLocation: LocationMessage | null = null;
/** 큰 지도 중심을 플레이어 위치로 저장한 미니맵 앵커. 큰 지도가 열릴 때만 갱신한다. */
let minimapAnchor: MinimapAnchor | null = null;
let minimapAnchorSource: 'player' | 'center' | 'manual' | 'auto' | 'place' | null = null;
let minimapAnchorPending = false;
/** '미니맵 기준 인식 대기'를 화면에 띄우지 않고 로그에 한 번만 남기기 위한 상태. */
let minimapPendingLogged = false;
type MinimapAutoState = 'idle' | 'applied' | 'failed' | 'manual' | 'off';
interface MinimapAutoStatus {
  state: MinimapAutoState;
  scale?: number | null;
  inliers?: number | null;
  score?: number | null;
  reason?: string | null;
  at?: number | null;
}
let minimapAutoStatus: MinimapAutoStatus = { state: 'idle' };
let minimapTrack: MinimapTrack | null = null;
let minimapCircleCapture: MinimapCircle | null = null;
let minimapCircleDip: MinimapCircle | null = null;
/** 미니맵 지형 이동에서 계산한 캐릭터 방향(위쪽=0°, 시계 방향). */
let minimapHeadingVector: { x: number; y: number } | null = null;
let minimapHeadingDeg = 0;
let minimapVisible = false;
let minimapLost = false;
/** 엔진이 보고한 장소 캐시 진단(설정 창 표시용). */
let minimapPlaceStats: MinimapPlaceStats | null = null;
let minimapPlaceStatsSignature = '';
/** 엔진 추적 세션. 캡처 재개 등으로 dx·dy 기준이 0으로 돌아가면 앵커를 재기준화한다. */
let minimapSession = -1;
/** 세션이 먼저 바뀌고 미니맵이 아직 숨겨져 있을 때(지도 닫힘 쿨다운) 재기준화를 보류한다. */
let minimapRebasePending: MinimapTrack | null = null;
/** 게임 창이 가려진 동안 마지막 앵커를 보정용으로 유지하는 만료 시각. */
let minimapHoldUntil = 0;
const MINIMAP_HOLD_MS = 10 * 60 * 1000;
/** 큰 지도가 닫힌 시각. 첫 미니맵 프레임 전에도 직전 포즈를 보여 주기 위한 유예. */
let minimapMapClosedAt = 0;
// 지도 닫힘 직후 엔진의 첫 미니맵 프레임을 기다리는 시간. 엔진 hold(0.75초)와
// 첫 자동 보정 재시도를 덮을 만큼만 유지한다. 더 길게 두면 플레이어가 이미
// 움직였는데도 옛 앵커의 마커를 계속 보여 주어 이동 방향으로 밀려 보인다.
const MINIMAP_CLOSE_GRACE_MS = 2000;
/**
 * 지도가 닫힌 뒤 엔진이 '지도 열기 직전 지형'과 첫 월드 프레임을 비교하는
 * 동안 마커를 숨긴다. 텔레포트였는데 옛 앵커의 마커를 먼저 보여 주지 않기
 * 위해서다. 비교가 끝나면 엔진이 close_verify를 보낸다.
 */
let minimapCloseVerifyPending = false;
let minimapCloseAnchor: MinimapAnchor | null = null;
let minimapCloseTrack: MinimapTrack | null = null;
let minimapCloseScale = 0;
let minimapCloseVerifyTimer: NodeJS.Timeout | undefined;
// 엔진 자동 보정 재시도 예산(0.8초×8)을 덮는 안전망. 보통은 1~2초 안에
// 닫힘 위치 확인 결과가 온다.
const MINIMAP_CLOSE_VERIFY_TIMEOUT_MS = 7500;
let minimapCapturedAt = 0;
interface MinimapSettingsState {
  enabled: boolean;
  auto: boolean;
  dynamicScale: boolean;
  placeCache: boolean;
  scaleByMap: Record<string, number>;
}
let minimapSettingsCache: MinimapSettingsState | null = null;
/** 엔진에 마지막으로 동기화한 앵커 상태(불필요한 5초 스로틀 전송 방지). */
let minimapAnchorSyncAt = 0;
let minimapAnchorSyncSignature = '';
/** 마지막으로 적용한 동적 배율·위치 보정 id. 같은 id는 1회만 적용한다. */
let minimapCorrectionSession = -1;
let minimapCorrectionId = -1;
/**
 * 장소 캐시 적용 직후 엔진 ack가 도착하기 전에 이미 전송된 lost 메시지가
 * 한 번 더 도착할 수 있다. 같은 세션의 짧은 유예 동안은 방금 검증된 앵커를
 * 유지해 마커가 깜빡이지 않게 한다. 유예가 지나면 평소처럼 앵커를 버린다.
 */
let minimapPlaceGraceUntil = 0;
const MINIMAP_PLACE_ACK_GRACE_MS = 500;
let lastFloor: number | null = null; // 수동 선택을 우반 우선
let manualFloor: number | null = null;
let manualMapId: number | null = null; // 수동 지도 선택(오프라인·층 확인 전에도 사용)
let currentMapId: number | null = null;
let engineState = 'idle';
let engineDetail = '';
let engineStarted = false;
let currentSource: 'window' | 'fixture' = 'window';
let windowTitleHint = '';
let fixtureMode = process.argv.includes('--fixture');
const feedbackSelftest=fixtureMode && process.argv.includes('--selftest-feedback');
let startRequested = false;
let currentMarkers: MarkerRow[] = [];
/** 미니맵 모드에서 현재 실제로 그려지는 마커 수(설정 창 진단용). */
let minimapMarkerCount = 0;
/**
 * 미니맵 마커 로스터. 플레이어가 조금 움직여도 마커 좌표를 다시 투영하지 않고
 * 로스터 전체를 평행 이동하기 위한 기준 묶음이다. 로스터는 지도/배율/원/해상도가
 * 바뀌거나 플레이어가 최근접 반경을 벗어날 때만 다시 만든다.
 */
interface MinimapRoster {
  mapId: number;
  floor: number | null;
  scale: number;
  circle: MinimapCircle; // 캡처 px
  circleDip: MinimapCircle; // 오버레이 DIP
  gameScale: { x: number; y: number };
  origin: { x: number; y: number }; // 로스터를 투영한 시점의 atlas 플레이어
  markers: MarkerRow[];
  markerSize: number;
  half: number; // insideMinimapCircle에 넘기는 반경 여유(+1 포함)
  hitHalf: number;
  signature: string;
  builtAt: number;
}
let minimapRoster: MinimapRoster | null = null;
let minimapRosterShift = { x: 0, y: 0 };
/**
 * 플레이어가 이만큼 움직이면 로스터를 현재 위치 기준으로 다시 만든다.
 * 큰 값일수록 전체 목록 재전송이 줄지만 미리 담는 마커가 늘어난다.
 * 미니맵 원 반경(약 100 DIP)의 절반 수준이면 이동 중에도 재구성이 드물다.
 */
const MINIMAP_ROSTER_RECENTER_DIP = 48;
/** 재구성 판정과 실제 프레임 사이의 한두 프레임 이동을 흡수하는 여유. */
const MINIMAP_ROSTER_SLACK_DIP = 8;
function clearMinimapRoster(): void {
  const hadRoster = minimapRoster !== null;
  minimapRoster = null;
  minimapRosterShift = { x: 0, y: 0 };
  minimapMarkerCount = 0;
  // 로스터가 사라진 뒤에도 renderer의 마지막 shift가 남지 않게 0을 보낸다.
  if (hadRoster) broadcast('markers:shift', { x: 0, y: 0 });
}
function minimapKey(m: { map_id: number; point_id: number }): string {
  return `${m.map_id}:${m.point_id}`;
}
/** 마커 중심이 이 반경(DIP) 안이면 완전히 보이는 것으로 취급한다(기존 클리핑 규칙). */
function minimapVisibleLimit(metrics: { radius: number; hitHalf: number }, circleDip: MinimapCircle): number {
  return Math.max(0, circleDip.radius - Math.max(metrics.radius, metrics.hitHalf) - 2);
}
/** 로스터에 담을 반경(DIP). 지금 보이는 한계 + 재구성 여유 + 슬랙. */
function minimapRosterReachDip(metrics: { radius: number; hitHalf: number }, circleDip: MinimapCircle): number {
  return minimapVisibleLimit(metrics, circleDip) + MINIMAP_ROSTER_RECENTER_DIP + MINIMAP_ROSTER_SLACK_DIP;
}
function minimapRosterMatches(
  roster: MinimapRoster,
  pose: MarkerPose,
  scale: number,
  markerSize: number,
  metrics: { radius: number; hitHalf: number },
): boolean {
  const circle = pose.circle;
  const circleDip = minimapCircleDip;
  if (!circle || !circleDip) return false;
  return roster.mapId === pose.mapId
    && roster.floor === pose.floor
    && roster.markerSize === markerSize
    && roster.hitHalf === metrics.hitHalf
    && Math.abs(roster.scale - scale) <= 1e-9
    && Math.abs(roster.circle.x - circle.x) <= 1e-3
    && Math.abs(roster.circle.y - circle.y) <= 1e-3
    && Math.abs(roster.circle.radius - circle.radius) <= 1e-3
    && Math.abs(roster.circleDip.x - circleDip.x) <= 1e-3
    && Math.abs(roster.circleDip.y - circleDip.y) <= 1e-3
    && Math.abs(roster.circleDip.radius - circleDip.radius) <= 1e-3
    && Math.abs(roster.gameScale.x - gameScale.x) <= 1e-9
    && Math.abs(roster.gameScale.y - gameScale.y) <= 1e-9;
}
function minimapRosterMarkerVisible(roster: MinimapRoster, m: MarkerRow, shift = minimapRosterShift): boolean {
  const limit = roster.circleDip.radius - roster.half - 1;
  if (!(limit > 0)) return false;
  const x = m.x + shift.x, y = m.y + shift.y;
  return Math.hypot(x - roster.circleDip.x, y - roster.circleDip.y) <= limit;
}
function refreshMinimapMarkerCount(): void {
  const roster = minimapRoster;
  if (!roster) { minimapMarkerCount = 0; return; }
  let count = 0;
  for (const m of roster.markers) if (minimapRosterMarkerVisible(roster, m)) count += 1;
  minimapMarkerCount = count;
}
/** 커서(오버레이 로컬 DIP)가 현재 미니맵 마커 히트 영역 위인지. */
function minimapCursorOverMarker(local: { x: number; y: number }): boolean {
  const roster = minimapRoster;
  if (!roster) return false;
  const half = roster.hitHalf;
  for (const m of roster.markers) {
    const x = m.x + minimapRosterShift.x, y = m.y + minimapRosterShift.y;
    // renderer가 visibility:hidden으로 숨긴(원 밖) 마커는 클릭 대상이 아니다.
    if (local.x >= x - half && local.x < x + half && local.y >= y - half && local.y < y + half
      && minimapRosterMarkerVisible(roster, m)) return true;
  }
  return false;
}
/** 미니맵 모드에서 클릭 시점의 마커가 실제로 표시/등록되는지 재검증한다. */
function minimapMarkerRegistered(key: string): boolean {
  const roster = minimapRoster;
  if (!roster) return false;
  const m = roster.markers.find((row) => minimapKey(row) === key);
  return Boolean(m && minimapRosterMarkerVisible(roster, m));
}
function markerHitRegistered(key: string): boolean {
  return minimapInputMode() ? minimapMarkerRegistered(key) : registeredMarkerKeys.has(key);
}
let lastMinimapDiagnostic = '';
let lastMinimapMarkerLog = '';
let lastMinimapMarkerLogAt = 0;
let lastBrowserFocus: { mapId: number; x: number; y: number; at: number } | null = null;
/** 게임 지도가 닫힌 뒤 수동 이동에 사용할 마지막 인식 위치(최근 30분). */
let lastFocusPoint: LastFocusPoint | null = null;

/** 물리 버튼 down/up 제스처 라우터 — native sample(수식 키+좌/우 비트) 스트림을 받는다. */
const gestureTracker = new GestureTracker();
/** pending 해석(DOM-first 순서 역전)이 route 정책대로 적용될 수 있게 확인 후 mutation을 실제로 적용한다. */
gestureTracker.resolver = applyResolvedClaim;
/** 미니맵·큰 지도·패널 모두 설정된 조합키(기본 Shift)를 claim 시점에 적용한다.
 *  미니맵 모드에서는 게임 마우스 커서용 Alt 단독과 macOS/Wine 기존 조작인
 *  Command/Windows 단독도 조합키로 인정한다.
 *  클릭 모드에서는 조합키 검사를 건너뛴다(관리자 권한 게임 포커스 중 수식 키 감지가
 *  UIPI로 차단되는 환경의 폴백). */
gestureTracker.chordCheck = (state) => clickMode ? true
  : minimapInputMode() ? isMinimapClickChord(state, overlayChordMask)
  : matchesClickChord(state, overlayChordMask);
/** markers:input 라우팅 로그(selftest 관측 포함) */
const inputRouteLog: Array<ClaimDecision & { at: number; markerKey: string; domEvent: string }> = [];
/** selftest에서 네이티브 커서 위치를 대체한다(실제 커서 이동 없이 수신 전환 검증용). */
let fakeCursor: { x: number; y: number } | null = null;

/** fixture/dry-run 하드 가드: 캡처·원격 동기화 절대 금지. 위반 시 process exit(4). */
const fixtureGuard = new FixtureGuard(process.argv.includes('--fixture'), (what) => {
  try { log(db, 'error', 'guard', `fixture 모드 위반: ${what} — 즉시 종료`); } catch { /* db 미준비 */ }
  exitApp(4);
});

interface MarkerRow {
  map_id: number;
  point_id: number;
  label_id: number;
  x: number; // 오버레이 창 DIP
  y: number;
  collected: boolean;
  favorite: boolean;
  atlas_x?:number; atlas_y?:number;
  /** 게임 아이콘에서만 만든 임시 구조물 마커. DB에 저장하지 않는다. */
  synthetic?: boolean;
}

// ---- 지도 아이콘 보정(계획 6~9) ----
// 표시 레이어만 바꾼다. marker_cache/collected_states/HoYoLAB 데이터는 건드리지 않는다.
const CALIBRATION_ENABLED_KEY = 'map.calibration.enabled';
const CALIBRATION_VERSION = '1';
const CALIBRATION_SNAP_GRACE_MS = 1500;
const CALIBRATION_PERSIST_MIN_MS = 1000;
const CALIBRATION_LOG_MIN_MS = 1000;
const CALIBRATION_MAX_SYNTHETIC = 64;
interface CalibrationSnap { atlas: { x: number; y: number }; at: number; confidence: number }
interface CalibrationSynthetic { atlas: { x: number; y: number }; label_id: number; kind: MapIconKind; at: number }
let snapByPointId = new Map<number, CalibrationSnap>();
let syntheticByKey = new Map<number, CalibrationSynthetic>();
let calibrationField: CalibrationField | null = null;
let calibrationFieldKey = '';
let calibrationFieldStats: { pairs: number; mode: 'affine' | 'idw' | null; coverage: number } | null = null;
let lastCalibrationIcons: { at: number; count: number; kinds: Record<string, number> } | null = null;
let lastCalibrationReject: string | null = null;
let lastCalibrationPersistAt = 0;
let lastCalibrationDetectLogAt = 0;
let lastCalibrationPairLogAt = 0;
let calibrationStampsReady = false;
let calibrationStamps: { atlas: string; points: string } | null = null;
const calibrationErrorLogged = new Set<string>();

function calibrationEnabled(): boolean {
  const stored = persist.getSetting<boolean | null>(CALIBRATION_ENABLED_KEY, null);
  return typeof stored === 'boolean' ? stored : !app.isPackaged;
}

function calibrationScopeKey(mapId: number, floorId: number | null): string {
  return `${mapId}:${floorId ?? -1}`;
}

function clearCalibrationTracking(): void {
  snapByPointId = new Map();
  syntheticByKey = new Map();
}

function clearCalibrationCaches(): void {
  clearCalibrationTracking();
  calibrationField = null;
  calibrationFieldKey = '';
  calibrationFieldStats = null;
}

/** map_regions/points 번들 스탬프를 확인하고, 바뀌었으면 저장된 페어를 한 번 비운다. */
function ensureCalibrationStamps(): void {
  if (calibrationStampsReady) return;
  calibrationStampsReady = true;
  try {
    const regions = JSON.parse(fs.readFileSync(path.join(APP_ROOT, 'engine', 'map_regions.json'), 'utf8')) as { surface_index_stamp?: unknown };
    const atlasStamp = JSON.stringify(regions.surface_index_stamp ?? null);
    const hash = crypto.createHash('sha1');
    for (const mid of [2, 7, 9, 34]) {
      try {
        hash.update(`map${mid}:`);
        hash.update(fs.readFileSync(path.join(APP_ROOT, 'assets', `points_map${mid}.json`)));
      } catch {
        // 번들 일부가 없으면 그 파일만 해시에서 빠진다(개발 트리 진단용).
      }
    }
    const pointsStamp = hash.digest('hex');
    calibrationStamps = { atlas: atlasStamp, points: pointsStamp };
    const storedAtlas = persist.getCalibrationMeta('atlas_stamp');
    const storedPoints = persist.getCalibrationMeta('points_stamp');
    const storedVersion = persist.getCalibrationMeta('calibration_version');
    const hasStored = storedAtlas !== null || storedPoints !== null || storedVersion !== null;
    if (hasStored && (storedAtlas !== atlasStamp || storedPoints !== pointsStamp || storedVersion !== CALIBRATION_VERSION)) {
      const reasons = [
        storedAtlas !== atlasStamp ? 'atlas' : '',
        storedPoints !== pointsStamp ? 'points' : '',
        storedVersion !== CALIBRATION_VERSION ? 'version' : '',
      ].filter(Boolean).join(',');
      persist.clearCalibration();
      clearCalibrationCaches();
      log(db, 'info', 'calibration', `calibration invalidate reason=${reasons || 'stamp'}`);
    }
    persist.setCalibrationMeta('atlas_stamp', atlasStamp);
    persist.setCalibrationMeta('points_stamp', pointsStamp);
    persist.setCalibrationMeta('calibration_version', CALIBRATION_VERSION);
  } catch (error) {
    calibrationErrorOnce('stamps', error);
  }
}

function calibrationErrorOnce(kind: string, error: unknown): void {
  if (calibrationErrorLogged.has(kind)) return;
  calibrationErrorLogged.add(kind);
  try { log(db, 'warn', 'calibration', `calibration ${kind} 실패: ${String(error)}`); } catch { /* db 미준비 */ }
}

/** (map,floor) 스코프의 저장 페어로 필드를 다시 만든다. 매 프레임 DB를 읽지 않는다. */
function rebuildCalibrationField(force = false): void {
  if (currentMapId === null) {
    calibrationField = null;
    calibrationFieldKey = '';
    calibrationFieldStats = null;
    return;
  }
  const key = calibrationScopeKey(currentMapId, lastFloor);
  if (!force && key === calibrationFieldKey) return;
  calibrationFieldKey = key;
  if (!calibrationEnabled()) {
    calibrationField = null;
    calibrationFieldStats = { pairs: 0, mode: null, coverage: 0 };
    return;
  }
  const rows = persist.calibrationPairs(currentMapId, lastFloor);
  calibrationField = buildField(rows.map(row => ({
    hoyolab: { x: row.hoyolab_x, y: row.hoyolab_y },
    game: { x: row.game_x, y: row.game_y },
    confidence: row.confidence,
  })));
  calibrationFieldStats = calibrationField.stats();
  log(db, 'info', 'calibration', `calibration field map=${currentMapId} floor=${lastFloor ?? '-'} pairs=${calibrationFieldStats.pairs} mode=${calibrationFieldStats.mode ?? '-'} coverage=${calibrationFieldStats.coverage.toFixed(2)}`);
}

function calibrationSnapAtlas(pointId: number): { x: number; y: number } | null {
  return snapByPointId.get(pointId)?.atlas ?? null;
}

function expireCalibrationTracking(now: number): void {
  for (const [pointId, entry] of snapByPointId) {
    if (now - entry.at > CALIBRATION_SNAP_GRACE_MS) snapByPointId.delete(pointId);
  }
  for (const [key, entry] of syntheticByKey) {
    if (now - entry.at > CALIBRATION_SNAP_GRACE_MS) syntheticByKey.delete(key);
  }
}

function calibrationStatePayload(): {
  enabled: boolean;
  pairs: number;
  maps: Array<{ mapId: number; floorId: number | null; pairs: number; updatedAt: number }>;
  current: { mapId: number; floorId: number | null; pairs: number; mode: 'affine' | 'idw' | null; coverage: number } | null;
  lastIcons: { at: number; count: number; kinds: Record<string, number> } | null;
  lastReject: string | null;
} {
  const summary = persist.calibrationSummary();
  let current: { mapId: number; floorId: number | null; pairs: number; mode: 'affine' | 'idw' | null; coverage: number } | null = null;
  if (currentMapId !== null) {
    const scope = calibrationScopeKey(currentMapId, lastFloor);
    const stats = calibrationField && calibrationFieldKey === scope
      ? (calibrationFieldStats ?? calibrationField.stats())
      : null;
    current = {
      mapId: currentMapId,
      floorId: lastFloor,
      pairs: persist.calibrationPairs(currentMapId, lastFloor).length,
      mode: stats?.mode ?? null,
      coverage: stats?.coverage ?? 0,
    };
  }
  return {
    enabled: calibrationEnabled(),
    pairs: summary.pairs,
    maps: summary.maps,
    current,
    lastIcons: lastCalibrationIcons,
    lastReject: lastCalibrationReject,
  };
}

function persistCalibrationPairs(pairs: IconPair[], candidates: ReturnType<Persist['markersInBBox']>, mapId: number, floorId: number | null): void {
  const now = Date.now();
  if (!pairs.length || now - lastCalibrationPersistAt < CALIBRATION_PERSIST_MIN_MS) return;
  lastCalibrationPersistAt = now;
  const areaByPoint = new Map(candidates.map(row => [row.point_id, row.area_id]));
  const rows = pairs
    .filter(pair => pair.confidence >= .8 && pair.distance <= 12)
    .map(pair => ({
      map_id: mapId,
      floor_key: floorId ?? -1,
      point_id: pair.pointId,
      area_id: areaByPoint.get(pair.pointId) ?? null,
      kind: pair.kind,
      hoyolab_x: pair.hoyolab.x,
      hoyolab_y: pair.hoyolab.y,
      game_x: pair.game.x,
      game_y: pair.game.y,
      confidence: pair.confidence,
      updated_at: now,
    }));
  if (!rows.length) return;
  persist.upsertCalibrationPairs(rows);
  ensureCalibrationStamps();
  if (calibrationStamps) {
    persist.setCalibrationMeta('atlas_stamp', calibrationStamps.atlas);
    persist.setCalibrationMeta('points_stamp', calibrationStamps.points);
  }
  persist.setCalibrationMeta('calibration_version', CALIBRATION_VERSION);
  persist.setCalibrationMeta('updated_at', String(now));
  // 저장된 페어(현재 화면 밖 포함)로 필드를 다시 만든다.
  rebuildCalibrationField(true);
  if (now - lastCalibrationPairLogAt >= CALIBRATION_LOG_MIN_MS) {
    lastCalibrationPairLogAt = now;
    const detail = rows.slice(0, 20).map(row => ({
      point: row.point_id,
      kind: row.kind,
      dx: Math.round((row.game_x - row.hoyolab_x) * 10) / 10,
      dy: Math.round((row.game_y - row.hoyolab_y) * 10) / 10,
      conf: Math.round(row.confidence * 100) / 100,
    }));
    log(db, 'info', 'calibration', `calibration pair map=${mapId} floor=${floorId ?? '-'} points=${rows.length} kinds=${[...new Set(rows.map(row => row.kind))].join(',')}`, detail);
  }
}

/** 현재 프레임의 아이콘을 HoYoLAB 점과 페어링하고 스냅/synthetic 캐시를 갱신한다. */
function processCalibrationIcons(msg: LocationMessage, mapId: number, floorId: number | null): void {
  if (!mapOpen || !mapLocated || !calibrationEnabled()) return;
  if (msg.inliers < 12 || msg.score < .45 || msg.layer_known === false) return;
  const icons = msg.icons;
  if (!Array.isArray(icons)) return;
  ensureCalibrationStamps();
  const now = Date.now();
  // 만료는 아이콘이 실린 location 프레임에서만 진행한다. 엔진은 지도가 정지해 있으면
  // location을 보내지 않으므로, 렌더러 재페인트(pushMarkers)로 캐시를 늙게 만들면 안 된다.
  expireCalibrationTracking(now);
  if (icons.length === 0) {
    lastCalibrationIcons = { at: now, count: 0, kinds: {} };
    lastCalibrationReject = null;
    return;
  }
  const kinds: Record<string, number> = {};
  for (const icon of icons) kinds[icon.kind] = (kinds[icon.kind] ?? 0) + 1;
  lastCalibrationIcons = { at: now, count: icons.length, kinds };
  if (now - lastCalibrationDetectLogAt >= CALIBRATION_LOG_MIN_MS) {
    lastCalibrationDetectLogAt = now;
    const kindText = Object.entries(kinds).map(([kind, count]) => `${kind}:${count}`).join(',');
    log(db, 'info', 'calibration', `calibration icons map=${mapId} floor=${floorId ?? '-'} count=${icons.length} kinds=${kindText}`);
  }

  const bbox = bboxForPose({ mode: 'map', mapId, floor: floorId, affine: msg.affine }, 0);
  // pushMarkers와 같은 키/bbox를 써서 단일 슬롯 SpatialCache를 공유한다(프레임당 SQL 1회).
  const candidates = candidateCache.get(
    `${persist.profileId}:${mapId}:${floorId}:map`,
    bbox,
    bounds => persist.markersInBBox(mapId, floorId, bounds),
  );
  const pairs = pairIcons(icons, msg.affine, mapId, floorId, candidates);

  for (const pair of pairs) {
    if (pair.confidence < .8) continue;
    // 같은 앵커가 이번 프레임에 HoYoLAB 점과 페어링됐다면 이전 synthetic은 더 이상 필요 없다.
    syntheticByKey.delete(syntheticPointId(pair.kind, pair.game.x, pair.game.y));
    const previous = snapByPointId.get(pair.pointId);
    const atlas = previous && now - previous.at <= CALIBRATION_SNAP_GRACE_MS
      ? {
          x: previous.atlas.x * .7 + pair.game.x * .3,
          y: previous.atlas.y * .7 + pair.game.y * .3,
        }
      : { x: pair.game.x, y: pair.game.y };
    snapByPointId.set(pair.pointId, { atlas, at: now, confidence: pair.confidence });
  }

  const matchedIcons = new Set<string>();
  for (const pair of pairs) {
    matchedIcons.add(`${pair.kind}:${pair.game.x}:${pair.game.y}`);
  }
  const unmatched: CalibrationSynthetic[] = [];
  for (const icon of icons) {
    if (icon.confidence < .8) continue;
    const atlas = calibrationCapturePointAtlas(msg.affine, icon.x, icon.y);
    if (!atlas) continue;
    if (matchedIcons.has(`${icon.kind}:${atlas.x}:${atlas.y}`)) continue;
    const labelId = KIND_LABELS[icon.kind]?.[0];
    if (labelId === undefined) continue;
    unmatched.push({ atlas, label_id: labelId, kind: icon.kind, at: now });
  }
  for (const entry of unmatched) {
    const key = syntheticPointId(entry.kind, entry.atlas.x, entry.atlas.y);
    syntheticByKey.set(key, entry);
  }
  if (syntheticByKey.size > CALIBRATION_MAX_SYNTHETIC) {
    const oldest = [...syntheticByKey.entries()].sort((a, b) => a[1].at - b[1].at);
    for (const [key] of oldest.slice(0, syntheticByKey.size - CALIBRATION_MAX_SYNTHETIC)) syntheticByKey.delete(key);
  }

  const allLowConfidence = icons.every(icon => icon.confidence < .8);
  lastCalibrationReject = allLowConfidence ? 'low_confidence' : pairs.length === 0 ? 'no_match' : null;
  persistCalibrationPairs(pairs, candidates, mapId, floorId);
}

// 입력 정책 상태 (overlay-smoke 이식)
let overlayOcclusions: import('./protocol').RectF[]=[];
let occlusionSignature='';
let inputTargets: Array<{ x: number; y: number; width: number; height: number }> = [];
/** renderer가 publish한 실제 등록 마커 히트타깃(클리핑 통과분) — route 재검증용. */
let registeredMarkerKeys = new Set<string>();
/** 지도/미니맵 모드 전환 시 이전 모드의 히트 rect가 남지 않게 비운다. */
function clearOverlayInputTargets(): void { inputTargets = []; registeredMarkerKeys.clear(); }
let modifierState = 0;
let lastModifierAt = 0;
/** 오버레이 클릭 수신 조합키(기본 Shift). 설정 창에서 변경할 수 있다. */
let overlayChordMask = DEFAULT_CLICK_CHORD;
let receiving = false;
let lastInputBroadcast = '';
let lastHeartbeatWarningAt = 0;
/** 클릭 모드: 조합키·수식 키 모니터와 무관하게 마커/패널 클릭을 받는다.
 *  원신이 관리자 권한으로 실행되면 포커스 중 GetAsyncKeyState가 UIPI로 0을 반환해
 *  조합키 감지가 불가능하다. 이 모드는 OS가 오버레이에 전달한 DOM 클릭을 직접 수용한다. */
let clickMode = false;
/** 클릭 모드 직접 수용에서 같은 press의 중복 적용을 막는다. */
const directPressConsumed = new Set<number>();
/** 게임 프로세스 관리자 권한 여부(입력 진단 표시용). game은 확인 실패 시 null. */
let inputElevation: { self: boolean; game: boolean | null } | null = null;
let elevationCheckedPid: number | null = null;
let minimumLocationCapturedAt=0;
const markerZoomSizer=new MarkerZoomSizer();
let markerZoomScale=1;
let overlayActivationProtection:{ok:boolean;error?:string}={ok:false};
let inputTimer: NodeJS.Timeout | undefined;
let stopModifiers: () => void = () => {};

async function main(): Promise<void> {
  fixtureMode = process.argv.includes('--fixture');
  currentSource = fixtureMode ? 'fixture' : 'window';
  gameWindowReady = fixtureMode;
  db = openDb(userDataDir, APP_ROOT);
  persist = new Persist(db);
  hoyolabFilterSyncState.resetValues(persist.getLabelFilters());
  const savedChord = clickChordFromSetting(persist.getSetting('input.click_chord', DEFAULT_CLICK_CHORD_TEXT));
  overlayChordMask = savedChord.mask;
  if (savedChord.repaired) {
    persist.setSetting('input.click_chord', clickChordLabel(overlayChordMask));
    log(db, 'warn', 'input', `저장된 클릭 조합키가 올바르지 않아 기본값(${DEFAULT_CLICK_CHORD_TEXT})으로 복구했습니다.`);
  }
  clickMode = persist.getSetting<boolean>('input.click_mode', false) === true;
  sync = new HoYoSync(persist, db);
  sync.onStatusChange = (status) => {
    if (status.account_known && status.account) {
      hoyolabMapAccount = status.account;
      hoyolabMapAccountName = status.account_name ?? null;
      hoyolabMapSessionSource = 'manager';
    } else if (!status.account_known) {
      clearHoyolabMapAccountState();
    }
    broadcast('sync:status', status);
    broadcastHoyolabMapState();
  };

  app.setAppUserModelId('app.genshinoverlay.overlay');
  await app.whenReady();
  // 오버레이 GPU 가속 진단: WebGL/Canvas2D 폴백 여부와 가속 기능을 시작 로그에 남긴다.
  try {
    log(db, 'info', 'gpu', `GPU feature status: ${JSON.stringify(app.getGPUFeatureStatus())}`);
  } catch (error) {
    log(db, 'warn', 'gpu', `GPU feature status 조회 실패: ${String(error)}`);
  }

  await allocateEnginePort();
  if (!feedbackSelftest) launchEngineProcess();
  createOverlay();
  createMainWindow();
  createTray();
  await loadAssetsIntoDb();
  ensureCalibrationStamps();
  startInputPolicy();
  registerShortcuts();
  // HoYoLAB 지도 창은 설정 여부와 관계없이 시작 시 숨김 상태로 미리 로딩한다.
  // 사용자가 '지도창 열기'를 누르면 새로 불러오지 않고 바로 보여 준다.
  hoyolabMapExplicitlyOpen = false;
  if (!fixtureMode) {
    try {
      createHoyolabMapWindow();
      log(db, 'info', 'hoyolab-map', '시작 시 지도 창 숨김 상태로 미리 로딩');
    } catch (error) {
      log(db, 'warn', 'hoyolab-map', `시작 시 지도 창 숨김 로딩 실패: ${String(error)}`);
    }
  }
  // 시작 시 in-flight 멈춤 정리
  persist.requeueStaleInflight(60000);
  if (fixtureMode) {
    // fixture/dry-run 통합 모드: 화면 접근 없이 합성 프레임으로 전 경로 검증.
    currentSource = 'fixture';
    startCapture('fixture');
  }
  if (feedbackSelftest) void runCaptureFeedbackSelftest({control:mainWin!,overlay:overlay!,inject:onEngineMessage,exit:exitApp});
  if (fixtureMode && process.argv.includes('--selftest')) startSelftest();
  if (fixtureMode && process.argv.includes('--selftest-input')) startInputSelftest();
  if (fixtureMode && process.argv.includes('--selftest-restore')) startRestoreCheck();
  if (fixtureMode && process.argv.some(a=>['--selftest-profiles','--selftest-profiles-restore'].includes(a))) {
    void runProfileSelftest({control:mainWin!,overlay:overlay!,owner:()=>persist,lookup:id=>new Persist(db,id),dir:userDataDir,restore:process.argv.includes('--selftest-profiles-restore'),finish:code=>exitApp(code)});
  }
  if (process.platform === 'darwin') app.dock?.hide();

  app.on('second-instance', () => {
    createMainWindow();
  });
  app.on('activate', () => {
    if(shouldRaiseSettingsOnActivation(startRequested,overlayVisible))createMainWindow();
  });
}

app.whenReady().then(() => primaryInstance ? main().catch((e) => { console.error('main failed', e); exitApp(1); }) : undefined);

let shuttingDown = false;
function cleanup(): void {
  if (shuttingDown) return;
  shuttingDown = true;
  if (inputTimer) clearInterval(inputTimer);
  if (selectionTimer) clearTimeout(selectionTimer);
  if(previewMonitor)clearInterval(previewMonitor);
  if (overlayTestTimer) clearTimeout(overlayTestTimer);
  stopHoyolabMapTracking();
  for (const timer of Object.values(hoyolabFilterSyncRetryTimers)) {
    if (timer) clearTimeout(timer);
  }
  if (hoyolabMapBoundsTimer) clearTimeout(hoyolabMapBoundsTimer);
  if (hoyolabMapInteractionTimer) clearTimeout(hoyolabMapInteractionTimer);
  if (hoyolabMapPendingMarkedTimer) clearTimeout(hoyolabMapPendingMarkedTimer);
  hoyolabMapPendingMarked.clear();
  for (const waiter of hoyolabManagerReadyWaiters) {
    clearTimeout(waiter.timer);
    waiter.resolve(false);
  }
  hoyolabManagerReadyWaiters.clear();
  if (hoyolabMapWin && !hoyolabMapWin.isDestroyed()) { try { hoyolabMapWin.destroy(); } catch { /* already gone */ } }
  if (hoyolabManagerShell && !hoyolabManagerShell.isDestroyed()) { try { hoyolabManagerShell.destroy(); } catch { /* already gone */ } }
  if (hoyolabView && !hoyolabView.webContents.isDestroyed()) { try { hoyolabView.webContents.close(); } catch { /* already gone */ } }
  try { stopModifiers(); } catch { /* already stopped */ }
  globalShortcut.unregisterAll();
  if (engineHandleRef) stopEngine(engineHandleRef);
}
function exitApp(code: number): void { cleanup(); app.exit(code); }
app.on('before-quit', cleanup);
app.on('will-quit', cleanup);
if (fixtureMode) {
  const fail = (error: unknown): void => { console.error('FIXTURE_UNCAUGHT',error); exitApp(9); };
  process.on('uncaughtException',fail);
  process.on('unhandledRejection',fail);
}
// app.exit() used by bounded fixture checks skips will-quit. Never orphan the
// engine (especially a future live capture process) on this path.
process.on('exit', () => { try { engineHandleRef?.child.kill(); } catch { /* already gone */ } });

function updateCheckPayload(current: string, info: ReleaseInfo | null, error: string | null) {
  return {
    ok: !error,
    current,
    latest: info ? {
      tag: info.tag,
      version: info.version,
      name: info.name,
      notes: info.notes,
      url: info.url,
      publishedAt: info.publishedAt,
      asset: info.asset ? { name: info.asset.name, size: info.asset.size, hasDigest: info.asset.sha256 !== null } : null,
    } : null,
    updateAvailable: info ? isUpdateAvailable(current, info.version) : false,
    downloaded: !!info && downloadedUpdate?.info.tag === info.tag,
    error: error ?? undefined,
  };
}

async function checkForUpdate(force: boolean) {
  const current = app.getVersion();
  if (!force && updateCache && Date.now() - updateCache.at < UPDATE_CHECK_TTL_MS) {
    return updateCheckPayload(current, updateCache.info, null);
  }
  try {
    const info = await fetchLatestRelease();
    updateCache = { at: Date.now(), info };
    if (downloadedUpdate && downloadedUpdate.info.tag !== info.tag) {
      downloadedUpdate = null;
      updateDownload = { phase: 'idle', receivedBytes: 0, totalBytes: 0, path: '', error: '' };
    }
    log(db, 'info', 'update', `최신 릴리즈 확인: ${info.tag} (현재 ${current})`);
    return updateCheckPayload(current, info, null);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log(db, 'warn', 'update', `업데이트 확인 실패: ${message}`);
    return updateCheckPayload(current, updateCache?.info ?? null, message);
  }
}

function startUpdateDownload(): { ok: boolean; error?: string } {
  if (updateDownload.phase === 'downloading') return { ok: true };
  const info = updateCache?.info;
  const asset = info?.asset;
  if (!info || !asset) return { ok: false, error: '다운로드할 업데이트 자산이 없습니다. 먼저 최신 버전을 확인해 주세요.' };
  const dest = path.join(app.getPath('downloads'), path.basename(asset.name));
  updateAbort = new AbortController();
  updateDownload = { phase: 'downloading', receivedBytes: 0, totalBytes: asset.size, path: dest, error: '' };
  downloadedUpdate = null;
  log(db, 'info', 'update', `업데이트 다운로드 시작: ${asset.name}`);
  void downloadReleaseAsset({
    asset,
    destPath: dest,
    signal: updateAbort.signal,
    onProgress: (p) => {
      updateDownload.receivedBytes = p.receivedBytes;
      if (p.totalBytes > 0) updateDownload.totalBytes = p.totalBytes;
    },
  }).then((r) => {
    downloadedUpdate = { info, path: r.path };
    updateDownload = { phase: 'downloaded', receivedBytes: r.bytes, totalBytes: r.bytes, path: r.path, error: '' };
    log(db, 'info', 'update', `업데이트 다운로드 완료·검증 통과: ${r.path}`);
  }).catch((error) => {
    const aborted = (error as { name?: string })?.name === 'AbortError';
    updateDownload = { phase: aborted ? 'idle' : 'error', receivedBytes: 0, totalBytes: asset.size, path: '', error: aborted ? '' : (error instanceof Error ? error.message : String(error)) };
    log(db, aborted ? 'info' : 'warn', 'update', aborted ? '업데이트 다운로드 취소' : `업데이트 다운로드 실패: ${String(error)}`);
  }).finally(() => { updateAbort = null; });
  return { ok: true };
}

async function applyDownloadedUpdate(): Promise<{ ok: boolean; error?: string }> {
  const dl = downloadedUpdate;
  if (!dl) return { ok: false, error: '먼저 업데이트를 다운로드해 주세요.' };
  const updatesDir = path.join(userDataDir, 'updates');
  let child: ReturnType<typeof spawn> | null = null;
  try {
    fs.mkdirSync(updatesDir, { recursive: true });
    if (process.platform === 'win32') {
      const scriptPath = path.join(updatesDir, 'apply-update.ps1');
      const logPath = path.join(updatesDir, 'apply-update.log');
      fs.writeFileSync(scriptPath, buildWindowsApplyScript({
        pid: process.pid,
        zipPath: dl.path,
        appDir: path.dirname(process.execPath),
        exeName: path.basename(process.execPath),
        stagingDir: path.join(updatesDir, 'staging'),
        logPath,
      }), 'utf8');
      const logFd = fs.openSync(logPath, 'a');
      try {
        child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath], {
          detached: true,
          stdio: ['ignore', logFd, logFd],
          windowsHide: true,
        });
      } finally {
        fs.closeSync(logFd);
      }
    } else if (process.platform === 'darwin') {
      if (!dl.path.toLowerCase().endsWith('.zip')) return { ok: false, error: '자동 적용은 zip 자산만 지원합니다. 다운로드 폴더의 파일을 이용해 직접 교체해 주세요.' };
      if (process.execPath.includes('/AppTranslocation/')) return { ok: false, error: 'macOS가 앱을 임시 위치에서 실행 중이라 자동 적용할 수 없습니다. 다운로드 폴더의 파일을 이용해 직접 교체해 주세요.' };
      const bundle = macAppBundlePath(process.execPath);
      if (!bundle) return { ok: false, error: '실행 파일 위치에서 앱 번들을 찾지 못했습니다.' };
      const scriptPath = path.join(updatesDir, 'apply-update.sh');
      fs.writeFileSync(scriptPath, buildMacApplyScript({
        pid: process.pid,
        zipPath: dl.path,
        appBundlePath: bundle,
        stagingDir: path.join(updatesDir, 'staging'),
      }), 'utf8');
      fs.chmodSync(scriptPath, 0o755);
      child = spawn('/bin/sh', [scriptPath], { detached: true, stdio: 'ignore' });
    } else {
      return { ok: false, error: '이 플랫폼에서는 자동 적용을 지원하지 않습니다.' };
    }
  } catch (error) {
    return { ok: false, error: `적용 준비 실패: ${error instanceof Error ? error.message : String(error)}` };
  }
  const spawnError = await new Promise<Error | null>((resolve) => {
    let settled = false;
    const finish = (error: Error | null): void => {
      if (settled) return;
      settled = true;
      resolve(error);
    };
    child!.once('error', (error) => finish(error));
    child!.once('spawn', () => finish(null));
    setTimeout(() => finish(null), 2000);
  });
  if (spawnError) {
    log(db, 'error', 'update', `업데이트 적용 스크립트 실행 실패: ${String(spawnError)}`);
    return { ok: false, error: `업데이트 적용 스크립트를 실행하지 못했습니다: ${spawnError.message}` };
  }
  child.unref();
  log(db, 'info', 'update', `업데이트 적용 시작 (${dl.info.tag}) — 앱을 종료합니다.`);
  // 스크립트가 프로세스 종료를 기다리므로, IPC 응답이 나간 뒤 종료한다.
  setTimeout(() => exitApp(0), 500);
  return { ok: true };
}

function updateSenderDenied(sender: unknown): boolean {
  return !!sender && !!mainWin && sender !== mainWin.webContents;
}

async function allocateEnginePort(): Promise<void> {
  await new Promise<void>((resolve) => {
    const srv = require('node:net').createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address() as { port: number };
      wsPort = addr.port;
      wsToken = crypto.randomBytes(32).toString('hex');
      log(db, 'info', 'ws', `엔진 루프백 포트 예약: ${wsPort}`);
      srv.close(() => resolve());
    });
  });
}

// ==================== Python 엔진 ====================

function launchEngineProcess(): void {
  if (wsPort === 0) {
    setTimeout(() => launchEngineProcess(), 50);
    return;
  }
  // 패키징 빌드는 extraResources의 embeddable Python을 우선 사용한다.
  const venvPy = findVenvPython(REPO_ROOT, app.isPackaged ? process.resourcesPath : undefined);
  if (!venvPy) {
    log(db, 'error', 'engine', '프로젝트 .venv Python을 찾을 수 없다. 개발 설치 문서를 참고하라.');
    engineState = 'failed';
    engineDetail = '프로젝트 .venv Python 미발견';
    broadcast('engine:status', { state: engineState, detail: engineDetail, fps: 0 });
    return;
  }
  const engineEntry = path.join(APP_ROOT, 'engine', 'engine_main.py');
  if (!exists(engineEntry)) {
    log(db, 'error', 'engine', `엔진 진입점 없음: ${engineEntry}`);
    engineState = 'failed';
    engineDetail = '엔진 진입점 없음';
    return;
  }
  const engineCmd: EngineCommand = { v: PROTOCOL_VERSION, type: 'app.configure', config: currentEngineConfig() as EngineCommand extends { config: infer C } ? C : never };
  const handle = spawnEngineProcess(
    {
      wsPort,
      token: wsToken,
      venvPython: venvPy,
      engineEntry,
      engineDir: path.join(APP_ROOT, 'engine'),
      fixtureMode,
      logFile: path.join(userDataDir, 'engine.log'),
    },
    engineCmd,
    onEngineMessage,
    (level, m) => log(db, level, 'engine', m),
    (code) => {
      log(db, 'warn', 'engine', `엔진 종료 code=${code}`);
      engineState = 'failed';
      engineDetail = `엔진 프로세스 종료 code=${code}`;
      broadcast('engine:status', { state: engineState, detail: engineDetail, fps: 0 });
      engineHandleRef = null;
      gameWindowReady = false;
      gameWindowVisible = false;
      gameWindowActive = false;
      gameWindowMinimized = false;
      hideOverlay();
      clearLocation('엔진 종료');
      resetMinimapState();
    },
  );
  engineHandleRef = handle;
  engineStarted = true;
}

function exists(p: string): boolean {
  try { fs.accessSync(p); return true; } catch { return false; }
}

function currentEngineConfig() {
  return {
    template_dir: resolveDataPath('templates'),
    index_paths: {
      map: resolveDataPath('data/map_index.npz'),
      floors: resolveDataPath('data/floor_index.npz'),
      floors_json: resolveDataPath('data/floors.json'),
    },
    atlas_path: resolveDataPath('teyvat_full_map.png'),
    capture_source: currentSource,
    // fixture(셀프테스트 합성 프레임 재생)는 기존 30fps 케이던스를 유지하고 실사용 window만 10fps.
    fps: currentSource === 'fixture' ? 30 : 10,
    settle_ms:20,
    fixture_dir: path.join(APP_ROOT, 'fixtures'),
    fixture_manifest: path.join(APP_ROOT, 'fixtures', process.argv.some(a => ['--selftest-input','--selftest-profiles','--selftest-profiles-restore'].includes(a)) ? 'input-manifest.json' : 'manifest.json'),
    window_hint: windowTitleHint,
    capture_excludes_overlay: process.platform === 'win32',
    // 지도 아이콘 보정이 꺼져 있으면 엔진도 검출을 돌리지 않는다(설정 토글과 동기화).
    map_icons_enabled: calibrationEnabled(),
    minimap_place_cache: minimapSettings().placeCache,
    minimap_place_dir: path.join(userDataDir, 'minimap-places'),
    map_regions_path: path.join(APP_ROOT, 'engine', 'map_regions.json'),
    // 0.72는 월드 HUD의 닫기·기어 아이콘 부분 일치(실측 0.72~0.782)까지
    // 지도 열림으로 확정해, 캐릭터 이동 중 마커가 반복해서 숨겨졌다.
    // 실제 지도 열림은 0.80 이상(1920px 실측 0.85~0.87)이므로 0.79로 올린다.
    tracker: { open_frames: 4, close_frames: 5, open_score: 0.79, close_score: 0.72, max_fps_when_idle: 4 },
  };
}

function resolveDataPath(rel: string): string {
  // 패키징: Python(cv2)이 직접 읽어야 하므로 extraResources로 asar 밖에 둔 game-data를 쓴다.
  // 개발: app/game-data.
  const packaged = process.resourcesPath ? path.join(process.resourcesPath, 'game-data', rel) : '';
  return packaged && exists(packaged) ? packaged : path.join(APP_ROOT, 'game-data', rel);
}

function onEngineMessage(msg: EngineMessage): void {
  switch (msg.type) {
    case 'engine.hello':
      captureTelemetry.engineReady = true;
      log(db, 'info', 'engine', `엔진 READY; cockpit=${msg.engine} py=${msg.python} cv2=${msg.cv2} numpy=${msg.numpy}`);
      // 재연결/재시작 후 엔진이 현재 앵커·캐시 사용 상태를 알 수 있게 한다.
      notifyEngineMinimapAnchor(null, true);
      notifyEngineMinimapSelfCheck(hoyolabMapOpen());
      break;
    case 'engine.status':
      engineState = msg.state;
      engineDetail = msg.detail;
      if(msg.match_count!==undefined)trackingPerformance={...trackingPerformance,match_count:msg.match_count,settled:msg.detail==='지도 정지 · 기존 마커 유지'};
      captureTelemetry = {...captureTelemetry,frames:msg.frame_count ?? captureTelemetry.frames,lastFrameAt:msg.last_frame_at ?? captureTelemetry.lastFrameAt,width:msg.frame_width ?? captureTelemetry.width,height:msg.frame_height ?? captureTelemetry.height,score:msg.detection_score ?? captureTelemetry.score};
      if (selectionState === 'pending' && (msg.state === 'primary_ok' || msg.state === 'failed')) {
        selectionState = msg.state === 'primary_ok' ? 'confirmed' : 'failed';
        if (selectionTimer) clearTimeout(selectionTimer);
      }
      if (msg.minimap_place) {
        const signature = JSON.stringify(msg.minimap_place);
        if (signature !== minimapPlaceStatsSignature) {
          minimapPlaceStatsSignature = signature;
          minimapPlaceStats = msg.minimap_place;
          broadcastMinimapState();
        }
      }
      broadcast('engine:status', { state: engineState, detail: engineDetail, fps: msg.fps });
      break;
    case 'engine.error':
      if(selectionState==='pending'){selectionState='failed';if(selectionTimer)clearTimeout(selectionTimer);}
      engineState = 'failed';
      engineDetail = `${msg.scope}: ${msg.message}`;
      gameWindowReady = false;
      gameWindowVisible = false;
      gameWindowActive = false;
      gameWindowMinimized = false;
      hideOverlay();
      clearLocation(engineDetail);
      resetMinimapState();
      log(db, 'error', 'engine', engineDetail, msg.circumstance);
      broadcast('engine:status', { state: engineState, detail: engineDetail, fps: 0 });
      break;
    case 'engine.detection': handleDetection(msg as DetectionMessage); break;
    case 'engine.location': handleLocation(msg as LocationMessage); break;
    case 'engine.minimap': handleMinimap(msg as MinimapMessage); break;
    case 'engine.minimap.place': handleMinimapPlace(msg as MinimapPlaceMessage); break;
    case 'engine.game_window': handleGameWindow(msg as GameWindowMessage); break;
    case 'engine.game_windows':
      gameWindowsService.setList(
        msg.windows.map((w) => ({
          title: w.title,
          process_name: w.process_name,
          pid: w.pid,
          window_id: w.window_id,
          coordinate_space: w.coordinate_space,
          active: w.active,
          visible: w.visible,
          minimized: w.minimized,
          content_rect: w.content_rect ? { ...w.content_rect } : null,
        })),
      );
      broadcast('game:windows', gameWindowsService.list());
      if(previewsEnabled && !startRequested && msg.windows.some(w=>w.active && w.visible && !w.minimized))void windowThumbnails.get(gameWindowsService.list()).catch(()=>{});
      break;
  }
  publishCaptureDiagnostics();
}

function clearLocation(reason: string): void {
  rosterSignature='';
  clearMinimapRoster();
  clearCalibrationCaches();
  mapLocated = false;
  latestLocation = null;
  currentMarkers = [];
  minimapMarkerCount = 0;
  currentMapId = null;
  lastFloor = null;
  lastBrowserFocus = null;
  broadcast('markers:set', []);
  broadcast('engine:location', { located: false, reason });
  broadcastCountsState();
}

function minimapSettings(): MinimapSettingsState {
  if (!minimapSettingsCache) {
    const raw = persist.getSetting<{ enabled?: boolean; auto?: boolean; dynamicScale?: boolean; placeCache?: boolean; scaleByMap?: Record<string, unknown> }>('minimap', { enabled: true, auto: true, scaleByMap: {} });
    const scaleByMap: Record<string, number> = {};
    for (const [key, value] of Object.entries(raw?.scaleByMap ?? {})) {
      // 1920px 기준 저장값이므로 4K 캡처에서는 실제 배율의 2배까지 나올 수 있다.
      if (Number.isFinite(value) && Number(value) > .05 && Number(value) <= 32) scaleByMap[key] = Number(value);
    }
    minimapSettingsCache = {
      enabled: raw?.enabled !== false,
      auto: raw?.auto !== false,
      dynamicScale: raw?.dynamicScale !== false,
      // Phase 1은 개발 빌드에서만 기본 활성화하고, 패키지 빌드는 opt-in이다.
      placeCache: typeof raw?.placeCache === 'boolean' ? raw.placeCache : !app.isPackaged,
      scaleByMap,
    };
  }
  return minimapSettingsCache;
}

function saveMinimapSettings(next: MinimapSettingsState): void {
  minimapSettingsCache = next;
  persist.setSetting('minimap', next);
}

/** 보정 배율이 기준으로 삼는 현재 캡처(물리) 폭. */
function minimapCaptureWidth(): number {
  if (lastCaptureRaster.width > 0) return lastCaptureRaster.width;
  // 기본 gameContent(1280×720)를 실제 캡처 폭으로 오인하지 않는다.
  if (gameWindowVisible || gameWindowReady) {
    const width = Math.round(gameContent.width * gameScale.x);
    if (Number.isFinite(width) && width > 0) return width;
  }
  return 1920;
}

function minimapScaleFor(mapId: number | null | undefined, floor?: number | null): number {
  if (mapId === null || mapId === undefined) return 1;
  const stored = minimapStoredScale(minimapSettings().scaleByMap, mapId, floor ?? null);
  if (stored === null) return 1;
  // scaleByMap은 1920px 캡처 기준으로 저장된다. 게임 창/해상도가 달라지면
  // 현재 캡처 폭에 맞춰 환산해야 마커가 같은 지형에 투영된다.
  return minimapScaleFromReference(stored, minimapCaptureWidth()) ?? stored;
}

/** 현재 앵커·추적에서 엔진에 알릴 플레이어 atlas 좌표를 계산한다. */
function minimapPlayerForSync(): { x: number; y: number } | null {
  if (!minimapAnchor) return null;
  const track = minimapTrack ?? { dx: 0, dy: 0 };
  return playerFromMinimapTrack(minimapAnchor, track, minimapScaleFor(minimapAnchor.mapId, minimapAnchor.floor));
}

/**
 * 앵커/배율/캐시 사용 상태를 엔진에 동기화한다. Phase 1에서는 엔진이
 * anchored/enabled만 사용하지만, x/y/scale은 Phase 2의 추적 중 캐시 쓰기와
 * 앵커 ack 경로를 위해 미리 보낸다. 정상 추적 중 반복 전송은 5초로 제한한다.
 */
function notifyEngineMinimapAnchor(
  source: MinimapAnchorCommand['source'] | null = minimapAnchorSource,
  force = false,
): void {
  const client = engineHandleRef?.client;
  if (!client || !persist) return;
  const settings = minimapSettings();
  const player = minimapPlayerForSync();
  const anchored = Boolean(minimapAnchor && player);
  const mapId = minimapAnchor?.mapId ?? currentMapId ?? manualMapId ?? null;
  const floor = minimapAnchor ? minimapAnchor.floor ?? null : (mapOpen ? lastFloor : null);
  const scale = anchored ? minimapScaleFor(mapId, floor) : undefined;
  // 자동 보정/장소 캐시 배율이거나 지도별 저장값이 있으면 엔진이 추적 경로를
  // 키프레임으로 저장해도 되는 배율이다. 저장값 없는 기본 1.0은 절대 배율이
  // 아니므로 경로 저장에 쓰지 않는다.
  const scaleVerified = Boolean(anchored) && minimapScaleVerified(
    minimapAnchorSource, settings.scaleByMap,
    minimapAnchor?.mapId ?? null, minimapAnchor?.floor ?? floor,
  );
  const signature = JSON.stringify([
    settings.placeCache, anchored, mapId, floor,
    player?.x ?? null, player?.y ?? null, scale ?? null,
    scaleVerified, source ?? null, minimapLost,
  ]);
  const now = Date.now();
  if (!force && signature === minimapAnchorSyncSignature && now - minimapAnchorSyncAt < 5000) return;
  minimapAnchorSyncAt = now;
  minimapAnchorSyncSignature = signature;
  const snapshot: Omit<MinimapAnchorCommand, 'v' | 'type'> = {
    anchored,
    enabled: settings.placeCache,
    map_id: mapId,
    floor_id: floor ?? null,
  };
  if (anchored && player) {
    snapshot.x = player.x;
    snapshot.y = player.y;
    snapshot.scale = scale;
    snapshot.scale_verified = scaleVerified;
  }
  if (source) snapshot.source = source;
  client.setMinimapAnchor(snapshot);
}

/** 지도창이 열려 있는 동안 미니맵→atlas 위치 대조(5초 간격)를 켜고 끈다. */
function notifyEngineMinimapSelfCheck(enabled: boolean): void {
  engineHandleRef?.client.setMinimapSelfCheck(enabled, 5);
}

/** 캡처(px) → atlas affine으로 임의 화면 점의 atlas 좌표를 구한다. */
function capturePointAtlas(affine: [number, number, number, number, number, number], px: number, py: number): { x: number; y: number } | null {
  if (![px, py].every(Number.isFinite)) return null;
  const [a00, a01, tx, a10, a11, ty] = affine;
  const x = a00 * px + a01 * py + tx;
  const y = a10 * px + a11 * py + ty;
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

/** atlas→캡처 affine에서 현재 화면 중심의 atlas 좌표를 구한다. */
function captureCenterAtlas(affine: [number, number, number, number, number, number]): { x: number; y: number } | null {
  return capturePointAtlas(affine, gameContent.width * gameScale.x / 2, gameContent.height * gameScale.y / 2);
}

function settingsWindowFocused(): boolean {
  return Boolean(mainWin && !mainWin.isDestroyed() && mainWin.isVisible() && mainWin.isFocused());
}

/** 선택한 게임 프로세스가 아직 살아 있는지(창이 다른 Space로 가려져도 보정 유지). */
function selectedGameProcessAlive(): boolean {
  const pid = selectedWindow?.pid;
  if (!Number.isSafeInteger(pid) || !pid || pid <= 0) return false;
  const now = Date.now();
  if (selectedPidAliveCache.pid === pid && now - selectedPidAliveCache.at < 2000) return selectedPidAliveCache.alive;
  let alive = false;
  try {
    process.kill(pid, 0);
    alive = true;
  } catch (e) {
    // EPERM도 프로세스가 존재한다는 뜻이다.
    alive = (e as NodeJS.ErrnoException).code === 'EPERM';
  }
  selectedPidAliveCache = { pid, at: now, alive };
  return alive;
}

/** 지도 닫힘 지형 확인 대기 상태와 그 기준 앵커를 버린다. */
function clearMinimapCloseVerify(): void {
  minimapCloseVerifyPending = false;
  minimapCloseAnchor = null;
  minimapCloseTrack = null;
  minimapCloseScale = 0;
  if (minimapCloseVerifyTimer) {
    clearTimeout(minimapCloseVerifyTimer);
    minimapCloseVerifyTimer = undefined;
  }
}

/**
 * 지도가 닫힌 순간의 앵커를 보관하고, 엔진의 지형 비교가 끝날 때까지
 * 미니맵 마커를 숨긴다. 텔레포트 직후 옛 위치의 마커가 먼저 보이지 않게 한다.
 */
function armMinimapCloseVerify(): void {
  minimapCloseVerifyPending = true;
  minimapCloseAnchor = minimapAnchor ? { ...minimapAnchor } : null;
  minimapCloseTrack = minimapTrack ? { ...minimapTrack } : null;
  minimapCloseScale = minimapAnchor ? minimapScaleFor(minimapAnchor.mapId, minimapAnchor.floor) : 0;
  if (minimapCloseVerifyTimer) clearTimeout(minimapCloseVerifyTimer);
  minimapCloseVerifyTimer = setTimeout(() => {
    minimapCloseVerifyTimer = undefined;
    if (!minimapCloseVerifyPending) return;
    // 검증 결과 없이 옛 앵커를 표시하면 텔레포트 후 잘못된 위치가 남는다.
    // 새 앵커(자동 보정/지도 재개방)가 올 때까지 숨긴다.
    minimapCloseVerifyPending = false;
    minimapAnchor = null;
    minimapAnchorSource = null;
    minimapTrack = null;
    minimapRebasePending = null;
    minimapHoldUntil = 0;
    log(db, 'info', 'minimap', '지도 닫힘 지형 확인 시간 초과 · 앵커 폐기');
    broadcastMinimapState();
    if (!mapOpen) {
      minimapLost = false;
      hideOverlay();
      clearMinimapRoster();
      clearOverlayInputTargets();
      currentMarkers = [];
      rosterSignature = '';
      broadcast('markers:set', []);
      broadcast('engine:location', { located: false, reason: '지도 닫힘 위치 확인 실패 · 지도 재개방 필요' });
    }
  }, MINIMAP_CLOSE_VERIFY_TIMEOUT_MS);
}

/** 설정 창에서 배율을 맞추는 동안에는 게임 창이 비활성·가려져도 마지막 앵커/포즈를 유지한다. */
function minimapPoseAvailable(): boolean {
  // 지도 닫힘 직후 쿨다운(visible=false)에는 엔진의 첫 미니맵 프레임이 아직
  // 없지만, 지도가 열린 동안 플레이어는 이동하지 않았으므로 직전 포즈가 유효하다.
  const recentClose = minimapMapClosedAt > 0 && Date.now() - minimapMapClosedAt < MINIMAP_CLOSE_GRACE_MS;
  return minimapAnchor !== null && (minimapVisible || recentClose) && !minimapLost &&
    minimapCircleDip !== null && minimapTrack !== null;
}

function minimapCalibrationHold(): boolean {
  return !mapOpen && settingsWindowFocused() && selectedGameProcessAlive() && startRequested &&
    (minimapHoldUntil === 0 || Date.now() < minimapHoldUntil) &&
    minimapSettings().enabled && minimapPoseAvailable();
}

function minimapDataActive(): boolean {
  // 지도 닫힘 지형 확인이 끝나기 전에는 옛 앵커의 마커를 표시하지 않는다.
  if (minimapCloseVerifyPending) return false;
  const base = startRequested && !mapOpen && minimapSettings().enabled && minimapPoseAvailable();
  // 정상 게임 창이 활성일 때, 또는 설정 창에서 보정하는 동안(게임 창이 가려져도).
  return base && (gameWindowReady || minimapCalibrationHold());
}

function minimapInputMode(): boolean {
  // 배율 보정을 위해 설정 창이 활성화된 동안에는 마커를 보여 주기만 하고,
  // 게임으로 돌아간 뒤에만 Command+클릭 입력을 받는다.
  return gameWindowActive && minimapDataActive() && overlayVisible;
}

function armMapResumeGrace(): void {
  mapResumeGraceUntil = Date.now() + MAP_RESUME_GRACE_MS;
  mapResumeMaskLogged = false;
  if (mapResumeGraceTimer) clearTimeout(mapResumeGraceTimer);
  mapResumeGraceTimer = setTimeout(() => {
    mapResumeGraceTimer = undefined;
    // 유예가 끝나면 재인식이 끝났는지에 따라 대기 배너 표시를 갱신한다.
    broadcastMinimapState();
  }, MAP_RESUME_GRACE_MS + 25);
}

function disarmMapResumeGrace(): void {
  mapResumeGraceUntil = 0;
  mapResumeMaskLogged = false;
  if (mapResumeGraceTimer) {
    clearTimeout(mapResumeGraceTimer);
    mapResumeGraceTimer = undefined;
  }
}

function minimapStatePayload(): Record<string, unknown> {
  const mapId = minimapAnchor?.mapId ?? currentMapId ?? manualMapId ?? null;
  const floor = minimapAnchor ? minimapAnchor.floor ?? null : (mapOpen ? lastFloor : null);
  return {
    enabled: minimapSettings().enabled,
    auto: minimapSettings().auto,
    dynamicScale: minimapSettings().dynamicScale,
    placeCache: minimapSettings().placeCache,
    place_cache: minimapPlaceStats,
    calibration: minimapAutoStatus,
    active: minimapDataActive(),
    anchored: minimapAnchor !== null,
    anchor_map_id: minimapAnchor?.mapId ?? null,
    anchor_floor: minimapAnchor?.floor ?? null,
    anchor_source: minimapAnchorSource,
    visible: minimapVisible,
    lost: minimapLost,
    tracking: minimapDataActive(),
    circle: minimapCircleDip,
    scale: minimapScaleFor(mapId, floor),
    dx: minimapTrack?.dx ?? 0,
    dy: minimapTrack?.dy ?? 0,
    visible_markers: minimapMarkerCount,
    calibrating: minimapCalibrationHold(),
    pending: mapOpen && minimapAnchorPending && Date.now() >= mapResumeGraceUntil,
    captured_at: minimapCapturedAt,
  };
}

function broadcastMinimapState(): void {
  const payload = minimapStatePayload();
  broadcast('minimap:state', payload);
  if (!payload.pending) {
    minimapPendingLogged = false;
    return;
  }
  if (minimapPendingLogged) return;
  minimapPendingLogged = true;
  // 예전에는 오버레이에 '미니맵 기준 인식 중' 안내를 띄웠다. 화면을 가리지
  // 않도록 표시는 없애고, 같은 상태를 진단 로그에만 남긴다.
  logMinimapDiagnostic('map-anchor-pending');
}

function logMinimapDiagnostic(reason: string): void {
  const p = minimapStatePayload();
  const sig = JSON.stringify([reason, p.active, p.anchored, p.anchor_map_id, p.anchor_floor, p.visible, p.lost, p.calibrating, p.visible_markers, p.scale, p.anchor_source, p.calibration, p.pending]);
  if (sig === lastMinimapDiagnostic) return;
  lastMinimapDiagnostic = sig;
  log(db, 'info', 'minimap', `${reason} active=${p.active} anchored=${p.anchored} map=${p.anchor_map_id ?? '-'} floor=${p.anchor_floor ?? '-'} anchor=${minimapAnchor ? `${Math.round(minimapAnchor.x)},${Math.round(minimapAnchor.y)}` : '-'} source=${minimapAnchorSource ?? '-'} visible=${p.visible} lost=${p.lost} calibrating=${p.calibrating} markers=${p.visible_markers} scale=${Number(p.scale).toFixed(2)} captureW=${minimapCaptureWidth()} dx=${Number(p.dx).toFixed(1)} dy=${Number(p.dy).toFixed(1)} pending=${p.pending} auto=${(minimapAutoStatus as { state?: string }).state ?? '-'}${minimapAutoStatus.reason ? ` autoReason=${minimapAutoStatus.reason}` : ''}`);
}

function resetMinimapState(): void {
  disarmMapResumeGrace();
  gameWindowSuspended = false;
  restoreGeometryPending = false;
  restoreGeometryWaitLogged = false;
  minimapAnchor = null;
  minimapAnchorSource = null;
  minimapAutoStatus = minimapSettingsCache?.auto === false ? { state: 'off' } : { state: 'idle' };
  minimapAnchorPending = false;
  minimapPendingLogged = false;
  minimapTrack = null;
  minimapCircleCapture = null;
  minimapCircleDip = null;
  minimapVisible = false;
  minimapLost = false;
  minimapPlaceStats = null;
  minimapPlaceStatsSignature = '';
  minimapSession = -1;
  minimapRebasePending = null;
  minimapCorrectionSession = -1;
  minimapCorrectionId = -1;
  minimapPlaceGraceUntil = 0;
  minimapHoldUntil = 0;
  minimapMapClosedAt = 0;
  clearMinimapCloseVerify();
  minimapCapturedAt = 0;
  minimapMarkerCount = 0;
  clearMinimapRoster();
  if (!mapOpen) {
    currentMarkers = [];
    rosterSignature = '';
    broadcast('markers:set', []);
    broadcast('engine:location', { located: false, reason: '미니맵 기준 초기화' });
    hideOverlay();
  }
  notifyEngineMinimapAnchor(null, true);
  broadcastMinimapState();
  logMinimapDiagnostic('reset');
}

/** 큰 지도 이미지로 계산한 자동 보정값을 앵커·배율에 적용한다. */
function applyMinimapCalibration(cal: NonNullable<MinimapMessage['calibration']>): boolean {
  const settings = minimapSettings();
  if (!settings.auto || mapOpen) return false;
  if (!cal.ok) {
    minimapAutoStatus = {
      state: 'failed',
      scale: null,
      inliers: Number.isFinite(cal.inliers) ? Number(cal.inliers) : null,
      score: Number.isFinite(cal.score) ? Number(cal.score) : null,
      reason: '지형 일치 부족',
      at: Date.now(),
    };
    log(db, 'warn', 'minimap', `자동 보정 실패 reason=${cal.reason ?? '-'} inliers=${cal.inliers ?? '-'} score=${cal.score ?? '-'}`);
    broadcastMinimapState();
    return false;
  }
  const mapId = cal.map_id;
  const scale = Number(cal.scale);
  const ax = Number(cal.anchor_x);
  const ay = Number(cal.anchor_y);
  if (!Number.isSafeInteger(mapId) || !mapId || !Number.isFinite(scale) || scale < .1 || scale > 8 ||
      !Number.isFinite(ax) || !Number.isFinite(ay)) return false;
  // 현재 캡처 폭 기준 배율을 1920px 기준으로 정규화해 저장한다.
  const storedScale = minimapScaleToReference(scale, minimapCaptureWidth());
  if (storedScale === null) return false;
  const calFloor = Number.isSafeInteger(cal.floor_id) && Number(cal.floor_id) > 0 ? Number(cal.floor_id) : null;
  if (minimapAnchor && (minimapAnchor.mapId !== mapId || (minimapAnchor.floor ?? null) !== calFloor)) return false;
  const track = minimapTrack ?? { dx: Number(cal.dx) || 0, dy: Number(cal.dy) || 0 };
  // 플레이어 마커로 잡은 기준(또는 사용자가 직접 잡은 기준)은 지도가 열린
  // 순간에는 정확하다. 그러나 지도를 닫은 뒤 첫 미니맵 프레임까지의 이동은
  // 엔진 세션 리셋으로 LK에 남지 않는다. 보정의 delta가 그 이동을 감지하면
  // SIFT가 찾은 현재 중심을 쓰고, 작으면 정확한 기존 앵커를 유지한다.
  const measuredPlayer = { x: ax, y: ay };
  let calibratedPlayer: { x: number; y: number } | null = measuredPlayer;
  if ((minimapAnchorSource === 'player' || minimapAnchorSource === 'manual') && minimapAnchor) {
    const current = playerFromMinimapTrack(minimapAnchor, track, minimapScaleFor(mapId, calFloor));
    const delta = Number.isFinite(Number(cal.delta)) ? Number(cal.delta) : null;
    calibratedPlayer = calibrationPlayer(current, measuredPlayer, delta);
  }
  if (!calibratedPlayer) return false;
  const anchor = anchorFromMinimapCalibration(mapId, calibratedPlayer, track, scale);
  if (!anchor) return false;
  const previous = minimapAnchor;
  saveMinimapSettings({
    ...settings,
    scaleByMap: { ...settings.scaleByMap, [minimapScaleKey(mapId, calFloor)]: Math.round(storedScale * 1000) / 1000 },
  });
  minimapAnchor = { ...anchor, floor: calFloor };
  minimapAnchorSource = 'auto';
  minimapAnchorPending = false;
  minimapRebasePending = null;
  minimapHoldUntil = 0;
  minimapAutoStatus = {
    state: 'applied',
    scale: Math.round(scale * 1000) / 1000,
    inliers: Number.isFinite(cal.inliers) ? Number(cal.inliers) : null,
    score: Number.isFinite(cal.score) ? Number(cal.score) : null,
    reason: null,
    at: Date.now(),
  };
  candidateCache.clear();
  markerStateCache = null;
  log(db, 'info', 'minimap', `자동 보정 적용 map=${mapId} floor=${calFloor ?? '-'} scale=${scale.toFixed(3)} anchor=${Math.round(anchor.x)},${Math.round(anchor.y)} measured=${Math.round(ax)},${Math.round(ay)} delta=${cal.delta ?? '-'} inliers=${cal.inliers ?? '-'} score=${cal.score ?? '-'}${previous ? ` old=${Math.round(previous.x)},${Math.round(previous.y)}` : ''}`);
  notifyEngineMinimapAnchor('auto', true);
  broadcastMinimapState();
  pushMarkers(false);
  return true;
}

/** 표시 중 배율 변화/위치 오차를 엔진 주기 체커가 보정한 결과를 적용한다. */
function applyMinimapCorrection(correction: MinimapCorrectionMessage, msg: MinimapMessage): boolean {
  const settings = minimapSettings();
  if (!settings.auto || !settings.dynamicScale || mapOpen) return false;
  if (!minimapAnchor || !msg.visible || msg.lost) return false;
  // 보정은 같은 엔진 세션의 참조 프레임에서만 유효하다.
  if (correction.reference_session !== minimapSession || minimapSession !== msg.session) return false;
  if (minimapCorrectionSession !== minimapSession) {
    minimapCorrectionSession = minimapSession;
    minimapCorrectionId = -1;
  }
  if (!minimapCorrectionAccepted(minimapCorrectionSession, minimapCorrectionId, minimapSession, correction.id)) return false;
  if (correction.map_id != null && correction.map_id !== minimapAnchor.mapId) return false;
  if (correction.floor_id != null && (minimapAnchor.floor ?? null) !== correction.floor_id) return false;
  const scale = minimapScaleFor(minimapAnchor.mapId, minimapAnchor.floor);
  const factor = snapMinimapScaleFactor(correction.scale_factor);
  if (factor === null) return false;
  const radius = Number(msg.circle.radius);
  const maxShift = Number.isFinite(radius) && radius > 0 ? radius * 4 : 400;
  // 앵커 출처와 무관하게 체커가 측정한 참조 프레임 대비 이동량을 적용한다.
  // 예전에는 player/manual 앵커에서 위치 보정을 버리고 앱의 LK 누적량만으로
  // 재기준화했다. 보정 패킷의 dx/dy는 엔진이 이미 0으로 리셋한 뒤라 앱의
  // 누적량은 한 프레임 뒤처지고, 체커가 측정한 위치 오차까지 버려져 이동할
  // 때마다 오차가 쌓였다. 그래서 플레이어가 실제보다 느리게 움직이고 마커가
  // 이동 방향으로 밀려 보였다. centerShift는 절대 위치가 아니라 참조 프레임
  // 대비 상대 이동이므로 플레이어/수동 기준의 정확한 앵커를 덮어쓰지 않는다.
  const next = minimapCorrectionPose(minimapAnchor, correction.reference_track, scale, {
    scaleFactor: factor,
    centerShift: correction.center_shift,
    maxCenterShift: maxShift,
  });
  if (!next) return false;
  const source = minimapAnchorSource;
  const storedScale = minimapScaleToReference(next.scale, minimapCaptureWidth());
  if (storedScale === null) return false;
  const previousAnchor = minimapAnchor;
  const previousScale = scale;
  const scaleChanged = Math.abs(next.scale - previousScale) > 1e-6;
  const key = minimapScaleKey(minimapAnchor.mapId, minimapAnchor.floor);
  minimapAnchor = next.anchor;
  minimapTrack = next.track;
  minimapAnchorSource = source;
  minimapAnchorPending = false;
  minimapRebasePending = null;
  minimapHoldUntil = 0;
  minimapCorrectionId = correction.id;
  const rounded = Math.round(storedScale * 1000) / 1000;
  if (settings.scaleByMap[key] !== rounded) {
    saveMinimapSettings({ ...settings, scaleByMap: { ...settings.scaleByMap, [key]: rounded } });
  }
  minimapAutoStatus = {
    state: 'applied',
    scale: Math.round(next.scale * 1000) / 1000,
    inliers: Number.isFinite(correction.inliers) ? correction.inliers : null,
    score: Number.isFinite(correction.score) ? correction.score : null,
    reason: '동적 배율 보정',
    at: Date.now(),
  };
  if (scaleChanged) {
    // 배율이 바뀌면 마커의 원 반경·투영이 모두 달라진다. 위치만 바뀐 작은
    // 보정은 기존 로스터의 markers:shift fast path가 처리한다.
    candidateCache.clear();
    markerStateCache = null;
    clearMinimapRoster();
    rosterSignature = '';
  }
  log(db, 'info', 'minimap', `동적 보정 적용 id=${correction.id} method=${correction.method} map=${minimapAnchor.mapId} floor=${minimapAnchor.floor ?? '-'} scale=${next.scale.toFixed(3)} z=${factor.toFixed(3)} shift=${correction.center_shift[0].toFixed(1)},${correction.center_shift[1].toFixed(1)} inliers=${correction.inliers} anchor=${Math.round(next.anchor.x)},${Math.round(next.anchor.y)} delta=${Math.round(previousAnchor.x - next.anchor.x)},${Math.round(previousAnchor.y - next.anchor.y)} oldScale=${previousScale.toFixed(3)} source=${source} scaleChanged=${scaleChanged}`);
  notifyEngineMinimapAnchor(source, false);
  return true;
}

/**
 * 지도 닫힘 지형 비교 결과를 지도가 닫힌 순간의 앵커에 적용한다.
 * 엔진이 측정한 center_shift는 열기 직전 프레임 대비 현재 지형 이동량이므로,
 * 플레이어 위치는 그 반대 방향으로 이동한다.
 */
function applyMinimapCloseVerification(verification: MinimapCloseVerificationMessage, msg: MinimapMessage): boolean {
  const anchor = minimapCloseAnchor;
  const track = minimapCloseTrack;
  const scale = minimapCloseScale;
  if (!anchor || !track || !(scale > 0)) return false;
  const radius = Number(msg.circle.radius);
  const maxShift = Number.isFinite(radius) && radius > 0 ? radius * 4 : 400;
  const next = minimapCloseVerificationPose(anchor, track, scale, {
    ok: true,
    scaleFactor: verification.scale_factor,
    centerShift: verification.center_shift,
  }, maxShift);
  if (!next) return false;
  const previous = minimapAnchor;
  const previousScale = minimapScaleFor(anchor.mapId, anchor.floor);
  minimapAnchor = { ...next.anchor, floor: anchor.floor ?? null };
  minimapTrack = next.track;
  minimapAnchorPending = false;
  minimapRebasePending = null;
  minimapHoldUntil = 0;
  const stored = minimapScaleToReference(next.scale, minimapCaptureWidth());
  if (stored !== null) {
    const settings = minimapSettings();
    const key = minimapScaleKey(minimapAnchor.mapId, minimapAnchor.floor);
    const rounded = Math.round(stored * 1000) / 1000;
    if (settings.scaleByMap[key] !== rounded) {
      saveMinimapSettings({ ...settings, scaleByMap: { ...settings.scaleByMap, [key]: rounded } });
    }
  }
  if (Math.abs(next.scale - previousScale) > 1e-6) {
    // 배율이 바뀌면 마커 투영과 원 반경이 모두 달라진다.
    candidateCache.clear();
    markerStateCache = null;
    clearMinimapRoster();
    rosterSignature = '';
  }
  minimapAutoStatus = {
    state: 'applied',
    scale: Math.round(next.scale * 1000) / 1000,
    inliers: Number.isFinite(verification.inliers) ? verification.inliers : null,
    score: Number.isFinite(verification.score) ? verification.score : null,
    reason: '지도 닫힘 위치 확인',
    at: Date.now(),
  };
  log(db, 'info', 'minimap', `지도 닫힘 위치 확인 map=${minimapAnchor.mapId} floor=${minimapAnchor.floor ?? '-'} shift=${verification.center_shift?.[0]?.toFixed(1) ?? '-'},${verification.center_shift?.[1]?.toFixed(1) ?? '-'} inliers=${verification.inliers ?? '-'} anchor=${Math.round(minimapAnchor.x)},${Math.round(minimapAnchor.y)} old=${previous ? `${Math.round(previous.x)},${Math.round(previous.y)}` : '-'} scale=${next.scale.toFixed(3)}`);
  notifyEngineMinimapAnchor(minimapAnchorSource, true);
  return true;
}

/**
 * 미니맵을 atlas 지도 이미지와 대조해 얻은 절대 위치를 앵커에 적용한다.
 * 엔진이 이미 같은 패킷에서 추적 dx·dy를 0으로 재기준화했으므로, 앱도 앵커와
 * 추적값을 함께 교체해야 이후 이동량이 중복 반영되지 않는다.
 */
function applyMinimapResync(resync: MinimapResyncMessage, msg: MinimapMessage): boolean {
  const anchor = minimapAnchor;
  if (!anchor) return false;
  if (resync.session !== minimapSession || msg.session !== minimapSession) return false;
  if (resync.map_id !== anchor.mapId) return false;
  if ((resync.floor_id ?? null) !== (anchor.floor ?? null)) return false;
  if (![resync.x, resync.y, resync.scale].every((v) => Number.isFinite(Number(v)))) return false;
  if (resync.captured_at !== undefined && Date.now() - resync.captured_at > 2500) return false;
  const previous = anchor;
  const engineShift = Math.hypot(Number(resync.shift[0]), Number(resync.shift[1]));
  const currentScale = minimapScaleFor(resync.map_id, resync.floor_id ?? null);
  minimapAnchor = {
    mapId: resync.map_id,
    floor: resync.floor_id ?? null,
    x: resync.x,
    y: resync.y,
  };
  minimapTrack = { dx: 0, dy: 0 };
  minimapAnchorPending = false;
  minimapRebasePending = null;
  minimapHoldUntil = 0;
  minimapAutoStatus = {
    state: 'applied',
    scale: Math.round(currentScale * 1000) / 1000,
    inliers: Number.isFinite(resync.inliers) ? resync.inliers : null,
    score: Number.isFinite(resync.score) ? resync.score : null,
    reason: '지도 이미지 위치 보정',
    at: Date.now(),
  };
  // 앵커가 바뀌면 미니맵 로스터/마커 투영도 새 위치 기준으로 다시 계산한다.
  candidateCache.clear();
  markerStateCache = null;
  clearMinimapRoster();
  rosterSignature = '';
  log(db, 'info', 'minimap', `지도 이미지 위치 보정 적용 id=${resync.id} map=${resync.map_id} floor=${resync.floor_id ?? '-'} anchor=${Math.round(previous.x)},${Math.round(previous.y)}->${Math.round(resync.x)},${Math.round(resync.y)} shift=${engineShift.toFixed(1)} inliers=${resync.inliers} score=${resync.score.toFixed(2)} scale=${resync.scale.toFixed(3)}`);
  return true;
}

/** 장소 캐시 후보를 앱 상태에 적용한다. 거부 규칙은 minimapPlaceAccepted가 담당한다. */
function handleMinimapPlace(msg: MinimapPlaceMessage): void {
  // 복귀 애니메이션의 임시 창 크기 프레임과 같은 이유로 위치를 적용하지 않는다.
  if (restoreGeometryPending) return;
  const settings = minimapSettings();
  if (!settings.enabled || !settings.auto || !settings.placeCache) {
    log(db, 'info', 'minimap', `장소 캐시 무시 reason=기능 꺼짐 cache=${msg.cache_id}`);
    return;
  }
  const place: MinimapPlace = {
    cacheId: msg.cache_id,
    session: msg.session,
    mapId: msg.map_id,
    floor: msg.floor_id ?? null,
    x: msg.x,
    y: msg.y,
    scale: msg.scale,
    capturedAt: msg.captured_at,
  };
  const context = {
    mapOpen,
    closeVerifyPending: minimapCloseVerifyPending,
    anchorSource: minimapAnchorSource,
    anchor: minimapAnchor,
    lost: minimapLost,
    session: minimapSession,
    placeSession: msg.session,
    capturedAt: msg.captured_at,
    now: Date.now(),
  };
  if (!minimapPlaceAccepted(place, context)) {
    let reason = '규칙 불충족';
    if (mapOpen) reason = '지도 열림';
    else if (minimapCloseVerifyPending) reason = '지도 닫힘 검증 중';
    else if (minimapAnchorSource === 'manual') reason = '수동 앵커';
    else if (msg.session !== minimapSession) reason = '세션 불일치';
    else if (minimapAnchor !== null && !minimapLost) reason = '유효 앵커 유지';
    else if (msg.captured_at !== undefined && Date.now() - msg.captured_at > 2000) reason = '오래된 후보';
    log(db, 'info', 'minimap', `장소 캐시 무시 reason=${reason} cache=${msg.cache_id}`);
    return;
  }
  const next = minimapPlacePose(place);
  if (!next) return;
  const previous = minimapAnchor;
  const previousScale = previous ? minimapScaleFor(previous.mapId, previous.floor) : 0;
  minimapAnchor = next.anchor;
  minimapAnchorSource = 'place';
  minimapTrack = next.track;
  minimapAnchorPending = false;
  minimapRebasePending = null;
  minimapHoldUntil = 0;
  minimapLost = false;
  minimapCorrectionSession = minimapSession;
  minimapCorrectionId = -1;
  minimapPlaceGraceUntil = Date.now() + MINIMAP_PLACE_ACK_GRACE_MS;
  clearMinimapCloseVerify();
  const stored = minimapScaleToReference(next.scale, minimapCaptureWidth());
  if (stored !== null) {
    const key = minimapScaleKey(next.anchor.mapId, next.anchor.floor);
    const rounded = Math.round(stored * 1000) / 1000;
    if (settings.scaleByMap[key] !== rounded) {
      saveMinimapSettings({ ...settings, scaleByMap: { ...settings.scaleByMap, [key]: rounded } });
    }
  }
  candidateCache.clear();
  markerStateCache = null;
  clearMinimapRoster();
  rosterSignature = '';
  minimapAutoStatus = {
    state: 'applied',
    scale: Math.round(next.scale * 1000) / 1000,
    inliers: Number.isFinite(msg.inliers) ? msg.inliers : null,
    score: Number.isFinite(msg.score) ? msg.score : null,
    reason: '장소 캐시',
    at: Date.now(),
  };
  log(db, 'info', 'minimap', `장소 캐시 적용 cache=${msg.cache_id} map=${next.anchor.mapId} floor=${next.anchor.floor ?? '-'} anchor=${Math.round(next.anchor.x)},${Math.round(next.anchor.y)} scale=${next.scale.toFixed(3)} inliers=${msg.inliers} score=${msg.score.toFixed(3)}${previous ? ` old=${Math.round(previous.x)},${Math.round(previous.y)}` : ''}${Math.abs(next.scale - previousScale) > 1e-6 ? ' scaleChanged' : ''}`);
  notifyEngineMinimapAnchor('place', true);
  broadcastMinimapState();
  if (!mapOpen) {
    if (minimapDataActive()) {
      currentMapId = minimapAnchor.mapId;
      lastFloor = null;
      showOverlay();
      pushMarkers(false);
    } else {
      hideOverlay();
      broadcast('engine:location', { located: false, reason: '미니맵 위치 대기' });
    }
  }
}

function handleMinimap(msg: MinimapMessage): void {
  // 복귀 애니메이션의 작은 창 크기로 캡처된 프레임은 원·배율·dx/dy가 모두
  // 옛 좌표계와 다르다. 창 크기가 정상으로 돌아온 뒤 첫 메시지부터 적용한다.
  if (restoreGeometryPending) return;
  const sessionChanged = msg.session !== undefined && msg.session !== minimapSession;
  const previousTrackForHeading = minimapTrack;
  const wasMinimapVisible = minimapVisible;
  minimapVisible = msg.visible;
  minimapLost = msg.lost;
  minimapCapturedAt = msg.captured_at ?? 0;
  minimapCircleCapture = msg.circle;
  minimapCircleDip = minimapCircleToDip(msg.circle, gameScale);
  // 엔진이 캡처 중단·재개 등으로 추적 기준을 초기화하면 dx·dy가 0부터 다시
  // 시작한다. 이전 누적 이동량만큼 앵커를 옮겨 마커가 시작 위치로 튀지 않게 한다.
  if (sessionChanged) {
    const previous = minimapTrack;
    minimapSession = msg.session!;
    minimapCorrectionSession = msg.session!;
    minimapCorrectionId = -1;
    if (msg.visible && !msg.lost && minimapAnchor && previous) {
      const before = minimapAnchor;
      minimapAnchor = rebaseMinimapAnchor(before, previous, minimapScaleFor(before.mapId, before.floor)) ?? before;
      minimapRebasePending = null;
      log(db, 'info', 'minimap', `세션 재기준화 session=${minimapSession} old=${Math.round(before.x)},${Math.round(before.y)} new=${Math.round(minimapAnchor.x)},${Math.round(minimapAnchor.y)} dx=${previous.dx.toFixed(1)} dy=${previous.dy.toFixed(1)}`);
    } else if (minimapAnchor && previous) {
      // 지도 닫힘 쿨다운처럼 새 세션의 첫 메시지가 아직 invisible이면,
      // 첫 visible 프레임에서 이전 누적량으로 앵커를 재기준화한다.
      minimapRebasePending = previous;
    }
  }
  // 엔진이 lost=false 프레임을 보냈다면 ack가 처리된 것이므로 유예를 끝낸다.
  if (!msg.lost) minimapPlaceGraceUntil = 0;
  const placeAckGrace = minimapAnchorSource === 'place' && minimapAnchor !== null
    && msg.session === minimapSession && Date.now() < minimapPlaceGraceUntil;
  if (msg.lost && placeAckGrace) {
    // 방금 장소 캐시로 복원한 앵커에 대한 엔진 ack가 아직 처리되기 전에
    // 이미 전송된 lost 메시지가 도착한 경우. 검증된 앵커를 유지한다.
    minimapLost = false;
  } else if (msg.lost) {
    // 추적 실패는 세션이 끝날 때까지 복구되지 않는다. 오래된 앵커로 다시
    // 표시하지 않도록 버리고, 큰 지도를 다시 열어 재앵커하게 한다.
    minimapAnchor = null;
    minimapAnchorSource = null;
    minimapAnchorPending = false;
    minimapRebasePending = null;
    minimapHoldUntil = 0;
    minimapTrack = null;
    clearMinimapCloseVerify();
    notifyEngineMinimapAnchor(null, true);
  } else if (msg.visible) {
    if (minimapAnchor && minimapRebasePending) {
      const before = minimapAnchor;
      minimapAnchor = rebaseMinimapAnchor(before, minimapRebasePending, minimapScaleFor(before.mapId, before.floor)) ?? before;
      log(db, 'info', 'minimap', `세션 재기준화(보류) session=${minimapSession} old=${Math.round(before.x)},${Math.round(before.y)} new=${Math.round(minimapAnchor.x)},${Math.round(minimapAnchor.y)} dx=${minimapRebasePending.dx.toFixed(1)} dy=${minimapRebasePending.dy.toFixed(1)}`);
      minimapRebasePending = null;
    }
    // 보정 패킷은 체커가 측정한 참조 프레임 대비 이동량으로 앵커를 원자적으로
    // 교체한다. 적용된 경우 track은 0으로 새로 시작하므로 msg.dx/dy(엔진도 0)로
    // 덮지 않는다.
    const correction = msg.calibration ? undefined : msg.correction;
    const applied = correction ? applyMinimapCorrection(correction, msg) : false;
    if (!applied) {
      // 엔진은 보정 패킷을 보낸 직후 dx/dy를 0으로 리셋한다. 앱이 보정을
      // 거부했더라도(자동 보정 꺼짐·검증 실패) 누적 이동량을 잃지 않도록
      // 현재 표시 위치를 유지한 채 앵커를 재기준화한다.
      if (correction && !sessionChanged && minimapAnchor && minimapTrack) {
        const before = minimapAnchor;
        const scale = minimapScaleFor(before.mapId, before.floor);
        minimapAnchor = rebaseMinimapAnchor(before, minimapTrack, scale) ?? before;
        log(db, 'info', 'minimap', `보정 무시 · 추적 기준 재기준화 id=${correction.id} old=${Math.round(before.x)},${Math.round(before.y)} new=${Math.round(minimapAnchor.x)},${Math.round(minimapAnchor.y)} dx=${minimapTrack.dx.toFixed(1)} dy=${minimapTrack.dy.toFixed(1)}`);
      }
      minimapTrack = { dx: msg.dx, dy: msg.dy };
    }
  }
  // 미니맵↔atlas 지도 이미지 대조 보정. 엔진이 이 패킷에서 dx·dy를 0으로
  // 재기준화했으므로 앵커와 추적값을 원자적으로 함께 교체한다.
  if (msg.resync && msg.visible && !msg.lost && !msg.calibration && !msg.correction) {
    applyMinimapResync(msg.resync, msg);
  }
  // 자동 보정은 이번 메시지의 추적량까지 반영해 앵커를 다시 세운다.
  // 배율 변경 전후로 현재 보이는 플레이어 위치가 튀지 않는다.
  let calibrated = false;
  if (msg.calibration && msg.visible && !msg.lost) calibrated = applyMinimapCalibration(msg.calibration);
  if (calibrated) clearMinimapCloseVerify();
  // 지도 닫힘 지형 비교 결과. 절대 앵커 보정(calibration)이 성공했으면 그쪽이
  // 더 정확하므로 적용하지 않는다. ok=true면 열기 직전 대비 이동량을 반영하고,
  // ok=false면 엔진이 lost로 보낸 텔레포트이므로 옛 앵커를 즉시 버린다.
  if (msg.close_verify && minimapCloseVerifyPending) {
    const verification = msg.close_verify;
    if (verification.ok === true && !calibrated) {
      const applied = applyMinimapCloseVerification(verification, msg);
      clearMinimapCloseVerify();
      if (!applied) log(db, 'warn', 'minimap', `지도 닫힘 위치 확인 무시 reason=${verification.reason ?? '검증 실패'}`);
    } else if (verification.ok === false) {
      // 엔진이 lost를 함께 보내지만, 메시지 조합이 달라도 옛 앵커는 남기지 않는다.
      minimapAnchor = null;
      minimapAnchorSource = null;
      minimapAnchorPending = false;
      minimapRebasePending = null;
      minimapHoldUntil = 0;
      minimapTrack = null;
      minimapLost = true;
      clearMinimapCloseVerify();
      log(db, 'info', 'minimap', `텔레포트 감지 · 옛 미니맵 앵커 폐기 reason=${verification.reason ?? '-'}`);
    } else {
      // 비교 기준이 없거나 자동 보정이 이미 처리했다. 기존 앵커를 유지한다.
      clearMinimapCloseVerify();
    }
  }
  // invisible(지도 열림/쿨다운) 동안에는 마지막 추적값을 유지한다. 다음 visible
  // 프레임이 같은 세션이면 dx·dy가 누적값으로 덮어쓰고, 새 세션이면 위에서 재기준화한다.
  // Publish the smaller-marker scope before its positions so the renderer does
  // not draw one frame at big-map size when the map closes.
  broadcastMinimapState();
  if (!mapOpen) {
    if (minimapDataActive()) {
      currentMapId = minimapAnchor!.mapId;
      lastFloor = null;
      showOverlay();
      pushMarkers(false);
    } else {
      hideOverlay();
      clearMinimapRoster();
      currentMarkers = [];
      rosterSignature = '';
      broadcast('markers:set', []);
      broadcast('engine:location', { located: false, reason: minimapLost ? '미니맵 추적 끊김 · 지도 재개방 필요' : '미니맵 위치 대기' });
    }
  }
  logMinimapDiagnostic('minimap');
  updateMinimapHeading(previousTrackForHeading, msg, sessionChanged, wasMinimapVisible);
  scheduleHoyolabMapTick();
}

/** 미니맵 지형 이동 증분으로 캐릭터 방향 화살표를 갱신한다. 정지 중에는 마지막 방향 유지. */
function updateMinimapHeading(previous: MinimapTrack | null, msg: MinimapMessage, sessionChanged: boolean, wasVisible: boolean): void {
  if (!previous || sessionChanged || !wasVisible || !msg.visible || msg.lost) return;
  // 보정 패킷은 dx/dy 기준을 0으로 재설정하므로 방향 계산에서 제외한다.
  if (msg.calibration || msg.correction || msg.close_verify || msg.resync) return;
  const next = nextMinimapHeading(
    minimapHeadingVector,
    msg.dx - previous.dx,
    msg.dy - previous.dy,
  );
  if (!next) return;
  minimapHeadingVector = next.vector;
  minimapHeadingDeg = next.heading;
}

function handleDetection(msg: DetectionMessage): void {
  // 복귀 애니메이션의 임시 프레임으로 지도 열림/닫힘을 바꾸지 않는다.
  if (restoreGeometryPending) return;
  const wasOpen = mapOpen;
  if (msg.resumed) armMapResumeGrace();
  const resumed = Boolean(msg.resumed) || Date.now() < mapResumeGraceUntil;
  // 최소화·창 소실로 캡처가 멈춘 동안 엔진이 보내는 닫힘/열림 검출은
  // 신뢰하지 않는다. 복귀 첫 검출에서 지도 상태를 다시 결정해야, 큰 지도
  // 화면이 살아 있는데 미니맵 마커로 바뀌는 현상을 막을 수 있다.
  if (!gameWindowReady && gameWindowSuspended && mapOpen) return;
  mapOpen = startRequested && msg.map_open;
  syncHoyolabMapVisibility();
  scheduleHoyolabMapTick();
  if (wasOpen && !mapOpen) {
    minimapMapClosedAt = Date.now();
    // 엔진이 지도 열기 직전 지형과 첫 월드 프레임을 비교하는 동안 마커를
    // 숨긴다. 텔레포트였다면 옛 위치의 마커를 잠깐도 보여 주지 않는다.
    armMinimapCloseVerify();
  }
  const capture = {
    width: lastCaptureRaster.width || Math.round(gameContent.width * gameScale.x),
    height: lastCaptureRaster.height || Math.round(gameContent.height * gameScale.y),
  };
  const masks = msg.masked_regions ?? [];
  let biggest: Exclusion | null = null;
  for (const r of masks) if (!biggest || r.width * r.height > biggest.width * biggest.height) biggest = r;
  const panel = mapOpen ? panelExclusionFromCapture(biggest, capture, gameScale) : null;
  const panelChanged = JSON.stringify(panel) !== JSON.stringify(gamePanelRect);
  gamePanelRect = panel;
  let resumeCached = false;
  if (mapOpen && !wasOpen) {
    clearMinimapCloseVerify();
    // 캡처가 잠시 멈췄다 돌아온 직후에는 엔진의 새 검출을 '새 지도 세션'으로
    // 오인하지 않는다. 보존한 위치·앵커가 있으면 마커를 그대로 두고, 다음
    // 위치 검출로 앵커만 조용히 재검증한다(대기 배너는 유예 동안 숨김).
    resumeCached = resumed && latestLocation !== null && mapLocated && currentMapId !== null;
    if (resumeCached) {
      minimapAnchorPending = true;
      log(db, 'info', 'capture', '게임 창 복귀 · 보존한 지도 위치로 세션 유지(앵커 재검증)');
    } else {
      // A new big-map session is the only trusted moment to anchor the player.
      // The game opens the map centered on the player, before any pan.
      // Keep the previous anchor/track/circle until this session yields a new
      // location: if the map closes before recognition, the last known pose is
      // still valid because the player cannot walk while the map is open.
      // 미니맵 원까지 지우면, 열림 오탐이나 빠른 재닫힘에서 새 위치를 찾기
      // 전까지 미니맵 마커를 다시 표시할 수 없다.
      minimapAnchorPending = true;
      minimapVisible = false;
      minimapLost = false;
      minimapAutoStatus = minimapSettings().auto ? { state: 'idle' } : { state: 'off' };
      candidateCache.clear();
      markerStateCache = null;
      clearCalibrationTracking();
      clearMinimapRoster();
      clearOverlayInputTargets();
      rosterSignature = '';
      currentMarkers = [];
      minimapMarkerCount = 0;
      broadcast('markers:set', []);
      mapLocated = false;
      latestLocation = null;
      lastFloor = null;
      logMinimapDiagnostic('map-open-wait');
    }
  }
  broadcast('engine:map', { open: mapOpen });
  if (mapOpen && gameWindowReady) {
    showOverlay();
    // The detail panel is opaque game UI: keep its markers out of display and
    // hit targets while the engine continues locating the map outside it.
    if ((panelChanged || resumeCached) && mapLocated && latestLocation) pushMarkers(false);
  } else if (!mapOpen && minimapDataActive()) {
    // Map just closed: use the preserved circle/anchor immediately; the next
    // engine minimap message rebases the anchor for the fresh session.
    clearOverlayInputTargets();
    currentMapId = minimapAnchor!.mapId;
    lastFloor = null;
    broadcastCountsState();
    // 마커 로스터보다 먼저 미니맵 스코프(작은 마커)를 알려 큰 마커가 한 프레임
    // 미니맵 좌표에 그려지지 않게 한다.
    broadcastMinimapState();
    showOverlay();
    pushMarkers(false);
  } else {
    hideOverlay();
    if (!mapOpen) {
      mapLocated = false;
      latestLocation = null;
      lastFloor = null;
      clearMinimapRoster();
      clearOverlayInputTargets();
      currentMarkers = [];
      rosterSignature = '';
      broadcast('markers:set', []);
      broadcast('engine:location', { located: false, reason: minimapAnchor ? '미니맵 위치 대기' : '지도 닫힘 또는 앵커 없음' });
    }
  }
  broadcastMinimapState();
}

function browserLikeWindow(): boolean {
  return overlay !== undefined && !overlay.isDestroyed();
}

function handleLocation(msg: LocationMessage): void {
  if (!startRequested || !gameWindowReady || !mapOpen) return;
  if(msg.inliers>0 && minimumLocationCapturedAt>0 && !(typeof msg.captured_at==='number' && msg.captured_at>=minimumLocationCapturedAt))return;
  const mid = msg.map_id ?? manualMapId;
  const ok = msg.inliers >= 12 && msg.score >= .45 && msg.layer_known !== false && mid !== null;
  if (!ok) {
    // 복귀 직후 엔진이 모션 게이트를 다시 안정화하는 동안 오는 '위치 재확인'
    // 메시지로 캐시된 마커를 지우지 않는다. 새 검출이 오면 곧 갱신된다.
    if (Date.now() < mapResumeGraceUntil && latestLocation !== null && mapLocated) {
      if (!mapResumeMaskLogged) {
        mapResumeMaskLogged = true;
        log(db, 'info', 'capture', `게임 창 복귀 · 위치 재확인 전 기존 마커 유지 (${msg.reason ?? '미확정'})`);
      }
      return;
    }
    clearLocation(msg.reason ?? '위치 또는 층 미확정');
    return;
  }
  // Remote/local data has occasionally used 0 for "surface"; never treat it
  // as an underground floor for marker filtering or minimap anchoring.
  const floorId = Number.isSafeInteger(msg.floor_id) && Number(msg.floor_id) > 0 ? Number(msg.floor_id) : null;
  if (mid !== currentMapId || floorId !== lastFloor) {
    candidateCache.clear(); markerStateCache=null;
    clearLocation('지도/층 변경');
  }
  // A different map or floor while the same big-map session is open
  // invalidates the old player anchor. Unlike the big-map marker scope, the
  // minimap can keep an underground floor: the game minimap shows that floor
  // and the HoYoLAB floor markers share the same atlas coordinates.
  if (minimapAnchor && (minimapAnchor.mapId !== mid || (minimapAnchor.floor ?? null) !== floorId)) {
    minimapAnchor = null;
    minimapAnchorSource = null;
    minimapAnchorPending = true;
  }
  currentMapId = mid;
  lastFloor = floorId;
  latestLocation = { ...msg, floor_id: floorId };
  markerZoomScale=markerZoomSizer.update(mid,msg.zoom,gameScale);
  mapLocated = true;
  // 표시 레이어 보정은 위치 추적을 절대 깨지 않게 격리한다. 아이콘이 없는 프레임은
  // 기존 마커 경로와 완전히 동일하게 동작한다.
  try {
    ensureCalibrationStamps();
    rebuildCalibrationField();
    // icons가 없는(구버전/미지원) 메시지는 기존 마커 경로와 완전히 동일하게 둔다.
    // 빈 배열은 "이번 프레임에 아이콘 없음"이므로 스냅/synthetic 만료를 진행한다.
    if (Array.isArray(msg.icons)) processCalibrationIcons(msg, mid, floorId);
  } catch (error) {
    calibrationErrorOnce('location', error);
  }
  // A surface map is a valid minimap anchor. Underground floors are too when
  // the player marker (or the centered map) gives an atlas point on that floor.
  if (minimapAnchorPending || (mapOpen && minimapAnchorSource === 'center' && msg.player)) {
    // The game usually opens the map centered on the player, but a waypoint
    // panel or a previous pan can move the player away from the screen center.
    // Prefer the actual player arrow detected by the engine.
    const player = msg.player;
    const playerPoint = player ? capturePointAtlas(msg.affine, player.x, player.y) : null;
    const center = playerPoint ? null : captureCenterAtlas(msg.affine);
    const target = playerPoint ?? center;
    // 플레이어 마커를 놓쳤을 때 화면 중심으로 덮어쓰는 것은 지도가 플레이어
    // 중심으로 열렸을 때만 맞다. 이미 검증된 기준(player/자동 보정/수동)이
    // 있는데 새 중심이 추적 위치와 크게 다르면 패널·팬 상태로 보고 기존
    // 기준을 유지한다. 마커 좌표(atlas)는 그대로라 위치가 초기화되지 않는다.
    const strongSource = minimapAnchorSource === 'player' || minimapAnchorSource === 'auto' || minimapAnchorSource === 'manual';
    const trackedPlayer = minimapAnchor && minimapTrack && minimapAnchor.mapId === mid
      ? playerFromMinimapTrack(minimapAnchor, minimapTrack, minimapScaleFor(minimapAnchor.mapId, minimapAnchor.floor))
      : null;
    const captureWidth = lastCaptureRaster.width > 0 ? lastCaptureRaster.width : gameContent.width * gameScale.x;
    const centerLimit = Math.max(48, captureWidth * affineScale(msg.affine) * 0.25);
    const keepTracked = !playerPoint && strongSource && Boolean(trackedPlayer) && Boolean(target)
      && !centerAnchorAgrees(trackedPlayer, target!, centerLimit);
    if (keepTracked && target && trackedPlayer) {
      minimapAnchorPending = false;
      minimapRebasePending = null;
      minimapHoldUntil = 0;
      log(db, 'info', 'minimap', `기준 유지 source=${minimapAnchorSource} map=${mid} floor=${floorId ?? '-'} center=${Math.round(target.x)},${Math.round(target.y)} tracked=${Math.round(trackedPlayer.x)},${Math.round(trackedPlayer.y)} dist=${Math.round(Math.hypot(target.x - trackedPlayer.x, target.y - trackedPlayer.y))} limit=${Math.round(centerLimit)}`);
      logMinimapDiagnostic('anchor-center-held');
    } else if (target) {
      minimapAnchor = { mapId: mid, floor: floorId, x: target.x, y: target.y };
      minimapAnchorSource = playerPoint ? 'player' : 'center';
      minimapTrack = { dx: 0, dy: 0 };
      minimapRebasePending = null;
      minimapHoldUntil = 0;
      log(db, 'info', 'minimap', `기준 설정 source=${minimapAnchorSource} map=${mid} floor=${floorId ?? '-'} player=${player ? `${Math.round(player.x)},${Math.round(player.y)} score=${player.score}` : '-'} atlas=${Math.round(minimapAnchor.x)},${Math.round(minimapAnchor.y)}${!playerPoint && trackedPlayer ? ` tracked=${Math.round(trackedPlayer.x)},${Math.round(trackedPlayer.y)} dist=${Math.round(Math.hypot(target.x - trackedPlayer.x, target.y - trackedPlayer.y))}` : ''}`);
      logMinimapDiagnostic(playerPoint ? 'anchor-player' : 'anchor-center');
    } else {
      logMinimapDiagnostic('anchor-center-failed');
    }
    minimapAnchorPending = false;
    notifyEngineMinimapAnchor(minimapAnchorSource, true);
    broadcastMinimapState();
  }
  scheduleBrowserQuery();
  const begun=performance.now();
  // Publish the confirmed pose before its roster, so the renderer never briefly
  // receives visible markers while location is still invalid after a map switch.
  broadcast('engine:location', { located: true, zoom: msg.zoom, marker_zoom_scale:markerZoomScale, floor: lastFloor, map_id: currentMapId, affine:msg.affine,scale:gameScale,captured_at:msg.captured_at });
  pushMarkers(false);
  maybeFocusBrowserMap();
  trackingPerformance={...trackingPerformance,...msg.timings,marker_ms:performance.now()-begun,captured_at:msg.captured_at,mode:msg.mode,flow_failure:msg.flow_failure,anchor_failure:msg.anchor_failure};
}

function handleGameWindow(msg: GameWindowMessage): void {
  captureTelemetry.window = {active:msg.active,visible:msg.visible,minimized:msg.minimized,reason:msg.reason};
  // 최소화 상태가 바뀌면 HoYoLAB 오버레이 지도도 즉시 숨기거나 다시 표시한다.
  // (아래 조기 반환 경로에서도 반영되도록 다른 상태 갱신보다 먼저 처리한다.)
  const wasGameMinimized = gameWindowMinimized;
  gameWindowMinimized = nextGameWindowMinimized(msg, {
    previous: gameWindowMinimized,
    processAlive: selectedGameProcessAlive(),
  });
  if (gameWindowMinimized !== wasGameMinimized) {
    log(db, 'info', 'hoyolab-map', gameWindowMinimized
      ? '게임 창 최소화 · HoYoLAB 지도 창 숨김'
      : '게임 창 복귀 · HoYoLAB 지도 표시 규칙 재적용');
    syncHoyolabMapVisibility();
    broadcastHoyolabMapState(true);
  }
  const geo = windowGeometry(msg, rect => process.platform === 'win32' ? screen.screenToDipRect(null, rect) : rect);
  // 최소화 복귀 애니메이션 중에는 macOS가 실제 창 크기가 아닌 111×155 같은
  // 축소된 content rect를 보고한다. 이 프레임을 적용하면 gameScale이 16배로
  // 튀고 미니맵 로스터가 비워져 마커가 깜빡인다. 창이 안정될 때까지 기다린다.
  if ((gameWindowSuspended || Date.now() < mapResumeGraceUntil) && startRequested && geo && !isPlausibleGameContent(geo.rect)) {
    gameWindowReady = false;
    gameWindowVisible = false;
    gameWindowActive = false;
    restoreGeometryPending = true;
    hideOverlay();
    if (!restoreGeometryWaitLogged) {
      restoreGeometryWaitLogged = true;
      log(db, 'info', 'capture', `게임 창 복귀 대기 · 일시적 창 크기 ${Math.round(geo.rect.width)}×${Math.round(geo.rect.height)} 무시`);
    }
    broadcast('game_window', { ok: false, rect: geo.rect, reason: msg.reason,
      minimized: msg.minimized, visible: msg.visible, active: msg.active, title: msg.window_title });
    return;
  }
  restoreGeometryWaitLogged = false;
  restoreGeometryPending = false;
  // msg.ok is false while another app (the settings window) is focused. That
  // pauses capture, but the game window is still on screen; the minimap overlay
  // must stay visible for one-time scale calibration.
  const visible = startRequested && msg.visible && !msg.minimized && geo !== null;
  const active = msg.active !== false;
  gameWindowVisible = visible;
  gameWindowActive = active;
  // msg.ok also covers capture failures/permission errors that are not
  // represented by visible/active alone.
  const wasReady = gameWindowReady;
  gameWindowReady = visible && active && msg.ok;
  // 최소화·비활성에서 다시 캡처가 준비된 순간: 잠시 보존 포즈를 우선한다.
  if (!wasReady && gameWindowReady) armMapResumeGrace();
  if (gameWindowReady) minimapHoldUntil = 0;
  if(previewsEnabled && gameWindowReady && msg.preview && msg.preview_at && typeof msg.pid==='number' && typeof msg.window_id==='string' && selectedWindow && msg.pid===selectedWindow.pid && msg.window_id===selectedWindow.window_id){
    windowThumbnails.seed({pid:msg.pid,window_id:msg.window_id!,image:msg.preview,capturedAt:msg.preview_at,reason:null,backend:'게임 캡처 프레임'});
  }
  if (visible && geo) {
    const geometryChanged=gameContent.width!==geo.rect.width || gameContent.height!==geo.rect.height || gameScale.x!==geo.scale.x || gameScale.y!==geo.scale.y;
    const previousRaster = lastCaptureRaster;
    const rasterChanged=previousRaster.width>0 && msg.capture_width!==undefined && msg.capture_height!==undefined && (previousRaster.width!==msg.capture_width || previousRaster.height!==msg.capture_height);
    if(msg.capture_width && msg.capture_height)lastCaptureRaster={width:msg.capture_width,height:msg.capture_height};
    gameContent = geo.rect;
    gameScale = geo.scale;
    if(rasterChanged){
      clearLocation('캡처 해상도 변경 · 위치 재확인');
      // 미니맵 앵커는 atlas 좌표라 캡처 폭이 바뀌어도 유효하다. 최소화 복귀 때
      // 캡처 래스터만 달라졌다고 앵커/추적을 버리면 마커가 사라진다.
      const fromWidth = previousRaster.width, toWidth = lastCaptureRaster.width;
      const scaledTrack = !mapOpen && minimapAnchor !== null && minimapTrack !== null
        ? rescaleMinimapTrack(minimapTrack, fromWidth, toWidth) : null;
      if (scaledTrack) {
        minimapTrack = scaledTrack;
        if (minimapCircleCapture) {
          const circle = rescaleMinimapCircle(minimapCircleCapture, fromWidth, toWidth);
          if (circle) {
            minimapCircleCapture = circle;
            minimapCircleDip = minimapCircleToDip(circle, gameScale);
          }
        }
        candidateCache.clear();
        markerStateCache = null;
        clearMinimapRoster();
        clearOverlayInputTargets();
        rosterSignature = '';
        currentMarkers = [];
        minimapMarkerCount = 0;
        broadcast('markers:set', []);
        broadcastMinimapState();
        if (minimapDataActive()) { showOverlay(); pushMarkers(false); }
        log(db, 'info', 'capture', `캡처 해상도 변경 ${fromWidth}×${previousRaster.height}→${toWidth}×${lastCaptureRaster.height} · 미니맵 앵커 유지`);
      } else {
        log(db, 'info', 'capture', `캡처 해상도 변경 ${fromWidth}×${previousRaster.height}→${toWidth}×${lastCaptureRaster.height} · 미니맵 앵커 초기화`);
        resetMinimapState();
      }
    }
    if (browserLikeWindow()) {
      overlay!.setBounds(gameContent);
      raiseOverlay();
      overlay!.webContents.send('game:content', gameContent);
      if (minimapDataActive() || (mapOpen && gameWindowReady)) showOverlay();
      // Focusing the settings window deactivates the game. Keep the minimap
      // for calibration; big-map markers still require an active game window.
      if (!gameWindowReady && !minimapDataActive()) hideOverlay();
    }
    // Static poses are cached: a DIP/Retina change still needs reprojection.
    if(geometryChanged && !rasterChanged && mapLocated && latestLocation)handleLocation(latestLocation);
    // 최소화·비활성에서 돌아온 첫 준비 프레임: 엔진의 새 검출(4프레임)을
    // 기다리지 않고 보존한 큰 지도/미니맵 포즈로 즉시 다시 표시한다.
    if (gameWindowSuspended && gameWindowReady) {
      gameWindowSuspended = false;
      if (mapOpen) {
        showOverlay();
        pushMarkers(false);
        log(db, 'info', 'capture', '게임 창 복귀 · 보존한 지도 화면 즉시 표시');
      } else if (minimapDataActive()) {
        showOverlay();
        pushMarkers(false);
        log(db, 'info', 'capture', '게임 창 복귀 · 보존한 미니맵 마커 즉시 표시');
      } else {
        hideOverlay();
      }
      broadcastMinimapState();
      logMinimapDiagnostic('game-window-resumed');
    }
  } else {
    // 최소화·비활성·화면 숨김은 곧 복귀할 수 있는 일시정지다. 지도 열림
    // 상태와 마커/미니맵 앵커·추적값을 지우지 않고 오버레이만 숨긴다.
    // 복귀하면 위의 game-window-resumed 경로가 캐시된 포즈를 즉시 표시한다.
    const transient = startRequested && isTransientWindowLoss(msg, {
      suspended: gameWindowSuspended,
      processAlive: selectedGameProcessAlive(),
    });
    if (transient) {
      if (!gameWindowSuspended) {
        gameWindowSuspended = true;
        log(db, 'info', 'capture', `게임 창 일시정지(${msg.reason ?? (msg.minimized ? 'minimized' : 'not_visible')}) · 지도/미니맵 상태 유지`);
        logMinimapDiagnostic('game-window-suspended');
      }
      gameWindowReady = false;
      gameWindowVisible = false;
      gameWindowActive = false;
      hideOverlay();
      broadcast('game_window', { ok: false, rect: geo?.rect ?? null, reason: msg.reason,
        minimized: msg.minimized, visible: msg.visible, active: msg.active, title: msg.window_title });
      return;
    }
    gameWindowSuspended = false;
    // 설정 창이 게임을 완전히 가리면 macOS가 게임 창을 not_visible/window_lost로
    // 보고할 수 있다. 이때 앵커를 지우면 배율 보정 자체가 불가능하므로,
    // 게임 프로세스가 살아 있으면 마지막 앵커를 유지한다(설정 창 포커스는
    // 오버레이 표시 조건일 뿐, 앵커 보존 조건이 아니다).
    const preserve = startRequested && minimapAnchor !== null && selectedGameProcessAlive();
    mapOpen = false;
    gameWindowReady = false;
    gameWindowVisible = false;
    gameWindowActive = false;
    broadcast('engine:map', { open: false });
    clearLocation(msg.reason ?? '게임 창 비활성');
    if (preserve) {
      minimapHoldUntil = Date.now() + MINIMAP_HOLD_MS;
      currentMapId = minimapAnchor!.mapId;
      lastFloor = null;
      broadcastCountsState();
      if (minimapDataActive()) { showOverlay(); pushMarkers(false); }
      else hideOverlay();
      logMinimapDiagnostic('game-window-hidden-hold');
    } else {
      minimapHoldUntil = 0;
      hideOverlay();
      resetMinimapState();
    }
  }
  broadcast('game_window', { ok: gameWindowReady, rect: geo?.rect ?? null, reason: msg.reason,
    minimized: msg.minimized, visible: msg.visible, active: msg.active, title: msg.window_title });
  scheduleHoyolabMapTick();
}

// ==================== 브라우저 쿼리(P0-5) ====================

let browserQueryTimer: NodeJS.Timeout | undefined;

function maybeFocusBrowserMap(opts: { force?: boolean; requireSetting?: boolean; wait?: boolean } = {}): { ok: boolean; reason?: string; skipped?: boolean; stale?: boolean; focus?: Promise<HoyolabFocusResponse | null> } {
  const force = opts.force === true;
  if (fixtureMode) return { ok: false, reason: 'fixture 모드에서는 지도 이동을 보내지 않습니다.' };
  const follow = Boolean(persist.getSetting('browser.follow_game', false));
  const now = Date.now();
  let point: FocusPoint | null = null;
  let stale = false;

  // 현재 게임 지도·위치가 확인되면 항상 마지막 인식 지점을 갱신한다.
  // 자동 반영이 꺼져 있어도 수동 '현재 위치로 이동'은 이 값을 사용할 수 있다.
  if (mapOpen && mapLocated && currentMapId != null && latestLocation) {
    const captureWidth = lastCaptureRaster.width > 0 ? lastCaptureRaster.width : gameContent.width * gameScale.x;
    const captureHeight = lastCaptureRaster.height > 0 ? lastCaptureRaster.height : gameContent.height * gameScale.y;
    point = focusPointFromPose(currentMapId, latestLocation.affine, captureWidth, captureHeight);
    if (!point) return { ok: false, reason: '지원하지 않는 지도이거나 좌표를 계산할 수 없습니다.' };
    lastFocusPoint = { mapId: point.mapId, x: point.x, y: point.y, at: now };
  }

  if (opts.requireSetting && !follow) return { ok: false, reason: '게임 위치 추적이 꺼져 있습니다.' };
  if (!force && !follow) return { ok: false, reason: '게임 위치 추적이 꺼져 있습니다.' };

  // 수동 이동은 게임 지도를 닫은 뒤에도 최근 인식 위치로 한 번 이동할 수 있다.
  if (!point && force) {
    point = pickStaleFocus(lastFocusPoint, now);
    stale = point !== null;
  }
  if (!point) {
    return { ok: false, reason: '게임 지도 위치가 아직 확인되지 않았습니다. 게임 지도를 연 뒤 다시 시도해 주세요.' };
  }

  if (!force && !shouldFocus(lastBrowserFocus, point, now)) return { ok: true, skipped: true };
  const focus = sync.focusRemote(point.mapId, point.x, point.y);
  if (!focus) {
    return { ok: false, reason: 'HoYoLAB 관리 창이 준비되지 않았습니다.' };
  }
  lastBrowserFocus = { mapId: point.mapId, x: point.x, y: point.y, at: now };
  return opts.wait ? { ok: true, stale, focus } : { ok: true, stale };
}

function scheduleBrowserQuery(): void {
  if (fixtureMode) {
    log(db, 'info', 'guard', 'fixture 모드: 원격 조회 계획 자체 없음(브라우저 쿼리 스케줄 안 함)'); // 설계 차단 — 위반 아님
    return;
  }
  if (browserQueryTimer) return;
  browserQueryTimer = setTimeout(() => { browserQueryTimer = undefined; void runBrowserQuery(); }, 1200);
}

async function runBrowserQuery(): Promise<void> {
  if (fixtureGuard.denyRemote('runBrowserQuery')) return;
  if (!latestLocation) return;
  const atlasBBox = viewBBox(gameContent, latestLocation.affine, gameScale, 64);
  const candidateMaps = new Set<number>();
  if (currentMapId) candidateMaps.add(currentMapId);
  else {
    for (const mid of Object.keys(HOYOLAB_OFFSET)) {
      const [ox, oy] = HOYOLAB_OFFSET[Number(mid)];
      const rx = (atlasBBox.x0 - ox) * 2;
      const ry = (atlasBBox.y0 - oy) * 2;
      if (Math.abs(rx) < 40000 && Math.abs(ry) < 40000) candidateMaps.add(Number(mid));
    }
  }
  for (const mid of candidateMaps) {
    const [ox, oy] = HOYOLAB_OFFSET[mid];
    // 세계 좌표계 명시: bbox는 HoYoLAB remote(x_pos,y_pos) 좌표로 전달한다.
    const bboxHoyolab = {
      x0: (atlasBBox.x0 - ox) * 2, y0: (atlasBBox.y0 - oy) * 2,
      x1: (atlasBBox.x1 - ox) * 2, y1: (atlasBBox.y1 - oy) * 2,
    };
    const r = await sync.refreshRemote(mid, bboxHoyolab, null, 'location_changed');
    if (r?.ok && Array.isArray(r.markers)) {
      const rows = r.markers.map((mk) => ({
        map_id: mid,
        point_id: mk.point_id,
        label_id: mk.label_id,
        area_id: mk.area_id,
        x: mk.x * 0.5 + ox,
        y: mk.y * 0.5 + oy,
        floor_id: Number.isSafeInteger(mk.floor_id) && Number(mk.floor_id) > 0 ? Number(mk.floor_id) : null,
        group_id: null as number | null,
        source: 'browser',
      }));
      if (r.markers_truncated) log(db, 'warn', 'sync', `지도 ${mid} 원격 좌표가 응답 크기 제한으로 일부 생략됨`);
      else if (rows.length) { persist.upsertMarkers(rows); markerTotals.clear(); }
      pushMarkers();
    }
  }
}

// ==================== 마커 투영 ====================

interface MarkerPose {
  mode: 'map' | 'minimap';
  mapId: number;
  floor: number | null;
  affine: [number, number, number, number, number, number];
  circle?: MinimapCircle;
  /** 미니맵: atlas px / 캡처 px */
  minimapScale?: number;
  /** 플레이어 atlas 위치 (층 게이트의 rect 판정용; 없으면 층 태그 마커를 숨김) */
  player?: { x: number; y: number };
}

function activeMarkerPose(): MarkerPose | null {
  if (mapOpen && latestLocation && mapLocated && currentMapId !== null) {
    const loc = latestLocation;
    const player = (loc.player ? capturePointAtlas(loc.affine, loc.player.x, loc.player.y) : null) ?? captureCenterAtlas(loc.affine);
    return { mode: 'map', mapId: currentMapId, floor: lastFloor, affine: loc.affine, player: player ?? undefined };
  }
  if (minimapDataActive() && minimapAnchor && minimapTrack && minimapCircleCapture) {
    const scale = minimapScaleFor(minimapAnchor.mapId, minimapAnchor.floor);
    const pose = minimapPose(minimapAnchor, minimapTrack, scale, minimapCircleCapture);
    if (pose) return {
      mode: 'minimap', mapId: pose.mapId, floor: pose.floor, affine: pose.affine,
      circle: minimapCircleCapture, minimapScale: scale, player: pose.player,
    };
  }
  return null;
}

const markerTotals = new Map<number,number>();
let countsSignature = '';
function broadcastCountsState(): void {
  const mid = currentMapId ?? manualMapId;
  if (mid != null && !markerTotals.has(mid)) markerTotals.set(mid,persist.markerCountByMap(mid));
  const counts = mid == null ? null : {total:markerTotals.get(mid)!,collected:persist.getCollected(mid).size};
  const signature = JSON.stringify([persist.profileId,mid,counts]);
  if (signature !== countsSignature) { countsSignature=signature; broadcast('counts:set',counts); }
}
const candidateCache = new SpatialCache<ReturnType<Persist['markersInBBox']>[number]>();
let markerStateCache: { filters: Map<number,boolean>; hideDone: boolean; collected: Set<number>; favorites: Set<number> } | null = null;
// HoYoLAB 층 rect( atlas 좌표 [x0,y0,x1,y1] ). 지표 포즈에서 층 태그 마커를
// 허용할지 판정하는 데 쓴다(markerFloorVisible). 파일이 없으면 빈 맵으로 두어
// 기존 동작(층 태그 마커 숨김)을 유지한다.
let floorRectsById: Map<number, FloorRect> | null = null;
function loadFloorRects(): Map<number, FloorRect> {
  if (floorRectsById) return floorRectsById;
  floorRectsById = new Map();
  try {
    const rows = JSON.parse(fs.readFileSync(path.join(APP_ROOT, 'game-data', 'data', 'floors.json'), 'utf8')) as Array<{ id?: unknown; rect?: unknown }>;
    for (const row of rows) {
      const id = Number(row?.id);
      const rect = row?.rect;
      if (!Number.isSafeInteger(id) || id <= 0 || !Array.isArray(rect) || rect.length !== 4) continue;
      const vals = rect.map(Number);
      if (!vals.every(Number.isFinite) || vals[2] < vals[0] || vals[3] < vals[1]) continue;
      floorRectsById.set(id, [vals[0], vals[1], vals[2], vals[3]]);
    }
  } catch { /* 층 rect 로딩 실패 시 빈 맵 유지 */ }
  return floorRectsById;
}
let rosterSignature='';
let trackingPerformance: Record<string,unknown>={};
function pushMarkers(refresh = true): void {
  if(refresh){ candidateCache.clear(); markerStateCache=null; }
  if(refresh || !markerStateCache) broadcastCountsState();
  const pose = activeMarkerPose();
  if (!pose) {
    clearMinimapRoster();
    currentMarkers = [];
    minimapMarkerCount = 0;
    rosterSignature = '';
    broadcast('markers:set', []);
    return;
  }
  const minimap = pose.mode === 'minimap';
  // HoYoLAB 지도 창이 떠 있는 동안에는 미니맵 위 마커를 그리지 않는다.
  // 추적 좌표 자체(activeMarkerPose)는 계속 살아 있어 지도 창 중심 이동에 쓴다.
  if (minimap && hoyolabMapSuppressesMinimapMarkers()) {
    clearMinimapRoster();
    minimapMarkerCount = 0;
    if (currentMarkers.length > 0 || rosterSignature !== '') {
      currentMarkers = [];
      rosterSignature = '';
      broadcast('markers:set', []);
    }
    return;
  }
  const markerSize=persist.getSetting<{markerSize?:number}>('panel',{markerSize:1}).markerSize??1;
  const metrics = minimap ? minimapMarkerMetrics(markerSize) : markerMetrics(markerSize,markerZoomScale);
  const scale = minimap ? (pose.minimapScale ?? 1) : 1;
  const circleDip = minimap && pose.circle ? minimapCircleToDip(pose.circle,gameScale) : null;

  // 미니맵 fast path: 로스터가 유효하면 마커 목록을 다시 만들지 않고 로스터
  // 전체를 평행 이동하는 shift만 보낸다. 지도/배율/원/해상도/마커 크기가 그대로이고
  // 플레이어가 최근접 여유 안에 있으면 마커별 재투영이 필요 없다.
  if (minimap && !refresh && markerStateCache && circleDip && pose.player) {
    const roster = minimapRoster;
    if (roster && minimapRosterMatches(roster, pose, scale, markerSize, metrics)) {
      const shift = minimapMarkerShift(roster.origin, pose.player, roster.scale, roster.gameScale);
      if (shift && Math.hypot(shift.x, shift.y) <= MINIMAP_ROSTER_RECENTER_DIP) {
        minimapRosterShift = shift;
        const previousMinimapCount = minimapMarkerCount;
        refreshMinimapMarkerCount();
        broadcast('markers:shift', shift);
        if (minimapMarkerCount !== previousMinimapCount) broadcastMinimapState();
        return;
      }
    }
  }
  if (!minimap) clearMinimapRoster();

  if(!markerStateCache) markerStateCache={
    filters:persist.getLabelFilters(),
    hideDone:Boolean(persist.getSetting<{hideCollected?:boolean}>('panel',{hideCollected:false}).hideCollected),
    collected:persist.getCollected(pose.mapId), favorites:persist.getFavorites(pose.mapId),
  };
  const {filters,hideDone,collected:collectedIds,favorites:favoriteIds}=markerStateCache;
  const globalFilters=Object.fromEntries(filters);
  const regionalFilters=persist.getSetting<{regionFilters?:Record<string,boolean>}>('panel',{}).regionFilters??{};
  const { width, height } = gameContent;
  const list: MarkerRow[] = [];
  const viewport={width,height};
  const zones = minimap ? [] : [...gameHudExclusions(viewport),...(gamePanelRect?[gamePanelRect]:[]),...overlayOcclusions.map(r=>({x:r.x*width,y:r.y*height,width:r.width*width,height:r.height*height}))];
  const half=metrics.hitHalf+2;
  const rosterReachDip = minimap && circleDip ? minimapRosterReachDip(metrics, circleDip) : 0;
  const calibrationFieldForPose = !minimap && calibrationField && calibrationFieldKey === calibrationScopeKey(pose.mapId, pose.floor)
    ? calibrationField
    : null;
  const candidates = candidateCache.get(
    `${persist.profileId}:${pose.mapId}:${pose.floor}:${pose.mode}`,
    bboxForPose(pose, rosterReachDip),
    bounds=>persist.markersInBBox(pose.mapId,pose.floor,bounds),
  ).map(m => ({ ...m, map_id: pose.mapId }));
  let skippedFloor = 0, skippedFilter = 0, skippedDone = 0, skippedProject = 0, skippedClip = 0;
  let sample = '';
  for (const m of candidates) {
    if (!markerFloorVisible(m.floor_id, pose.floor, pose.player ?? null, m, loadFloorRects())) { skippedFloor++; continue; }
    const enabled = regionLabelEnabled(globalFilters, regionalFilters, m);
    if (!enabled) { skippedFilter++; continue; }
    if (minimap && !sample) {
      const sp = projectMarkerDip({x:m.x,y:m.y},pose.affine,gameScale);
      sample = `${m.label_id}/${m.area_id}@${Math.round(m.x)},${Math.round(m.y)}->${sp ? `${Math.round(sp.x)},${Math.round(sp.y)}` : 'null'}`;
    }
    const collected = collectedIds.has(m.point_id);
    if (collected && hideDone) { skippedDone++; continue; }
    // 표시용 atlas: 구조물 스냅 > 수집품 국소 필드 > 원본 HoYoLAB 좌표.
    let atlas = { x: m.x, y: m.y };
    if (!minimap) {
      const snap = calibrationSnapAtlas(m.point_id);
      if (snap) atlas = snap;
      else if (calibrationFieldForPose && isCollectibleLabel(m.label_id)) {
        const offset = calibrationFieldForPose.offsetAt(m.x, m.y);
        if (offset) atlas = { x: m.x + offset.dx, y: m.y + offset.dy };
      }
    }
    const p = projectMarkerDip(atlas,pose.affine,gameScale);
    if (!p) { skippedProject++; continue; }
    if (minimap) {
      // 가장자리에서 곧 보일 마커까지 미리 담는다. 실제 표시/클릭은 renderer가
      // 같은 visibleLimit 규칙으로 visibility를 토글한다.
      if (!circleDip || Math.hypot(p.x-circleDip.x,p.y-circleDip.y) > rosterReachDip) { skippedClip++; continue; }
    } else if (!markerVisible(p,viewport,zones,half)) continue;
    list.push({ map_id: m.map_id, point_id: m.point_id, label_id: m.label_id, atlas_x:atlas.x,atlas_y:atlas.y,x: p.x, y: p.y, collected, favorite: favoriteIds.has(m.point_id) });
  }
  // 게임에만 있는 구조물 아이콘(예: 도시 중앙 신상)은 음수 ID의 임시 마커로 추가한다.
  // DB에 저장하지 않고 1.5초 grace 안에서만 유지하며, 수집/즐겨찾기 대상이 아니다.
  if (!minimap) {
    for (const [pointId, entry] of syntheticByKey) {
      if (!regionLabelEnabled(globalFilters, regionalFilters, { map_id: pose.mapId, area_id: 0, label_id: entry.label_id })) continue;
      const p = projectMarkerDip(entry.atlas, pose.affine, gameScale);
      if (!p || !markerVisible(p, viewport, zones, half)) continue;
      list.push({
        map_id: pose.mapId, point_id: pointId, label_id: entry.label_id,
        atlas_x: entry.atlas.x, atlas_y: entry.atlas.y, x: p.x, y: p.y,
        collected: false, favorite: false, synthetic: true,
      });
    }
  }
  if (calibrationFieldForPose) calibrationFieldStats = calibrationFieldForPose.stats();
  const previousMinimapCount = minimapMarkerCount;
  currentMarkers = list;
  const signature=list.map(m=>`${m.map_id}:${m.point_id}:${m.label_id}:${m.atlas_x}:${m.atlas_y}:${m.collected}:${m.favorite}${minimap?'':`:${Math.round(m.x)}:${Math.round(m.y)}`}`).join('|');
  if (minimap && circleDip && pose.player && pose.circle) {
    minimapRoster = {
      mapId: pose.mapId, floor: pose.floor, scale, circle: pose.circle, circleDip,
      gameScale: { x: gameScale.x, y: gameScale.y },
      origin: { x: pose.player.x, y: pose.player.y },
      markers: list, markerSize,
      half: Math.max(metrics.radius, metrics.hitHalf) + 1,
      hitHalf: metrics.hitHalf,
      signature, builtAt: Date.now(),
    };
    minimapRosterShift = { x: 0, y: 0 };
    refreshMinimapMarkerCount();
  } else {
    clearMinimapRoster();
    minimapMarkerCount = 0;
  }
  const shouldBroadcast = minimap || refresh || signature !== rosterSignature;
  rosterSignature = signature;
  if (shouldBroadcast) {
    broadcast('markers:set', list);
    // 마커가 커서 아래 새로 나타난 경우에도 이동 없이 말풍선이 뜨도록 호버를 다시 주입한다.
    if (!minimap) sendOverlayHoverMove(true);
  }
  if (minimapRoster) broadcast('markers:shift', { x: 0, y: 0 });
  if (!minimap && list.length > 0 && !autoLogEveryMinute()) log(db, 'info', 'overlay', `마커 ${list.length}개 표시`);
  if (minimap) {
    // 보정 중에는 마커가 0개인지, 앵커/배율 문제인지 로그로 확인할 수 있게 한다.
    const logSig = `${pose.mapId}:${Math.round(pose.player?.x ?? 0)}:${Math.round(pose.player?.y ?? 0)}:${minimapMarkerCount}`;
    if (logSig !== lastMinimapMarkerLog && Date.now() - lastMinimapMarkerLogAt >= 2000) {
      lastMinimapMarkerLog = logSig;
      lastMinimapMarkerLogAt = Date.now();
      log(db, 'info', 'minimap', `마커 ${minimapMarkerCount}개 표시 (map=${pose.mapId} anchor=${Math.round(pose.player?.x ?? 0)},${Math.round(pose.player?.y ?? 0)} scale=${(pose.minimapScale ?? 1).toFixed(2)} circle=${Math.round(pose.circle?.radius ?? 0)} candidates=${candidates.length} roster=${list.length} skipFloor=${skippedFloor} skipFilter=${skippedFilter} skipDone=${skippedDone} skipProj=${skippedProject} skipClip=${skippedClip} hideDone=${hideDone} circleDip=${circleDip ? `${Math.round(circleDip.x)},${Math.round(circleDip.y)},${Math.round(circleDip.radius)}` : 'null'} gameScale=${gameScale.x.toFixed(3)},${gameScale.y.toFixed(3)} sample=${sample || '-'})`);
    }
    if (minimapMarkerCount !== previousMinimapCount) broadcastMinimapState();
  }
}

let lastMarkerLogAt = 0;
function autoLogEveryMinute(): boolean {
  const now = Date.now();
  if (now - lastMarkerLogAt < 60000) return true;
  lastMarkerLogAt = now;
  return false;
}

function bboxForPose(pose: MarkerPose, minimapReachDip = 0) {
  if (pose.mode === 'map') {
    return viewBBox({ width: gameContent.width, height: gameContent.height }, pose.affine, gameScale, 128);
  }
  const scale = pose.minimapScale ?? 1;
  // 로스터 여유(DIP)를 atlas px로 환산한다. scale은 atlas/capture, gameScale은 capture/DIP.
  const reachAtlas = minimapReachDip * scale * Math.max(Math.abs(gameScale.x), Math.abs(gameScale.y));
  const radius = (pose.circle?.radius ?? 0) * scale + reachAtlas + 64;
  const px = pose.player?.x ?? 0;
  const py = pose.player?.y ?? 0;
  return { x0: px - radius, y0: py - radius, x1: px + radius, y1: py + radius };
}

// ==================== 창 생성 ====================

/** 디버그: 오버레이 창을 화면 캡처에 포함할지. 기본값은 캡처 제외. */
function captureOverlayEnabled(): boolean {
  return persist.getSetting<boolean>(CAPTURE_OVERLAY_SETTING, false) === true;
}

/** 저장된 디버그 설정을 캡처 대상 창(오버레이·HoYoLAB 지도 창)에 즉시 반영한다. */
function applyOverlayContentProtection(): void {
  const protect = !captureOverlayEnabled();
  if (overlay && !overlay.isDestroyed()) overlay.setContentProtection(protect);
  if (hoyolabMapWin && !hoyolabMapWin.isDestroyed()) hoyolabMapWin.setContentProtection(protect);
  if (hoyolabManagerShell && !hoyolabManagerShell.isDestroyed()) hoyolabManagerShell.setContentProtection(protect);
}

function createOverlay(): void {
  overlay = new BrowserWindow(overlayWindowOptions(gameContent,path.join(APP_ROOT,'dist','main','preload.js')));
  // Windows는 Electron의 focusable:false(WS_EX_NOACTIVATE)가 활성화 방지를 담당한다.
  // 헬퍼는 스타일 재강조가 전부이므로 실패해도 입력을 차단하지 않고 경고만 남긴다(fail-open).
  // macOS는 네이티브 활성화 방지가 필수라 기존대로 fail-closed다.
  overlayActivationProtection = process.platform === 'win32' ? {ok:true} : {ok:false};
  applyOverlayProtection(0);
  overlay.setAlwaysOnTop(true, 'screen-saver');
  // Windows excludes the overlay from supported desktop-capture paths. macOS
  // captures the selected CGWindow itself, never the composited screen.
  // 디버그 설정이 켜져 있으면 마커 위치 확인을 위해 캡처에 포함한다.
  overlay.setContentProtection(!captureOverlayEnabled());
  if (captureOverlayEnabled()) log(db, 'warn', 'overlay', '디버그: 오버레이 캡처 허용이 켜져 있습니다.');
  // forward:true — 클릭은 게임으로 통과시키면서 마우스 이동만 렌더러에 전달해
  // 마커 호버 말풍선이 조합키 없이도 동작하게 한다(macOS/Windows 지원).
  overlay.setIgnoreMouseEvents(true, { forward: true });
  if (process.platform === 'darwin') {
    overlay.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    overlay.setHiddenInMissionControl(true);
  }
  overlay.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  overlay.webContents.on('will-navigate', (e) => e.preventDefault());
  overlay.webContents.on('preload-error', (_e, _f, err) => log(db, 'error', 'overlay', `preload 실패: ${String(err)}`));
  overlay.webContents.on('ipc-message', (_e, channel, ...args) => {
    if (channel === 'overlay:input_targets') {
      const p = args[0] as { rects?: Array<{ x: number; y: number; width: number; height: number }>; markerKeys?: string[]; occlusions?: import('./protocol').RectF[] } | Array<{ x: number; y: number; width: number; height: number }>;
      // 클리핑(화면밖·패널 가림·스크롤 절단) 결과로 등록되는 실제 히트 rect와
      // 등록된 마커 정체 집합. 마커 route는 이 집합을 재검증한다.
      const rects = Array.isArray(p) ? p : p?.rects;
      if (!Array.isArray(rects)) return;
      inputTargets = rects
        .filter((r: unknown) => {
          const t = r as { x: number; y: number; width: number; height: number };
          return Number.isFinite(t.x) && Number.isFinite(t.y) && t.width > 0 && t.height > 0;
        });
      if (!Array.isArray(p) && Array.isArray(p.occlusions)) {
        const occlusions=p.occlusions.filter(r => [r.x, r.y, r.width, r.height].every(v => Number.isFinite(v) && v >= 0 && v <= 1)).slice(0, 64);
        engineHandleRef?.client.setMasks(occlusions);
        const signature=JSON.stringify(occlusions);
        if(signature!==occlusionSignature){
          overlayOcclusions=occlusions;occlusionSignature=signature;
          if(mapLocated && latestLocation)pushMarkers(false);
        }
      }
      if (!Array.isArray(p) && Array.isArray(p?.markerKeys)) {
        registeredMarkerKeys = new Set((p as { markerKeys: string[] }).markerKeys.filter((k) => typeof k === 'string'));
      }
    } else if (channel === 'overlay:ready') {
      // 렌더러가 새로 뜨면 DOM 호버 상태도 초기화된다. 다음 tick에 강제로 다시 주입한다.
      lastHoverMove = null;
      showOverlayIfMapOpen();
    }
  });
  overlay.webContents.on('render-process-gone', (_e, d) => console.error('RENDER_GONE', JSON.stringify(d)));
  overlay.webContents.on('did-fail-load', (_e, code, desc) => console.error('DID_FAIL_LOAD', code, desc));
  void overlay.loadURL(new URL(`${asRendererUrl()}?window=overlay`).href);
  overlay.hide();
}

function asRendererUrl(): string {
  return `file://${path.join(APP_ROOT, 'dist', 'renderer', 'index.html')}`;
}

/**
 * Windows 오버레이 활성화 방지 헬퍼를 비동기로 적용한다(최대 3회 재시도).
 * - SetWindowLongPtr은 대상 창 메시지 루프가 살아 있어야 끝나므로 메인 스레드를 막지 않는다.
 * - Windows에서 최종 실패 시에도 입력은 계속 허용하고 경고만 표시한다(fail-open).
 */
function applyOverlayProtection(attempt: number): void {
  if (!overlay || overlay.isDestroyed()) return;
  void protectOverlayActivation(overlay, path.join(APP_ROOT, 'native')).then(result => {
    if (shuttingDown || !overlay || overlay.isDestroyed()) return;
    if (result.ok) {
      overlayActivationProtection = {ok: true};
      log(db, 'info', 'input', `오버레이 활성화 보호 적용${attempt > 0 ? ` (재시도 ${attempt} 성공)` : ''}`);
      updateInput();
      broadcastInputState(true);
      return;
    }
    const maxAttempts = 3;
    if (process.platform === 'win32' && attempt < maxAttempts) {
      log(db, 'warn', 'input', `오버레이 활성화 보호 실패(${attempt + 1}/${maxAttempts}): ${result.error} — 재시도`);
      setTimeout(() => { if (!shuttingDown) applyOverlayProtection(attempt + 1); }, 1000 * (attempt + 1));
      return;
    }
    if (process.platform === 'win32') {
      overlayActivationProtection = {ok: true, error: result.error};
      log(db, 'warn', 'input', `오버레이 활성화 보호를 적용하지 못했지만 입력은 계속 동작합니다: ${result.error}`);
    } else {
      overlayActivationProtection = result;
      log(db, 'error', 'input', result.error!);
    }
    updateInput();
    broadcastInputState(true);
  });
}

function showOverlayIfMapOpen(): void {
  if (mapOpen) showOverlay();
}

function showControlWindow(): void {
  if (!mainWin || mainWin.isDestroyed()) {
    createMainWindow();
    return;
  }
  if (mainWin.isMinimized()) mainWin.restore();
  if (process.platform === 'darwin') {
    // 다른 Space/전체 화면 게임 위에서도 메뉴 막대 클릭 한 번에 앞으로 오도록
    // 잠시 모든 Space에 표시하고 최상위로 올린 뒤 원래 상태로 되돌린다.
    mainWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    mainWin.setAlwaysOnTop(true, 'floating');
  }
  mainWin.show();
  mainWin.moveTop();
  mainWin.focus();
  // macOS 메뉴 막대 앱(dock 숨김)은 app.focus가 있어야 다른 앱/전체 화면 위로 올라온다.
  if (!fixtureMode && process.platform === 'darwin') app.focus({ steal: true });
  if (process.platform === 'darwin') {
    setTimeout(() => {
      if (!mainWin || mainWin.isDestroyed()) return;
      mainWin.setAlwaysOnTop(false);
      mainWin.setVisibleOnAllWorkspaces(false);
    }, 600);
  }
}

function createMainWindow(): void {
  if (mainWin && !mainWin.isDestroyed()) { showControlWindow(); return; }
  mainWin = new BrowserWindow({
    width: 720, height: 680, show: false,
    title: 'Genshin Overlay',
    webPreferences: { nodeIntegration: false, contextIsolation: true, preload: path.join(APP_ROOT, 'dist', 'main', 'preload.js') },
  });
  mainWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  void mainWin.loadURL(new URL(`${asRendererUrl()}?window=control`).href);
  mainWin.show();
  mainWin.focus();
  if (!fixtureMode && process.platform === 'darwin') app.focus({ steal: true });
  if(!previewMonitor)previewMonitor=setInterval(()=>{if(!fixtureMode && previewsEnabled && mainWin && !mainWin.isDestroyed() && mainWin.isVisible() && !mainWin.isMinimized())engineHandleRef?.client.listWindows();},5000);
  const refreshMinimapOverlay = (): void => {
    broadcastMinimapState();
    if (minimapDataActive()) showOverlay();
    else if (!(mapOpen && gameWindowReady)) hideOverlay();
  };
  // 설정 창이 앞으로 오면 게임 창이 inactive/not_visible로 바뀌어도 마지막
  // 미니맵 포즈를 유지한다. 설정 창을 닫으면 게임이 활성일 때만 오버레이를 남긴다.
  mainWin.on('focus', () => { refreshMinimapOverlay(); setTimeout(refreshMinimapOverlay, 150); });
  mainWin.on('blur', refreshMinimapOverlay);
  mainWin.on('closed', () => { previewsEnabled=false;windowThumbnails.clear(); mainWin = undefined; broadcastMinimapState(); if(!mapOpen && !gameWindowReady) hideOverlay(); });
  mainWin.on('hide',()=>windowThumbnails.clear(true));
  mainWin.on('minimize',()=>windowThumbnails.clear(true));
}

// ==================== HoYoLAB 지도 창 제어 ====================

function hoyolabMapEnabled(): boolean {
  try { return persist.getSetting<boolean>(HOYOLAB_MAP_SETTING, false) === true; } catch { return false; }
}

function hoyolabMapOpen(): boolean {
  return Boolean(hoyolabMapWin && !hoyolabMapWin.isDestroyed());
}

function hoyolabMapVisible(): boolean {
  return Boolean(hoyolabMapWin && !hoyolabMapWin.isDestroyed() && hoyolabMapWin.isVisible());
}

function hoyolabMapFollowGame(): boolean {
  try { return persist.getSetting<boolean>(HOYOLAB_MAP_FOLLOW_SETTING, true) !== false; } catch { return true; }
}

function hoyolabMapOpacity(): number {
  try {
    return sanitizeHoyolabMapOpacity(
      persist.getSetting<number>(HOYOLAB_MAP_OPACITY_SETTING, HOYOLAB_MAP_DEFAULT_OPACITY),
    );
  } catch {
    return HOYOLAB_MAP_DEFAULT_OPACITY;
  }
}

function applyHoyolabMapOpacity(win: BaseWindow, opacity = hoyolabMapOpacity()): void {
  try { win.setOpacity(opacity); } catch (error) {
    log(db, 'warn', 'hoyolab-map', `지도 창 불투명도 적용 실패: ${String(error)}`);
  }
}

/** 페이지의 접기/펼치기 버튼 상태(아이콘/표시 여부)를 공유 preload를 통해 갱신한다. */
function sendHoyolabCollapseState(): void {
  const wc = hoyolabWebContents();
  if (!wc || wc.isDestroyed() || wc.isLoading()) return;
  try {
    wc.send('hoyolab_map:collapse_state', {
      type: 'collapse_state',
      collapsed: hoyolabMapCollapsed,
      hidden: hoyolabManagerMode,
    });
  } catch { /* page may be navigating */ }
}

/** 접힌 오버레이 셸은 투명하게 두어 페이지 내용 없이 맨 위 버튼만 보이게 한다. */
function applyHoyolabCollapseVisuals(): void {
  const hidePage = hoyolabMapCollapsed && !hoyolabManagerMode;
  const view = hoyolabView;
  if (view && !view.webContents.isDestroyed()) {
    try { view.setBackgroundColor(hidePage ? '#00000000' : HOYOLAB_VIEW_BACKGROUND); } catch { /* ignore */ }
  }
  const win = hoyolabMapWin;
  if (win && !win.isDestroyed()) {
    try { win.setBackgroundColor(hidePage ? '#00000000' : HOYOLAB_VIEW_BACKGROUND); } catch { /* ignore */ }
  }
}

/** 게임 UI(큰 지도/미니맵) 기준으로 지도 창의 화면 위치를 계산한다. */
function hoyolabWindowInteractive(): boolean {
  return hoyolabMapInteraction || hoyolabManagerMode;
}

function hoyolabMapFollowTarget(): WindowBounds | null {
  if (!hoyolabMapFollowGame() || hoyolabWindowInteractive()) return null;
  const win = hoyolabMapWin;
  if (!win || win.isDestroyed() || !win.isVisible()) return null;
  // 창을 드래그하는 동안 게임이 잠깐 inactive로 보고되어도 마지막 content rect는
  // 유효하다. 최소화/숨김만 제외해 위치 추적이 끊기지 않게 한다.
  if (!gameWindowReady && !gameWindowVisible) return null;
  if (![gameContent.x, gameContent.y, gameContent.width, gameContent.height].every((v) => Number.isFinite(v))) return null;
  if (gameContent.width < 64 || gameContent.height < 64) return null;
  let current: WindowBounds;
  try { current = win.getBounds(); } catch { return null; }
  let workArea: WindowBounds | null = null;
  try {
    workArea = screen.getDisplayMatching({ x: gameContent.x, y: gameContent.y, width: gameContent.width, height: gameContent.height }).workArea;
  } catch { /* ignore */ }
  const collapsed = hoyolabMapCollapsed && hoyolabMapExpandedBounds;
  const expanded = collapsed ? hoyolabMapExpandedBounds! : current;
  const placed = placeHoyolabMapWindow({
    game: gameContent,
    mapOpen,
    // 접힌 동안에도 펼친 창 크기를 기준으로 위치를 계산해 위쪽 가장자리를
    // 유지한다. 셸 높이만 접힌 높이로 바꾼다.
    size: { width: expanded.width, height: expanded.height },
    workArea,
  });
  if (!placed) return null;
  return collapsed
    ? {
      x: placed.x,
      // 접힌 동안에도 셸을 펼친 창의 왼쪽 가장자리 세로 중앙에 둔다.
      // 버튼은 셸 안 같은 자리(왼쪽 위)에 그려져 화면상 위치가 변하지 않는다.
      // 폭은 버튼 폭만 남겨 버튼 오른쪽 영역 클릭은 게임 창으로 통과시킨다.
      y: Math.round(placed.y + (expanded.height - HOYOLAB_MAP_COLLAPSED_HEIGHT) / 2),
      width: HOYOLAB_MAP_COLLAPSED_WIDTH,
      height: HOYOLAB_MAP_COLLAPSED_HEIGHT,
    }
    : placed;
}

/** 게임 창 이동/지도 개폐/미니맵 위치 변화에 지도 창을 맞춘다. */
function applyHoyolabMapFollow(force = false): void {
  const win = hoyolabMapWin;
  if (!win || win.isDestroyed() || !win.isVisible() || hoyolabWindowInteractive()) return;
  const target = hoyolabMapFollowTarget();
  if (!target) return;
  let current: WindowBounds;
  try { current = win.getBounds(); } catch { return; }
  const unchanged = Math.abs(target.x - current.x) <= 1
    && Math.abs(target.y - current.y) <= 1
    && Math.abs(target.width - current.width) <= 1
    && Math.abs(target.height - current.height) <= 1;
  if (!force && unchanged) return;
  if (hoyolabMapCollapsed && hoyolabMapExpandedBounds) {
    // 접힌 셸은 펼친 창의 세로 중앙에 놓이므로, 펼친 창의 위쪽 좌표를
    // 되돌려 보존한다(접힘/펼침 사이 버튼 화면 위치 유지).
    const offset = Math.round((hoyolabMapExpandedBounds.height - HOYOLAB_MAP_COLLAPSED_HEIGHT) / 2);
    hoyolabMapExpandedBounds = { ...hoyolabMapExpandedBounds, x: target.x, y: target.y - offset };
  }
  try {
    win.setBounds(target, false);
    if (hoyolabMapCollapsed) syncHoyolabViewBounds();
  } catch (error) {
    log(db, 'warn', 'hoyolab-map', `지도 창 위치 이동 실패: ${String(error)}`);
  }
}

/** 크기 슬라이더를 조절하는 동안 지도 창을 잠시 보여 주기 위한 상태. */
function hoyolabMapSizePreviewActive(): boolean {
  return Date.now() < hoyolabMapSizePreviewUntil;
}

function clearHoyolabMapSizePreview(): void {
  if (hoyolabMapSizePreviewTimer) {
    clearTimeout(hoyolabMapSizePreviewTimer);
    hoyolabMapSizePreviewTimer = undefined;
  }
  hoyolabMapSizePreviewUntil = 0;
}

/**
 * 슬라이더를 조절하는 동안에는 캡처 중지/큰 지도 상태와 무관하게 지도 창을
 * 보여 준다. 마지막 조절 후 durationMs가 지나면 평소 표시 규칙으로 돌아간다.
 */
function showHoyolabMapSizePreview(durationMs = 2200): void {
  const win = hoyolabMapWin;
  if (!win || win.isDestroyed()) return;
  if (hoyolabManagerMode) {
    // 같은 페이지가 관리용 일반 창에 붙어 있는 동안에는 빈 오버레이 셸을 띄우지 않는다.
    broadcastHoyolabMapState(true);
    return;
  }
  // 게임이 최소화된 동안에는 크기 미리보기로도 오버레이 지도를 띄우지 않는다.
  if (gameWindowMinimized) {
    broadcastHoyolabMapState(true);
    return;
  }
  const holdMs = Math.max(0, durationMs);
  hoyolabMapSizePreviewUntil = Date.now() + holdMs;
  if (hoyolabMapSizePreviewTimer) clearTimeout(hoyolabMapSizePreviewTimer);
  hoyolabMapSizePreviewTimer = setTimeout(() => {
    hoyolabMapSizePreviewTimer = undefined;
    hoyolabMapSizePreviewUntil = 0;
    syncHoyolabMapVisibility();
    broadcastHoyolabMapState(true);
  }, holdMs + 80);
  if (!win.isVisible()) {
    try { win.showInactive(); } catch { /* window may be closing */ }
  }
  broadcastHoyolabMapState(true);
}

/** 캡처 중이 아니거나 설정이 꺼졌거나 게임 큰 지도가 열려 있으면 숨기고, 월드 캡처 중에만 보여 준다. */
function syncHoyolabMapVisibility(): void {
  const win = hoyolabMapWin;
  if (!win || win.isDestroyed() || shuttingDown) return;
  const preview = hoyolabMapSizePreviewActive();
  const normalVisible = shouldShowHoyolabMapWindow({
    enabled: hoyolabMapEnabled(),
    captureStarted: startRequested,
    explicitOpen: hoyolabMapExplicitlyOpen,
    mapOpen,
    preview: false,
    gameMinimized: gameWindowMinimized,
  });
  const overlayShouldShow = shouldShowHoyolabMapWindow({
    enabled: hoyolabMapEnabled(),
    captureStarted: startRequested,
    explicitOpen: hoyolabMapExplicitlyOpen,
    mapOpen,
    preview,
    gameMinimized: gameWindowMinimized,
  });
  // 같은 페이지를 관리용 일반 창에 붙인 동안에는 오버레이 셸을 숨긴다.
  const shouldShow = !hoyolabManagerMode && overlayShouldShow;
  const trackingAllowed = normalVisible && !hoyolabManagerMode;
  if (!trackingAllowed) {
    if (hoyolabMapInteraction && !hoyolabManagerMode) stopHoyolabMapInteraction(false);
    void setHoyolabPageMarker(minimapHeadingDeg, false);
    notifyEngineMinimapSelfCheck(false);
    stopHoyolabMapTracking();
  }
  if (!shouldShow) {
    if (win.isVisible()) win.hide();
    return;
  }
  if (!win.isVisible()) {
    if (hoyolabManagerMode) win.show();
    else win.showInactive();
    if (normalVisible && !hoyolabManagerMode) applyHoyolabMapFollow(true);
  }
  if (trackingAllowed && !hoyolabMapTimer) {
    startHoyolabMapTracking();
    notifyEngineMinimapSelfCheck(true);
  }
}

// ==================== HoYoLAB 관리 창 ====================

function hoyolabManagerOpen(): boolean {
  // 관리 창은 오버레이 지도 창과 같은 HoYoLAB 페이지(view)를 쓴다.
  return Boolean(hoyolabView && !hoyolabView.webContents.isDestroyed());
}

function hoyolabManagerVisible(): boolean {
  return Boolean(
    hoyolabManagerMode
    && hoyolabManagerShell
    && !hoyolabManagerShell.isDestroyed()
    && hoyolabManagerShell.isVisible(),
  );
}

function clearHoyolabMapAccountState(): void {
  hoyolabMapAccount = null;
  hoyolabMapAccountName = null;
  hoyolabMapSessionSource = null;
}

function resolveHoyolabManagerWaiters(ok: boolean): void {
  for (const waiter of [...hoyolabManagerReadyWaiters]) waiter.resolve(ok);
}

/** 공유 HoYoLAB 페이지 어댑터와 메인 프로세스의 직접 호출 트랜스포트. */
const hoyolabManagerTransport = createHoyolabManagerTransport({
  // webContents.isLoading()은 지도 타일/하위 프레임 로딩에도 true가 될 수 있어
  // 실제 어댑터 준비 플래그(로드 시작 시 false, 주입 완료 시 true)만 본다.
  isReady: () => Boolean(hoyolabWebContents() && hoyolabManagerReady),
  execute: async (script: string): Promise<unknown> => {
    const wc = hoyolabWebContents();
    if (!wc) throw new Error('HoYoLAB 지도 창이 열려 있지 않습니다.');
    return wc.executeJavaScript(script, true);
  },
});

function loadHoyolabManagerAdapterScript(): string {
  if (hoyolabManagerAdapterScript !== null) return hoyolabManagerAdapterScript;
  const file = path.join(__dirname, 'hoyolab-manager-adapter.js');
  try {
    hoyolabManagerAdapterScript = fs.readFileSync(file, 'utf8');
  } catch (error) {
    throw new Error(`관리 창 어댑터를 읽지 못했습니다(${file}): ${String(error).slice(0, 160)}`);
  }
  return hoyolabManagerAdapterScript;
}

function isAllowedHoyolabManagerUrl(url: string): boolean {
  return isAllowedHoyolabUrl(url) || isAllowedHoyolabAuthUrl(url);
}

/** 관리 창 어댑터는 HoYoLAB 인터랙티브 지도 페이지에서만 동작한다. */
function isHoyolabManagerMapUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:'
      && parsed.hostname === 'act.hoyolab.com'
      && parsed.pathname.startsWith('/ys/app/interactive-map/');
  } catch {
    return false;
  }
}

/** HoYoLAB 페이지와 OAuth 팝업의 이동/새 창 정책과 UA( Electron 제거 )를 설정한다. */
function configureHoyolabManagerContents(wc: Electron.WebContents, isPopup = false): void {
  wc.setUserAgent(wc.getUserAgent().replace(/ Electron\/\S+/, ''));
  wc.setWindowOpenHandler(({ url }) => {
    if (!isAllowedHoyolabManagerUrl(url)) {
      log(db, 'warn', 'hoyolab-manager', `HoYoLAB 외부 팝업 차단: ${url.slice(0, 160)}`);
      return { action: 'deny' };
    }
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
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
      },
    };
  });
  const blockExternal = (event: Electron.Event, url: string): void => {
    if (isAllowedHoyolabManagerUrl(url)) return;
    event.preventDefault();
    log(db, 'warn', 'hoyolab-manager', `HoYoLAB 외부 이동 차단: ${url.slice(0, 160)}`);
  };
  wc.on('will-navigate', blockExternal);
  wc.on('will-redirect', blockExternal);
  if (!isPopup) {
    wc.on('did-create-window', (child) => {
      configureHoyolabManagerContents(child.webContents, true);
    });
  }
}

function failHoyolabManagerReady(error: string): void {
  hoyolabManagerReady = false;
  hoyolabManagerLoading = false;
  hoyolabManagerLastError = error;
  if (sync) sync.clearTransport();
  hoyolabFilterSyncState.resetSource('mapWindow');
  clearHoyolabMapAccountState();
  resolveHoyolabManagerWaiters(false);
  broadcastHoyolabMapState(true);
}

async function installHoyolabManagerAdapter(view: WebContentsView): Promise<void> {
  const wc = view.webContents;
  if (wc.isDestroyed()) return;
  const seq = hoyolabManagerNavigationSeq;
  let url = '';
  try { url = wc.getURL(); } catch { /* ignore */ }
  if (!url || !isAllowedHoyolabUrl(url)) {
    failHoyolabManagerReady('HoYoLAB 페이지가 허용된 페이지가 아닙니다.');
    return;
  }
  if (!isHoyolabManagerMapUrl(url)) {
    // 로그인/OAuth 페이지 등 지도가 아닌 허용 페이지에서는 어댑터를 주입하지 않는다.
    // 지도로 돌아오면 did-finish-load에서 다시 준비한다.
    log(db, 'info', 'hoyolab-manager', `HoYoLAB 페이지가 지도 페이지가 아닌 화면입니다(어댑터 대기): ${url.slice(0, 160)}`);
    hoyolabManagerReady = false;
    hoyolabManagerLoading = false;
    hoyolabManagerLastError = null;
    if (sync) sync.clearTransport();
    hoyolabFilterSyncState.resetSource('mapWindow');
    clearHoyolabMapAccountState();
    broadcastHoyolabMapState(true);
    return;
  }
  try {
    const installed = await wc.executeJavaScript(
      `Boolean(window.__genshinOverlayHoyolabManager && window.__genshinOverlayHoyolabManager.version === 1)`,
      true,
    );
    if (!installed) await wc.executeJavaScript(loadHoyolabManagerAdapterScript(), true);
  } catch (error) {
    if (hoyolabView === view && !wc.isDestroyed() && seq === hoyolabManagerNavigationSeq) {
      const message = `HoYoLAB 페이지 준비 실패: ${String(error).slice(0, 180)}`;
      log(db, 'warn', 'hoyolab-manager', message);
      failHoyolabManagerReady(message);
    }
    return;
  }
  // 주입 도중 새 메인 프레임 이동이 시작됐다면 그 페이지의 did-finish-load에서 다시 준비한다.
  if (hoyolabView !== view || wc.isDestroyed() || seq !== hoyolabManagerNavigationSeq) return;
  hoyolabManagerReady = true;
  hoyolabManagerLoading = false;
  hoyolabManagerLastError = null;
  sync.setTransport(hoyolabManagerTransport);
  hoyolabFilterSyncState.resetSource('mapWindow');
  resolveHoyolabManagerWaiters(true);
  broadcastHoyolabMapState(true);
  log(db, 'info', 'hoyolab-manager', 'HoYoLAB 지도 페이지 준비됨(어댑터 주입)');
  // 페이지 초기화(Vuex/로그인 SDK)가 끝난 뒤 계정과 표시 선택을 한 번 읽는다.
  setTimeout(() => {
    if (hoyolabView !== view || !hoyolabManagerReady || shuttingDown) return;
    void (async () => {
      const result = await refreshHoyolabMapAccount('manager').catch(() => null);
      if (hoyolabView !== view || !hoyolabManagerReady) return;
      if (result?.ok) sync.scheduleFlush();
      maybeFocusBrowserMap({ force: true, requireSetting: true });
      void snapshotHoyolabManagerLabelFiltersOnce(view);
    })();
  }, 1000);
}

function ensureHoyolabManagerShell(): BaseWindow | null {
  if (fixtureMode) return null;
  if (hoyolabManagerShell && !hoyolabManagerShell.isDestroyed()) return hoyolabManagerShell;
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
    backgroundColor: HOYOLAB_VIEW_BACKGROUND,
    autoHideMenuBar: true,
  });
  hoyolabManagerShell = shell;
  shell.on('resize', () => { if (hoyolabViewShell === shell) syncHoyolabViewBounds(); });
  shell.on('show', () => {
    if (hoyolabViewShell === shell) syncHoyolabViewBounds();
    broadcastHoyolabMapState(true);
  });
  shell.on('hide', () => broadcastHoyolabMapState(true));
  shell.on('close', (event) => {
    if (shuttingDown || hoyolabMapDestroying) return;
    event.preventDefault();
    exitHoyolabManagerMode(true);
  });
  shell.on('closed', () => {
    if (hoyolabManagerShell === shell) hoyolabManagerShell = undefined;
    broadcastHoyolabMapState(true);
  });
  log(db, 'info', 'hoyolab-manager', `HoYoLAB 관리 셸 생성 ${width}x${height} frame=true`);
  return shell;
}

async function focusHoyolabManagerWindow(): Promise<void> {
  const shell = hoyolabManagerShell;
  if (!shell || shell.isDestroyed()) return;
  try {
    if (shell.isMinimized()) shell.restore();
    if (!shell.isVisible()) shell.show();
    shell.focus();
    hoyolabWebContents()?.focus();
    if (process.platform === 'darwin') app.focus({ steal: true });
  } catch (error) {
    log(db, 'warn', 'hoyolab-map', `HoYoLAB 관리 창 포커스 실패: ${String(error)}`);
  }
}

function exitHoyolabManagerMode(logChange = false): void {
  if (!hoyolabManagerMode) return;
  hoyolabManagerMode = false;
  if (hoyolabMapInteractionTimer) {
    clearTimeout(hoyolabMapInteractionTimer);
    hoyolabMapInteractionTimer = undefined;
  }
  if (hoyolabMapInteraction) {
    hoyolabMapInteraction = false;
    invalidateHoyolabAreaSelection();
  }
  const shell = hoyolabManagerShell;
  if (shell && !shell.isDestroyed() && shell.isVisible()) shell.hide();
  // 같은 페이지를 오버레이 셸로 되돌린다. 오버레이 표시 규칙에 따라 보이거나 숨는다.
  const overlay = hoyolabMapWin;
  if (overlay && !overlay.isDestroyed()) attachHoyolabViewToShell(overlay);
  sendHoyolabCollapseState();
  syncHoyolabMapVisibility();
  if (logChange) log(db, 'info', 'hoyolab-manager', 'HoYoLAB 관리 모드 종료(공유 페이지 유지)');
  broadcastHoyolabMapState(true);
}

function openHoyolabManagerWindow(focus = true): { ok: boolean; open?: boolean; visible?: boolean; ready?: boolean; error?: string } {
  if (fixtureMode) return { ok: false, error: 'fixture 모드에서는 HoYoLAB 관리 창을 열지 않습니다.' };
  // 같은 HoYoLAB 페이지(view)를 관리용 일반 창 셸에 옮겨 붙인다.
  if (!hoyolabView || hoyolabView.webContents.isDestroyed()) {
    if (!createHoyolabMapWindow()) return { ok: false, error: 'HoYoLAB 지도 페이지를 만들지 못했습니다.' };
  }
  const shell = ensureHoyolabManagerShell();
  if (!shell) return { ok: false, error: 'HoYoLAB 관리 창을 만들지 못했습니다.' };
  hoyolabManagerMode = true;
  if (hoyolabMapInteraction) {
    if (hoyolabMapInteractionTimer) {
      clearTimeout(hoyolabMapInteractionTimer);
      hoyolabMapInteractionTimer = undefined;
    }
    hoyolabMapInteraction = false;
    invalidateHoyolabAreaSelection();
  }
  if (hoyolabMapWin && !hoyolabMapWin.isDestroyed() && hoyolabMapWin.isVisible()) hoyolabMapWin.hide();
  attachHoyolabViewToShell(shell);
  sendHoyolabCollapseState();
  syncHoyolabMapVisibility();
  if (focus) {
    try {
      if (shell.isMinimized()) shell.restore();
      if (!shell.isVisible()) shell.show();
      shell.focus();
      hoyolabWebContents()?.focus();
      if (process.platform === 'darwin') app.focus({ steal: true });
    } catch { /* window may be closing */ }
  }
  broadcastHoyolabMapState(true);
  return { ok: true, open: true, visible: hoyolabManagerVisible(), ready: hoyolabManagerReady };
}

function waitForHoyolabManagerReady(_owner: unknown, timeoutMs = 20000): Promise<boolean> {
  if (!hoyolabPageAlive()) return Promise.resolve(false);
  if (hoyolabManagerReady) return Promise.resolve(true);
  return new Promise((resolve) => {
    const waiter = {
      timer: undefined as unknown as NodeJS.Timeout,
      resolve: (ok: boolean) => {
        clearTimeout(waiter.timer);
        hoyolabManagerReadyWaiters.delete(waiter);
        resolve(ok);
      },
    };
    waiter.timer = setTimeout(() => waiter.resolve(false), timeoutMs);
    hoyolabManagerReadyWaiters.add(waiter);
  });
}

/** 사용자가 설정 창에서 시작한 원격 작업 전에 같은 HoYoLAB 창을 관리 모드로 열고 어댑터 준비를 기다린다. */
async function ensureHoyolabManagerReady(timeoutMs = 20000): Promise<{ ok: boolean; error?: string }> {
  const opened = openHoyolabManagerWindow(true);
  if (!opened.ok) return { ok: false, error: opened.error };
  const win = hoyolabManagerShell ?? hoyolabMapWin;
  if (!win) return { ok: false, error: 'HoYoLAB 지도 창을 만들지 못했습니다.' };
  if (hoyolabManagerReady) return { ok: true };
  const ready = await waitForHoyolabManagerReady(win, timeoutMs);
  if (!ready) {
    return {
      ok: false,
      error: hoyolabManagerLastError ?? 'HoYoLAB 지도 페이지가 준비되지 않았습니다. 페이지가 열릴 때까지 기다린 뒤 다시 시도해 주세요.',
    };
  }
  return { ok: true };
}

/** 관리 창의 실제 로그인 계정을 확인해 지도/동기화 상태에 반영한다. */
async function refreshHoyolabMapAccount(source: 'manager' | 'manual' = 'manual'): Promise<{ ok: boolean; account?: string; name?: string | null; error?: string; retcode?: number }> {
  const result = await sync.fetchAccount();
  if (!result) {
    const error = sync.status.last_error ?? 'HoYoLAB 관리 창 계정 응답이 없습니다.';
    if (source === 'manager') {
      clearHoyolabMapAccountState();
      broadcastHoyolabMapState(true);
    }
    return { ok: false, error };
  }
  if (!result.ok) {
    clearHoyolabMapAccountState();
    hoyolabMapLastError = result.error ?? 'HoYoLAB 계정 확인 실패';
    broadcastHoyolabMapState(true);
    return { ok: false, error: hoyolabMapLastError };
  }
  if (!result.account) {
    clearHoyolabMapAccountState();
    broadcastHoyolabMapState(true);
    return {
      ok: false,
      error: result.diagnostic
        ? `HoYoLAB에 로그인되어 있지 않습니다. (${result.diagnostic.slice(0, 120)})`
        : 'HoYoLAB에 로그인되어 있지 않습니다. 관리 창에서 로그인한 뒤 다시 확인해 주세요.',
    };
  }
  hoyolabMapAccount = result.account;
  hoyolabMapAccountName = result.account_name ?? null;
  hoyolabMapSessionSource = 'manager';
  hoyolabMapLastError = null;
  broadcastHoyolabMapState(true);
  return { ok: true, account: result.account, name: result.account_name ?? null };
}

function hoyolabMapStatePayload(): Record<string, unknown> {
  const now = Date.now();
  const targetFresh = hoyolabMapLastTargetAt > 0 && now - hoyolabMapLastTargetAt < 3000;
  let savedBounds: WindowBounds | null = null;
  try { savedBounds = persist.getSetting<WindowBounds | null>(HOYOLAB_MAP_BOUNDS_SETTING, null); } catch { /* ignore */ }
  let bounds: WindowBounds | null = savedBounds;
  if (hoyolabMapOpen()) {
    try { bounds = hoyolabMapWin!.getBounds(); } catch { bounds = savedBounds; }
  }
  if (hoyolabMapCollapsed && hoyolabMapExpandedBounds) {
    bounds = { ...hoyolabMapExpandedBounds };
  }
  return {
    enabled: hoyolabMapEnabled(),
    open: hoyolabMapOpen(),
    visible: hoyolabMapVisible(),
    collapsed: hoyolabMapCollapsed,
    follow: hoyolabMapFollowGame(),
    manager_open: hoyolabManagerOpen(),
    manager_visible: hoyolabManagerVisible(),
    manager_ready: hoyolabManagerReady,
    manager_loading: hoyolabManagerLoading,
    manager_error: hoyolabManagerLastError,
    opacity: hoyolabMapOpacity(),
    account: hoyolabMapAccount,
    account_name: hoyolabMapAccountName,
    session_source: hoyolabMapSessionSource,
    page_ready: hoyolabMapPageReady,
    tracking: targetFresh,
    interaction: hoyolabMapInteraction,
    map_id: hoyolabMapLastMapId,
    floor: hoyolabMapLastFloor,
    area_id: hoyolabMapLastAreaId,
    area_name: hoyolabMapLastAreaName,
    last_center_at: hoyolabMapLastCenterAt || null,
    last_error: hoyolabMapLastError,
    bounds,
    size_max_width: hoyolabMapMaxWidthForBounds(bounds),
  };
}

function broadcastHoyolabMapState(force = false): void {
  if (shuttingDown) return;
  const payload = hoyolabMapStatePayload();
  const signature = JSON.stringify([
    payload.enabled, payload.open, payload.visible, payload.collapsed, payload.follow,
    payload.manager_open, payload.manager_visible, payload.manager_ready, payload.manager_loading,
    payload.opacity,
    payload.account, payload.account_name, payload.session_source, payload.page_ready,
    payload.tracking, payload.interaction, payload.map_id, payload.floor,
    payload.area_id, payload.area_name,
    // 중심 이동 시각은 초 단위로만 UI에 반영한다. 20Hz tick마다 설정 창을
    // 다시 렌더링하지 않도록 signature에서는 초로 내림한다.
    payload.last_center_at ? Math.floor(Number(payload.last_center_at) / 1000) : null,
    payload.last_error,
    payload.manager_error,
    payload.size_max_width,
  ]);
  if (!force && signature === hoyolabMapStateSignature) return;
  hoyolabMapStateSignature = signature;
  broadcast('hoyolab_map:state', payload);
}

function startHoyolabMapTracking(): void {
  if (hoyolabMapTimer) return;
  hoyolabMapTimer = setInterval(() => { void tickHoyolabMap(); }, HOYOLAB_MAP_TICK_MS);
  void tickHoyolabMap();
}

/** 미니맵/게임 창 갱신 직후 지도 창을 즉시 따라가게 한다. 여러 메시지는 한 번으로 합친다. */
function scheduleHoyolabMapTick(delayMs = 16): void {
  if (shuttingDown || fixtureMode || !hoyolabMapVisible()) return;
  // 페이지가 느려 center 호출이 끝나지 않아도 창 위치는 바로 따라가게 한다.
  applyHoyolabMapFollow();
  if (hoyolabMapTickSoonTimer) return;
  hoyolabMapTickSoonTimer = setTimeout(() => {
    hoyolabMapTickSoonTimer = undefined;
    void tickHoyolabMap();
  }, Math.max(0, delayMs));
}

function stopHoyolabMapTracking(): void {
  if (hoyolabMapTimer) {
    clearInterval(hoyolabMapTimer);
    hoyolabMapTimer = undefined;
  }
  if (hoyolabMapTickSoonTimer) {
    clearTimeout(hoyolabMapTickSoonTimer);
    hoyolabMapTickSoonTimer = undefined;
  }
}

function stopHoyolabMapInteraction(logChange = false): void {
  if (hoyolabMapInteractionTimer) {
    clearTimeout(hoyolabMapInteractionTimer);
    hoyolabMapInteractionTimer = undefined;
  }
  if (!hoyolabMapInteraction) return;
  hoyolabMapInteraction = false;
  // 조작 모드에서 페이지의 지역을 직접 바꿨을 수 있다. 다음 추적 tick에
  // 페이지의 실제 선택을 다시 읽고 게임 위치와 맞춘다.
  invalidateHoyolabAreaSelection();
  if (hoyolabManagerMode) {
    // 같은 창이 관리 모드로 열려 있으면 포커스/이동 가능 상태를 유지한다.
    if (logChange) log(db, 'info', 'hoyolab-map', '지도 조작 모드 종료(관리 모드 유지)');
    broadcastHoyolabMapState(true);
    return;
  }
  const win = hoyolabMapWin;
  if (win && !win.isDestroyed()) {
    try {
      win.setFocusable(false);
      win.setMovable(false);
      win.blur();
      void setWindowActivationProtection(win, path.join(APP_ROOT, 'native'), true).then((result) => {
        if (!result.ok) log(db, 'warn', 'hoyolab-map', `지도 창 활성화 보호 재적용 실패: ${result.error ?? ''}`);
      });
    } catch (error) {
      log(db, 'warn', 'hoyolab-map', `지도 창 플레이 모드 전환 실패: ${String(error)}`);
    }
  }
  if (logChange) log(db, 'info', 'hoyolab-map', '지도 창 플레이 모드(비활성 클릭)');
  broadcastHoyolabMapState(true);
}

async function setHoyolabMapInteraction(enabled: boolean): Promise<{ ok: boolean; interaction: boolean; error?: string }> {
  const next = enabled === true;
  const win = hoyolabMapWin;
  if (!win || win.isDestroyed()) return Promise.resolve({ ok: false, interaction: hoyolabMapInteraction, error: 'HoYoLAB 지도 창이 열려 있지 않습니다.' });
  if (next && mapOpen && !hoyolabManagerMode) return Promise.resolve({ ok: false, interaction: hoyolabMapInteraction, error: '게임 지도 화면에서는 지도 창을 숨깁니다. 지도를 닫은 뒤 다시 시도해 주세요.' });
  if (next && gameWindowMinimized && !hoyolabManagerMode) return Promise.resolve({ ok: false, interaction: hoyolabMapInteraction, error: '게임 창이 최소화되어 지도 창을 표시하지 않습니다.' });
  if (next === hoyolabMapInteraction) {
    if (next) {
      if (hoyolabMapInteractionTimer) clearTimeout(hoyolabMapInteractionTimer);
      hoyolabMapInteractionTimer = setTimeout(() => stopHoyolabMapInteraction(true), 120_000);
    }
    return Promise.resolve({ ok: true, interaction: next });
  }
  if (hoyolabMapInteractionTimer) {
    clearTimeout(hoyolabMapInteractionTimer);
    hoyolabMapInteractionTimer = undefined;
  }
  hoyolabMapInteraction = next;
  if (!next) invalidateHoyolabAreaSelection();
  try {
    if (!next && hoyolabManagerMode) {
      // 관리 모드가 같은 창을 계속 조작 가능 상태로 유지한다.
    } else {
      win.setFocusable(next);
      win.setMovable(next);
      if (next) {
        // macOS의 비활성 패널 태그를 먼저 풀어야 포커스/키보드 입력이 들어간다.
        const protection = await setWindowActivationProtection(win, path.join(APP_ROOT, 'native'), false);
        if (!protection.ok) log(db, 'warn', 'hoyolab-map', `지도 창 활성화 보호 해제 실패: ${protection.error ?? ''}`);
        win.show();
        win.focus();
        hoyolabWebContents()?.focus();
        hoyolabMapInteractionTimer = setTimeout(() => stopHoyolabMapInteraction(true), 120_000);
      } else {
        win.setFocusable(false);
        win.setMovable(false);
        win.blur();
        void setWindowActivationProtection(win, path.join(APP_ROOT, 'native'), true).then((result) => {
          if (!result.ok) log(db, 'warn', 'hoyolab-map', `지도 창 활성화 보호 재적용 실패: ${result.error ?? ''}`);
        });
      }
    }
  } catch (error) {
    hoyolabMapInteraction = !next;
    return { ok: false, interaction: hoyolabMapInteraction, error: String(error) };
  }
  log(db, 'info', 'hoyolab-map', `지도 창 ${next ? '조작 모드(키보드 허용, 2분)' : '플레이 모드(비활성 클릭)'}`);
  broadcastHoyolabMapState(true);
  return { ok: true, interaction: next };
}

/**
 * 오버레이 지도 셸을 위쪽 가장자리 기준으로 접거나 펼친다.
 * 셸 높이만 HOYOLAB_MAP_COLLAPSED_HEIGHT로 줄이고 페이지 뷰는 펼친 크기를
 * 유지해 접힘/펼침 때 페이지 레이아웃과 지도 중심이 재계산되지 않게 한다.
 */
function setHoyolabMapCollapsed(next: boolean, logChange = true): { ok: boolean; collapsed: boolean; error?: string } {
  const win = hoyolabMapWin;
  if (!win || win.isDestroyed()) {
    return { ok: false, collapsed: hoyolabMapCollapsed, error: 'HoYoLAB 지도 창이 열려 있지 않습니다.' };
  }
  if (hoyolabManagerMode) {
    sendHoyolabCollapseState();
    return { ok: false, collapsed: false, error: '관리 창에서는 지도 창을 접을 수 없습니다.' };
  }
  const want = next === true;
  if (want === hoyolabMapCollapsed) {
    applyHoyolabCollapseVisuals();
    sendHoyolabCollapseState();
    return { ok: true, collapsed: hoyolabMapCollapsed };
  }
  if (want) {
    let current: WindowBounds;
    try { current = win.getBounds(); } catch (error) {
      return { ok: false, collapsed: hoyolabMapCollapsed, error: String(error) };
    }
    if (![current.x, current.y, current.width, current.height].every((v) => Number.isFinite(v))) {
      return { ok: false, collapsed: hoyolabMapCollapsed, error: '지도 창 크기를 읽지 못했습니다.' };
    }
    const expanded: WindowBounds = {
      x: Math.round(current.x),
      y: Math.round(current.y),
      width: Math.round(current.width),
      height: Math.round(current.height),
    };
    if (hoyolabMapBoundsTimer) {
      clearTimeout(hoyolabMapBoundsTimer);
      hoyolabMapBoundsTimer = undefined;
    }
    hoyolabMapExpandedBounds = expanded;
    hoyolabMapCollapsed = true;
    try {
      applyHoyolabCollapseVisuals();
      sendHoyolabCollapseState();
      // BaseWindow 최소 크기(320×240)가 접힌 셸을 막지 않도록 낮춘다.
      // 셸을 펼친 창의 왼쪽 가장자리 세로 중앙에 두어 버튼 위치가 그대로 유지되고,
      // 폭은 버튼 폭만 남겨 오른쪽 게임 영역 클릭이 막히지 않게 한다.
      win.setMinimumSize(HOYOLAB_MAP_COLLAPSED_WIDTH, HOYOLAB_MAP_COLLAPSED_HEIGHT);
      win.setBounds({
        x: expanded.x,
        y: expanded.y + Math.round((expanded.height - HOYOLAB_MAP_COLLAPSED_HEIGHT) / 2),
        width: HOYOLAB_MAP_COLLAPSED_WIDTH,
        height: HOYOLAB_MAP_COLLAPSED_HEIGHT,
      }, false);
    } catch (error) {
      hoyolabMapCollapsed = false;
      hoyolabMapExpandedBounds = null;
      applyHoyolabCollapseVisuals();
      try {
        win.setMinimumSize(320, 240);
        win.setBounds(expanded, false);
      } catch { /* window may be closing */ }
      sendHoyolabCollapseState();
      return { ok: false, collapsed: false, error: String(error) };
    }
    syncHoyolabViewBounds();
  } else {
    let target = hoyolabMapExpandedBounds;
    if (!target) {
      try {
        const current = win.getBounds();
        target = { x: current.x, y: current.y, width: current.width, height: Math.max(240, current.height) };
      } catch (error) {
        return { ok: false, collapsed: true, error: String(error) };
      }
    }
    hoyolabMapCollapsed = false;
    hoyolabMapExpandedBounds = null;
    applyHoyolabCollapseVisuals();
    try {
      win.setMinimumSize(320, 240);
      win.setBounds(target, false);
    } catch (error) {
      log(db, 'warn', 'hoyolab-map', `지도 창 펼치기 실패: ${String(error)}`);
    }
    syncHoyolabViewBounds();
    sendHoyolabCollapseState();
    if (!mapOpen) applyHoyolabMapFollow();
  }
  sendHoyolabCollapseState();
  broadcastHoyolabMapState(true);
  if (logChange) log(db, 'info', 'hoyolab-map', `지도 창 ${hoyolabMapCollapsed ? '접힘' : '펼침'}`);
  return { ok: true, collapsed: hoyolabMapCollapsed };
}

function saveHoyolabMapBounds(): void {
  const win = hoyolabMapWin;
  if (!win || win.isDestroyed() || shuttingDown) return;
  try {
    // 접힌 동안에는 셸 높이가 아닌 펼친 크기를 저장해 다음 실행/펼치기에서 복원한다.
    const b = (hoyolabMapCollapsed && hoyolabMapExpandedBounds)
      ? { ...hoyolabMapExpandedBounds }
      : win.getBounds();
    if ([b.x, b.y, b.width, b.height].every((v) => Number.isFinite(v))) {
      persist.setSetting(HOYOLAB_MAP_BOUNDS_SETTING, { x: b.x, y: b.y, width: b.width, height: b.height });
    }
  } catch { /* window may be closing */ }
}

function scheduleHoyolabMapBoundsSave(): void {
  // 접힘/펼침으로 발생한 셸 resize/move는 저장 대상이 아니다.
  if (hoyolabMapCollapsed) return;
  if (hoyolabMapBoundsTimer) clearTimeout(hoyolabMapBoundsTimer);
  hoyolabMapBoundsTimer = setTimeout(() => {
    hoyolabMapBoundsTimer = undefined;
    saveHoyolabMapBounds();
    broadcastHoyolabMapState(true);
  }, 400);
}

/** 현재 창이 놓인 화면에서 기본 비율을 유지할 수 있는 최대 가로 폭. */
function hoyolabMapMaxWidthForBounds(bounds: WindowBounds | null): number {
  let area: WindowBounds = screen.getPrimaryDisplay().workArea;
  if (bounds) {
    try { area = screen.getDisplayMatching(bounds).workArea; } catch { /* ignore */ }
  }
  return hoyolabMapSizeForWidth(HOYOLAB_MAP_MAX_WIDTH, area).width;
}

/** 슬라이더가 요청한 가로 폭으로 지도 창을 조절한다. 세로는 기본 비율(432:600)을 따른다. */
function resizeHoyolabMapToWidth(requestedWidth: number): {
  ok: boolean;
  width?: number;
  height?: number;
  bounds?: WindowBounds;
  error?: string;
} {
  const win = hoyolabMapWin;
  if (!win || win.isDestroyed()) return { ok: false, error: 'HoYoLAB 지도 창이 열려 있지 않습니다.' };
  // 크기 조절은 펼친 상태를 기준으로 적용한다(접힌 셸 높이를 저장하지 않는다).
  if (hoyolabMapCollapsed) setHoyolabMapCollapsed(false, false);
  let current: WindowBounds;
  try { current = win.getBounds(); } catch (error) { return { ok: false, error: String(error) }; }
  let workArea: WindowBounds | null = null;
  try { workArea = screen.getDisplayMatching(current).workArea; } catch { /* ignore */ }
  const size = hoyolabMapSizeForWidth(requestedWidth, workArea);
  const x = workArea
    ? Math.min(Math.max(current.x, workArea.x), workArea.x + workArea.width - size.width)
    : current.x;
  const y = workArea
    ? Math.min(Math.max(current.y, workArea.y), workArea.y + workArea.height - size.height)
    : current.y;
  const next: WindowBounds = { x: Math.round(x), y: Math.round(y), width: size.width, height: size.height };
  try {
    win.setBounds(next, false);
  } catch (error) {
    return { ok: false, error: String(error) };
  }
  // 슬라이더는 입력마다 호출되므로 SQLite 저장은 잠시 합쳐서 한 번만 한다.
  scheduleHoyolabMapBoundsSave();
  showHoyolabMapSizePreview();
  if (!mapOpen) applyHoyolabMapFollow(true);
  broadcastHoyolabMapState(true);
  return { ok: true, width: size.width, height: size.height, bounds: next };
}

function hoyolabWebContents(): Electron.WebContents | null {
  const wc = hoyolabView?.webContents;
  return wc && !wc.isDestroyed() ? wc : null;
}

function hoyolabPageAlive(): boolean {
  return Boolean(hoyolabWebContents());
}

function syncHoyolabViewBounds(): void {
  const view = hoyolabView;
  const shell = hoyolabViewShell;
  if (!view || !shell || view.webContents.isDestroyed() || shell.isDestroyed()) return;
  try {
    const bounds = shell.getContentBounds();
    if (shell === hoyolabMapWin && hoyolabMapCollapsed && hoyolabMapExpandedBounds) {
      // 접힌 동안에도 페이지 뷰는 펼친 크기를 유지한다. 그러지 않으면 페이지가
      // 38px 높이로 재레이아웃되어 지도/버튼/팝업 위치가 흔들린다.
      view.setBounds({
        x: 0,
        y: 0,
        width: hoyolabMapExpandedBounds.width,
        height: hoyolabMapExpandedBounds.height,
      });
      return;
    }
    if (bounds.width > 0 && bounds.height > 0) {
      view.setBounds({ x: 0, y: 0, width: bounds.width, height: bounds.height });
    }
  } catch { /* shell may be closing */ }
}

/** 같은 HoYoLAB 페이지(view)를 현재 모드의 셸(오버레이/관리)에 붙인다. */
function attachHoyolabViewToShell(shell: BaseWindow): void {
  const view = hoyolabView;
  if (!view || view.webContents.isDestroyed() || shell.isDestroyed()) return;
  const previous = hoyolabViewShell;
  if (previous === shell) {
    applyHoyolabCollapseVisuals();
    syncHoyolabViewBounds();
    return;
  }
  if (previous && !previous.isDestroyed()) {
    try { previous.contentView.removeChildView(view); } catch { /* ignore */ }
  }
  try { shell.contentView.addChildView(view); } catch { /* already attached */ }
  hoyolabViewShell = shell;
  applyHoyolabCollapseVisuals();
  syncHoyolabViewBounds();
}

function createHoyolabPageView(): WebContentsView | null {
  if (hoyolabView && !hoyolabView.webContents.isDestroyed()) return hoyolabView;
  const view = new WebContentsView({
    webPreferences: {
      partition: HOYOLAB_MAP_PARTITION,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      contextIsolation: true,
      sandbox: true,
      webviewTag: false,
      spellcheck: false,
      preload: path.join(APP_ROOT, 'dist', 'main', 'hoyolab-map-preload.js'),
    },
  });
  // WebContentsView의 기본 배경은 흰색이다. 첫 프레임이 그려지기 전이나
  // 표시 전환 중에 흰 화면이 드러나지 않도록 셸과 같은 어두운 색으로 둔다.
  view.setBackgroundColor(HOYOLAB_VIEW_BACKGROUND);
  hoyolabView = view;
  const wc = view.webContents;
  hoyolabManagerReady = false;
  hoyolabManagerLoading = true;
  hoyolabManagerLastError = null;
  hoyolabManagerNavigationSeq += 1;
  if (sync) sync.clearTransport();
  configureHoyolabManagerContents(wc);
  wc.on('preload-error', (_e, _file, error) => log(db, 'warn', 'hoyolab-map', `지도 페이지 preload 실패: ${String(error)}`));
  // did-start-loading은 하위 프레임/리소스 로딩에도 발생할 수 있어 메인 프레임의
  // 실제 문서 이동만 추적한다. 관리 어댑터/지도 브리지 준비 상태를 함께 초기화한다.
  wc.on('did-start-navigation', (details) => {
    if (hoyolabView !== view || shuttingDown) return;
    if (!details.isMainFrame || details.isSameDocument) return;
    hoyolabManagerNavigationSeq += 1;
    hoyolabManagerReady = false;
    hoyolabManagerLoading = true;
    hoyolabManagerLastError = null;
    hoyolabMapBridgeReady = false;
    hoyolabMapPageReady = false;
    if (sync) sync.clearTransport();
    hoyolabFilterSyncState.resetSource('mapWindow');
    clearHoyolabMapAccountState();
    broadcastHoyolabMapState(true);
    log(db, 'info', 'hoyolab-manager', `HoYoLAB 페이지 이동 시작: ${String(details.url ?? '').slice(0, 160)}`);
  });
  wc.on('did-finish-load', () => {
    if (hoyolabView !== view || shuttingDown) return;
    hoyolabMapBridgeReady = false;
    hoyolabMapPageReady = false;
    hoyolabMapLastError = null;
    resetHoyolabMapAreas();
    hoyolabManagerReady = false;
    hoyolabManagerLoading = true;
    hoyolabManagerLastError = null;
    broadcastHoyolabMapState(true);
    // 같은 페이지에 먼저 지도 브리지를 주입한 뒤 관리 어댑터를 주입한다.
    // 어댑터는 지도 브리지가 있으면 중복 핀/필터 훅을 설치하지 않는다.
    const seq = hoyolabManagerNavigationSeq;
    void (async () => {
      try {
        if (!(await ensureHoyolabPageBridge())) return;
        if (hoyolabView !== view || wc.isDestroyed() || shuttingDown || seq !== hoyolabManagerNavigationSeq) return;
        await installHoyolabManagerAdapter(view);
      } catch (error) {
        if (hoyolabView === view && !wc.isDestroyed() && !shuttingDown && seq === hoyolabManagerNavigationSeq) {
          const message = `HoYoLAB 페이지 준비 실패: ${String(error).slice(0, 180)}`;
          log(db, 'warn', 'hoyolab-manager', message);
          failHoyolabManagerReady(message);
        }
      }
    })();
  });
  wc.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
    if (hoyolabView !== view) return;
    hoyolabMapPageReady = false;
    hoyolabMapLastError = `페이지 로드 실패(${code}): ${desc}`;
    log(db, 'warn', 'hoyolab-map', `${hoyolabMapLastError} ${String(url).slice(0, 160)}`);
    if (isMainFrame !== false && code !== -3) {
      failHoyolabManagerReady(`HoYoLAB 지도 페이지 로드 실패(${code}): ${desc}`);
    }
    broadcastHoyolabMapState(true);
  });
  wc.on('render-process-gone', (_e, details) => {
    if (hoyolabView !== view) return;
    hoyolabMapPageReady = false;
    hoyolabMapBridgeReady = false;
    resetHoyolabMapAreas();
    hoyolabMapLastError = `지도 페이지 프로세스 종료: ${details.reason}`;
    log(db, 'warn', 'hoyolab-map', hoyolabMapLastError);
    failHoyolabManagerReady(`HoYoLAB 지도 페이지 프로세스 종료: ${details.reason}`);
  });
  void wc.loadURL(HOYOLAB_MAP_URL).catch((error) => {
    hoyolabMapLastError = `페이지 로드 실패: ${String(error).slice(0, 160)}`;
    log(db, 'warn', 'hoyolab-map', hoyolabMapLastError);
    if (hoyolabView === view) failHoyolabManagerReady(`HoYoLAB 지도 페이지 로드 실패: ${String(error).slice(0, 160)}`);
    broadcastHoyolabMapState(true);
  });
  return view;
}

function createHoyolabMapWindow(): BaseWindow | null {
  if (fixtureMode) return null;
  if (hoyolabMapWin && !hoyolabMapWin.isDestroyed()) {
    if (!hoyolabView || hoyolabView.webContents.isDestroyed()) createHoyolabPageView();
    if (hoyolabView && !hoyolabManagerMode && hoyolabViewShell !== hoyolabMapWin) attachHoyolabViewToShell(hoyolabMapWin);
    return hoyolabMapWin;
  }
  const primary = screen.getPrimaryDisplay().workArea;
  const workAreas = screen.getAllDisplays().map((d) => d.workArea);
  const fallback = defaultHoyolabMapBounds(primary);
  let saved: unknown = null;
  try { saved = persist.getSetting(HOYOLAB_MAP_BOUNDS_SETTING, null); } catch { /* ignore */ }
  let bounds = sanitizeHoyolabMapBounds(saved, workAreas, fallback);
  const reduced = shrinkLegacyHoyolabMapBounds(bounds);
  if (reduced.width !== bounds.width || reduced.height !== bounds.height) {
    bounds = reduced;
    try { persist.setSetting(HOYOLAB_MAP_BOUNDS_SETTING, bounds); } catch { /* ignore */ }
  }
  const win = new BaseWindow({
    ...bounds,
    minWidth: 320,
    minHeight: 240,
    show: false,
    frame: false,
    // 접힌 동안 셸을 완전히 투명하게 만들어 맨 위 접기/펼치기 버튼만 남긴다.
    transparent: true,
    hasShadow: false,
    title: 'HoYoLAB 지도',
    backgroundColor: HOYOLAB_VIEW_BACKGROUND,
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
  hoyolabMapWin = win;
  hoyolabMapDestroying = false;
  hoyolabMapBridgeReady = false;
  hoyolabMapPageReady = false;
  hoyolabMapMarkerHidden = false;
  hoyolabMapLastSent = null;
  hoyolabMapLastError = null;
  hoyolabMapLastCenterAt = 0;
  hoyolabMapLastTargetAt = 0;
  hoyolabMapLastMapId = null;
  hoyolabMapLastFloor = null;
  resetHoyolabMapAreas();
  clearHoyolabMapSizePreview();
  hoyolabMapRetryAt = 0;
  hoyolabMapInteraction = false;
  hoyolabMapCollapsed = false;
  hoyolabMapExpandedBounds = null;

  win.setAlwaysOnTop(true, 'screen-saver');
  win.setContentProtection(!captureOverlayEnabled());
  applyHoyolabMapOpacity(win);
  if (process.platform === 'darwin') {
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.setHiddenInMissionControl(true);
  }
  win.on('move', () => {
    if (hoyolabMapCollapsed) return;
    scheduleHoyolabMapBoundsSave();
  });
  win.on('resize', () => {
    if (hoyolabViewShell === win) syncHoyolabViewBounds();
    if (hoyolabMapCollapsed) return;
    scheduleHoyolabMapBoundsSave();
  });
  win.on('show', () => {
    applyHoyolabMapOpacity(win);
    applyHoyolabCollapseVisuals();
    if (hoyolabViewShell === win) syncHoyolabViewBounds();
    sendHoyolabCollapseState();
    broadcastHoyolabMapState(true);
    pushMarkers();
  });
  win.on('hide', () => { broadcastHoyolabMapState(true); pushMarkers(); });
  win.on('close', (event) => {
    if (shuttingDown || hoyolabMapDestroying) return;
    // 창 닫기도 페이지를 파괴하지 않고 숨김으로 처리해 로그인 세션을 유지한다.
    event.preventDefault();
    if (hoyolabManagerMode) {
      exitHoyolabManagerMode(true);
      return;
    }
    saveHoyolabMapBounds();
    hoyolabMapExplicitlyOpen = false;
    try { persist.setSetting(HOYOLAB_MAP_SETTING, false); } catch { /* ignore */ }
    syncHoyolabMapVisibility();
    broadcastHoyolabMapState(true);
    refreshTrayMenu();
    log(db, 'info', 'hoyolab-map', 'HoYoLAB 지도 창 숨김 (창 닫기)');
  });
  win.on('closed', () => {
    const wasCurrent = hoyolabMapWin === win;
    if (wasCurrent) hoyolabMapWin = undefined;
    if (hoyolabViewShell === win) {
      if (hoyolabView && !hoyolabView.webContents.isDestroyed()) {
        try { win.contentView.removeChildView(hoyolabView); } catch { /* ignore */ }
      }
      hoyolabViewShell = undefined;
    }
    stopHoyolabMapTracking();
    stopHoyolabMapInteraction();
    notifyEngineMinimapSelfCheck(false);
    clearHoyolabMapSizePreview();
    hoyolabMapCollapsed = false;
    hoyolabMapExpandedBounds = null;
    applyHoyolabCollapseVisuals();
    hoyolabMapBridgeReady = false;
    hoyolabMapPageReady = false;
    hoyolabMapMarkerHidden = false;
    hoyolabMapLastSent = null;
    hoyolabMapLastTargetAt = 0;
    hoyolabMapLastCenterAt = 0;
    hoyolabMapLastMapId = null;
    hoyolabMapLastFloor = null;
    resetHoyolabMapAreas();
    if (wasCurrent && !hoyolabView && !shuttingDown) {
      broadcastHoyolabMapState(true);
      pushMarkers();
      refreshTrayMenu();
    }
  });

  const view = createHoyolabPageView();
  if (view) attachHoyolabViewToShell(win);
  applyHoyolabCollapseVisuals();
  applyOverlayContentProtection();
  void setWindowActivationProtection(win, path.join(APP_ROOT, 'native'), true).then((result) => {
    if (!result.ok) log(db, 'warn', 'hoyolab-map', `지도 창 활성화 보호 실패(클릭 시 앱이 활성화될 수 있음): ${result.error ?? ''}`);
  });
  if (shouldShowHoyolabMapWindow({
    enabled: hoyolabMapEnabled(),
    captureStarted: startRequested,
    explicitOpen: hoyolabMapExplicitlyOpen,
    mapOpen,
    preview: false,
    gameMinimized: gameWindowMinimized,
  })) win.showInactive();
  applyHoyolabMapFollow(true);
  log(db, 'info', 'hoyolab-map', `HoYoLAB 지도 창 열기 bounds=${bounds.x},${bounds.y},${bounds.width}x${bounds.height} opacity=${Math.round(hoyolabMapOpacity() * 100)}% frame=none (overlay shell + shared page)`);
  if (startRequested && !mapOpen) startHoyolabMapTracking();
  notifyEngineMinimapSelfCheck(startRequested && !mapOpen);
  broadcastHoyolabMapState(true);
  return win;
}

function destroyHoyolabMapWindow(reason: string, disableSetting = false): void {
  const win = hoyolabMapWin;
  if (!win || win.isDestroyed()) {
    if (disableSetting) {
      try { persist.setSetting(HOYOLAB_MAP_SETTING, false); } catch { /* ignore */ }
    }
    return;
  }
  saveHoyolabMapBounds();
  hoyolabMapDestroying = true;
  hoyolabMapWin = undefined;
  hoyolabMapExplicitlyOpen = false;
  if (hoyolabMapPendingMarkedTimer) {
    clearTimeout(hoyolabMapPendingMarkedTimer);
    hoyolabMapPendingMarkedTimer = undefined;
  }
  hoyolabMapPendingMarked.clear();
  stopHoyolabMapTracking();
  stopHoyolabMapInteraction();
  notifyEngineMinimapSelfCheck(false);
  clearHoyolabMapSizePreview();
  hoyolabMapCollapsed = false;
  hoyolabMapExpandedBounds = null;
  applyHoyolabCollapseVisuals();
  try { win.destroy(); } catch { /* already gone */ }
  hoyolabMapDestroying = false;
  if (disableSetting) {
    try { persist.setSetting(HOYOLAB_MAP_SETTING, false); } catch { /* ignore */ }
  }
  hoyolabManagerMode = false;
  hoyolabManagerReady = false;
  hoyolabManagerLoading = false;
  hoyolabManagerLastError = null;
  if (sync) sync.clearTransport();
  hoyolabFilterSyncState.resetSource('mapWindow');
  clearHoyolabMapAccountState();
  resolveHoyolabManagerWaiters(false);
  hoyolabMapBridgeReady = false;
  hoyolabMapPageReady = false;
  hoyolabMapMarkerHidden = false;
  hoyolabMapLastSent = null;
  hoyolabMapLastTargetAt = 0;
  hoyolabMapLastCenterAt = 0;
  hoyolabMapLastMapId = null;
  hoyolabMapLastFloor = null;
  resetHoyolabMapAreas();
  hoyolabMapLastError = null;
  log(db, 'info', 'hoyolab-map', `HoYoLAB 지도 창 닫기 (${reason})`);
  broadcastHoyolabMapState(true);
  pushMarkers();
}

function setHoyolabMapEnabled(enabled: boolean, source: string): { ok: boolean; enabled: boolean; error?: string } {
  const next = enabled === true;
  try { persist.setSetting(HOYOLAB_MAP_SETTING, next); } catch (error) { return { ok: false, enabled: hoyolabMapEnabled(), error: String(error) }; }
  if (hoyolabManagerMode) exitHoyolabManagerMode();
  hoyolabMapExplicitlyOpen = next;
  if (next) {
    if (fixtureMode) {
      hoyolabMapExplicitlyOpen = false;
      try { persist.setSetting(HOYOLAB_MAP_SETTING, false); } catch { /* ignore */ }
      return { ok: false, enabled: false, error: 'fixture 모드에서는 HoYoLAB 지도 창을 열지 않습니다.' };
    }
    let win: BaseWindow | null = null;
    try {
      win = createHoyolabMapWindow();
    } catch (error) {
      hoyolabMapExplicitlyOpen = false;
      log(db, 'warn', 'hoyolab-map', `지도 창 생성 실패: ${String(error)}`);
      try { persist.setSetting(HOYOLAB_MAP_SETTING, false); } catch { /* ignore */ }
      broadcastHoyolabMapState(true);
      return { ok: false, enabled: false, error: `HoYoLAB 지도 창을 만들지 못했습니다: ${String(error)}` };
    }
    if (!win) {
      hoyolabMapExplicitlyOpen = false;
      try { persist.setSetting(HOYOLAB_MAP_SETTING, false); } catch { /* ignore */ }
      broadcastHoyolabMapState(true);
      return { ok: false, enabled: false, error: 'HoYoLAB 지도 창을 만들지 못했습니다.' };
    }
    syncHoyolabMapVisibility();
  } else {
    // 페이지를 파괴하지 않고 숨겨서 같은 HoYoLAB 세션/로그인 상태를 계속 쓴다.
    clearHoyolabMapSizePreview();
    saveHoyolabMapBounds();
    exitHoyolabManagerMode();
    syncHoyolabMapVisibility();
  }
  log(db, 'info', 'hoyolab-map', `HoYoLAB 지도 창 ${next ? '켜짐' : '숨김'} (${source})`);
  pushMarkers();
  broadcastHoyolabMapState(true);
  refreshTrayMenu();
  return { ok: true, enabled: next };
}

function hoyolabMapTargetFromPose(pose: ReturnType<typeof activeMarkerPose>): FocusPoint | null {
  if (!pose) return null;
  return hoyolabMapTarget({
    mapId: pose.mapId,
    mode: pose.mode,
    player: pose.player ?? null,
    affine: pose.affine,
    playerCapture: pose.mode === 'map' ? (latestLocation?.player ?? null) : null,
    captureWidth: gameContent.width * gameScale.x,
    captureHeight: gameContent.height * gameScale.y,
  });
}

async function ensureHoyolabPageBridge(): Promise<boolean> {
  const wc = hoyolabWebContents();
  if (!wc) return false;
  if (hoyolabMapBridgeReady) return true;
  const installed = await wc.executeJavaScript(
    `Boolean(window.__genshinOverlayHoyolab && window.__genshinOverlayHoyolab.version === 21)`,
    true,
  );
  if (!installed) await wc.executeJavaScript(buildHoyolabPageBridgeScript(), true);
  hoyolabMapBridgeReady = true;
  sendHoyolabCollapseState();
  return true;
}

function normalizeHoyolabMarkedChanges(raw: unknown): HoyolabMarkedChange[] {
  if (!Array.isArray(raw)) return [];
  const out: HoyolabMarkedChange[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    const pointId = Number(row.point_id);
    if (!Number.isSafeInteger(pointId) || pointId <= 0 || typeof row.marked !== 'boolean') continue;
    const recordId = Number(row.id);
    const labelId = Number(row.label_id);
    out.push({
      point_id: pointId,
      marked: row.marked,
      ...(Number.isSafeInteger(recordId) && recordId > 0 ? { id: recordId } : {}),
      ...(Number.isSafeInteger(labelId) && labelId > 0 ? { label_id: labelId } : {}),
    });
    if (out.length >= 5000) break;
  }
  return out;
}

function scheduleHoyolabMapMarkedFlush(delayMs = 0): void {
  if (shuttingDown || fixtureMode || hoyolabMapPendingMarkedTimer) return;
  hoyolabMapPendingMarkedTimer = setTimeout(() => {
    hoyolabMapPendingMarkedTimer = undefined;
    void flushHoyolabMapPendingMarked();
  }, Math.max(0, delayMs));
}

/** 검증된 Pin/Unpin 변경을 임베드된 지도 창 페이지에 적용하도록 대기열에 넣는다. */
function queueHoyolabMapMarkedChanges(mapId: number, rawChanges: unknown): void {
  if (!Number.isSafeInteger(mapId) || mapId <= 0 || shuttingDown || fixtureMode) return;
  const changes = normalizeHoyolabMarkedChanges(rawChanges);
  if (!changes.length) return;
  let pending = hoyolabMapPendingMarked.get(mapId);
  if (!pending) {
    pending = new Map();
    hoyolabMapPendingMarked.set(mapId, pending);
  }
  const now = Date.now();
  for (const change of changes) {
    pending.set(change.point_id, {
      change,
      version: ++hoyolabMapPendingMarkedVersion,
      at: now,
    });
  }
  scheduleHoyolabMapMarkedFlush(0);
}

async function applyHoyolabMapWindowMarkedChangesNow(
  mapId: number,
  changes: HoyolabMarkedChange[],
): Promise<{ ok: boolean; reason?: string }> {
  const wc = hoyolabWebContents();
  if (!wc) return { ok: false, reason: 'window-closed' };
  if (wc.isLoading()) return { ok: false, reason: 'loading' };
  try {
    if (!(await ensureHoyolabPageBridge())) return { ok: false, reason: 'loading' };
    const result = await wc.executeJavaScript(
      `window.__genshinOverlayHoyolab.applyMarkedChanges(${mapId}, ${JSON.stringify(changes)})`,
      true,
    ) as { ok?: unknown; reason?: unknown } | null;
    if (result && result.ok === true) return { ok: true };
    return { ok: false, reason: typeof result?.reason === 'string' ? result.reason : 'page-rejected' };
  } catch (error) {
    hoyolabMapBridgeReady = false;
    return { ok: false, reason: String(error).slice(0, 160) };
  }
}

async function flushHoyolabMapPendingMarked(): Promise<void> {
  if (hoyolabMapMarkedApplyBusy || shuttingDown || fixtureMode) return;
  if (!hoyolabMapPendingMarked.size) return;
  if (!hoyolabMapWin || hoyolabMapWin.isDestroyed()) {
    hoyolabMapPendingMarked.clear();
    return;
  }
  const first = hoyolabMapPendingMarked.entries().next().value as [number, Map<number, HoyolabPendingMarked>] | undefined;
  if (!first) return;
  const [mapId, pendingMap] = first;
  const snapshot = [...pendingMap.values()];
  if (!snapshot.length) {
    hoyolabMapPendingMarked.delete(mapId);
    return;
  }
  hoyolabMapMarkedApplyBusy = true;
  let result: { ok: boolean; reason?: string };
  try {
    result = await applyHoyolabMapWindowMarkedChangesNow(mapId, snapshot.map((item) => item.change));
  } finally {
    hoyolabMapMarkedApplyBusy = false;
  }
  if (result.ok) {
    const current = hoyolabMapPendingMarked.get(mapId);
    if (current) {
      for (const item of snapshot) {
        const latest = current.get(item.change.point_id);
        if (latest && latest.version === item.version) current.delete(item.change.point_id);
      }
      if (!current.size) hoyolabMapPendingMarked.delete(mapId);
    }
    hoyolabMapPendingMarkedRetries = 0;
    if (hoyolabMapPendingMarked.size) scheduleHoyolabMapMarkedFlush(0);
    return;
  }
  const reason = result.reason ?? 'unknown';
  if (reason === 'window-closed' || reason === 'map-mismatch') {
    // 다른 지도를 보고 있거나 창이 없으면 그 페이지가 서버 상태를 새로 읽으므로 대기를 버린다.
    hoyolabMapPendingMarked.delete(mapId);
    hoyolabMapPendingMarkedRetries = 0;
    if (hoyolabMapPendingMarked.size) scheduleHoyolabMapMarkedFlush(0);
    return;
  }
  hoyolabMapPendingMarkedRetries += 1;
  if (hoyolabMapPendingMarkedRetries > 20) {
    hoyolabMapPendingMarked.delete(mapId);
    hoyolabMapPendingMarkedRetries = 0;
    log(db, 'warn', 'hoyolab-map', `지도 창 핀 상태 반영 실패 map=${mapId} reason=${reason}`);
    if (hoyolabMapPendingMarked.size) scheduleHoyolabMapMarkedFlush(0);
    return;
  }
  scheduleHoyolabMapMarkedFlush(250);
}

/** 같은 HoYoLAB 지도 페이지에 핀 상태를 즉시 적용한다(서버 쓰기 없음). */
async function applyHoyolabManagerMarkedChangesNow(mapId: number, rawChanges: unknown): Promise<boolean> {
  const changes = normalizeHoyolabMarkedChanges(rawChanges);
  if (!changes.length) return true;
  const wc = hoyolabWebContents();
  if (!wc || !hoyolabManagerReady) return false;
  try {
    const result = await wc.executeJavaScript(
      `window.__genshinOverlayHoyolabManager.applyMarkedChanges(${JSON.stringify({ mapId, changes })})`,
      true,
    ) as { ok?: unknown; reason?: unknown } | null;
    if (result?.ok === true) return true;
    if (typeof result?.reason === 'string' && result.reason.startsWith('map-mismatch')) return true;
    return false;
  } catch {
    return false;
  }
}

/** 페이지 지역 목록/선택 상태를 초기화한다. 페이지가 새로 로드되면 다시 읽는다. */
function resetHoyolabMapAreas(): void {
  hoyolabFilterSyncState.resetSource('mapWindow');
  hoyolabMapAreas = null;
  hoyolabMapAreasAt = 0;
  hoyolabMapAreasRetryAt = 0;
  invalidateHoyolabAreaSelection();
  hoyolabMapAreaErrorAt = 0;
}

/** 사용자가 페이지에서 지역을 직접 바꿨을 수 있으므로 다음 tick에 페이지 상태를 다시 읽는다. */
function invalidateHoyolabAreaSelection(): void {
  hoyolabMapPageAreaId = null;
  hoyolabMapPageAreaMapId = null;
  hoyolabMapLastAreaId = null;
  hoyolabMapLastAreaName = null;
  hoyolabMapLastAreaMapId = null;
}

/** 앱 지도 창에 마커 표시 선택을 적용한다. */
async function applyHoyolabMapWindowLabelFilters(rows: HoyolabLabelVisibility[]): Promise<boolean> {
  if (!rows.length) return true;
  const wc = hoyolabWebContents();
  if (!wc || wc.isLoading()) return false;
  try {
    if (!(await ensureHoyolabPageBridge())) return false;
    const result = await wc.executeJavaScript(
      `window.__genshinOverlayHoyolab.setLabels(${JSON.stringify(rows)})`,
      true,
    ) as { ok?: unknown } | null;
    return result?.ok === true;
  } catch {
    hoyolabMapBridgeReady = false;
    return false;
  }
}

/** HoYoLAB 관리 창 페이지에 마커 표시 선택을 적용한다. */
async function applyHoyolabManagerLabelFilters(rows: HoyolabLabelVisibility[]): Promise<boolean> {
  if (!rows.length) return true;
  if (!hoyolabManagerOpen() || !hoyolabManagerReady) return false;
  const r = await sync.writeLabelFilters(rows, 20000).catch(() => null);
  return r?.ok === true;
}

function warnHoyolabFilterSync(message: string): void {
  if (Date.now() - hoyolabFilterSyncErrorLogAt <= 10_000) return;
  hoyolabFilterSyncErrorLogAt = Date.now();
  try { log(db, 'warn', 'hoyolab-map', message); } catch { /* ignore */ }
}

async function applyHoyolabFilterRows(source: HoyolabFilterSource, rows: HoyolabLabelVisibility[]): Promise<boolean> {
  return source === 'mapWindow'
    ? applyHoyolabMapWindowLabelFilters(rows)
    : applyHoyolabManagerLabelFilters(rows);
}

function scheduleHoyolabFilterRetry(source: HoyolabFilterSource): void {
  if (hoyolabFilterSyncRetryAttempts[source] >= 3 || hoyolabFilterSyncRetryTimers[source]) return;
  hoyolabFilterSyncRetryAttempts[source] += 1;
  hoyolabFilterSyncRetryTimers[source] = setTimeout(() => {
    hoyolabFilterSyncRetryTimers[source] = undefined;
    enqueueHoyolabFilterFlush(source);
  }, HOYOLAB_FILTER_SYNC_RETRY_MS);
}

/** 기준과 어긋난 행을 한 페이지에 적용한다. 실패하면 짧은 간격으로 최대 3번 재시도한다. */
async function flushHoyolabFilterPending(source: HoyolabFilterSource): Promise<number> {
  const rows = hoyolabFilterSyncState.pendingFor(source);
  if (!rows.length) return 0;
  const ok = await applyHoyolabFilterRows(source, rows);
  if (ok) {
    hoyolabFilterSyncState.confirmApplied(source, rows);
    hoyolabFilterSyncRetryAttempts[source] = 0;
    const pending = hoyolabFilterSyncRetryTimers[source];
    if (pending) {
      clearTimeout(pending);
      hoyolabFilterSyncRetryTimers[source] = undefined;
    }
    return rows.length;
  }
  warnHoyolabFilterSync(`마커 표시 선택 적용 실패 source=${source} rows=${rows.length} (재시도 예약)`);
  scheduleHoyolabFilterRetry(source);
  return 0;
}

function enqueueHoyolabFilterFlush(source: HoyolabFilterSource): void {
  hoyolabFilterSyncChain = hoyolabFilterSyncChain
    .then(async () => { await flushHoyolabFilterPending(source); })
    .catch((error) => warnHoyolabFilterSync(`마커 표시 선택 적용 실패: ${String(error).slice(0, 180)}`));
}

/** 페이지에서 실제로 바뀐 종류/그룹 표시값을 앱 프로필 필터에 저장한다. */
function persistHoyolabPageFilterChanges(
  changed: readonly HoyolabLabelVisibility[],
  groups: readonly HoyolabLabelVisibility[],
): number {
  if (!changed.length) return 0;
  let touchedGroups: HoyolabLabelVisibility[] = [];
  if (groups.length) {
    const names = persist.labelNames();
    const parents = new Set<number>();
    for (const row of changed) {
      const parentId = names.get(row.label_id)?.parent_id;
      if (typeof parentId === 'number' && Number.isSafeInteger(parentId) && parentId > 0) parents.add(parentId);
    }
    touchedGroups = groups.filter((group) => parents.has(group.label_id));
  }
  const updates = collectHoyolabLabelFilterChanges(persist.getLabelFilters(), changed, touchedGroups);
  if (!updates.length) return 0;
  persist.atomic(() => {
    for (const row of updates) persist.setLabelFilter(row.label_id, row.visible);
  });
  // 페이지에서 종류를 직접 바꿨으니 그 라벨의 지역별 예외도 지운다(filters:set과 같은 규칙).
  clearRegionOverrides(updates.map((row) => row.label_id));
  return updates.length;
}

/**
 * 앱에서 바꾼 종류 필터를 기준에 바로 반영하고, 열려 있는 HoYoLAB 페이지에 적용한다.
 * 페이지 관찰값이 아직 없으면(로딩 중) 베이스라인 이벤트 때 기준과 다른 부분만 적용된다.
 */
function syncAppLabelFiltersToHoyolab(labelIds?: readonly number[], includeDefaults = false): void {
  if (shuttingDown || fixtureMode) return;
  const stored = persist.getLabelFilters();
  let rows: HoyolabLabelVisibility[] = [];
  if (labelIds) {
    const seen = new Set<number>();
    for (const id of labelIds) {
      if (seen.has(id)) continue;
      seen.add(id);
      const visible = stored.get(id);
      if (visible !== undefined) rows.push({ label_id: id, visible });
    }
  } else if (includeDefaults) {
    // 프로필 전환처럼 앱의 유효 필터 전체를 기준으로 삼아야 할 때는
    // 저장되지 않은 종류도 기본값(켜짐)으로 포함한다.
    const seen = new Set<number>();
    for (const id of persist.labelNames().keys()) {
      seen.add(id);
      rows.push({ label_id: id, visible: stored.get(id) ?? true });
    }
    for (const [id, visible] of stored) {
      if (!seen.has(id)) rows.push({ label_id: id, visible });
    }
  } else {
    rows = [...stored.entries()].map(([label_id, visible]) => ({ label_id, visible }));
  }
  if (!rows.length) return;
  hoyolabFilterSyncState.setValues(rows);
  if (hoyolabMapWin && !hoyolabMapWin.isDestroyed()) enqueueHoyolabFilterFlush('mapWindow');
}

/**
 * 같은 지도 페이지에서 온 표시 선택 스냅샷을 기준에 병합하고, 앱 저장 필터와
 * 기준이 어긋난 항목을 그 페이지에 다시 맞춘다. 이벤트는 체인으로 직렬화한다.
 * 앱이 적용한 값의 되돌림 이벤트는 기준과 같아 변경으로 잡히지 않는다.
 */
async function handleHoyolabFilterEvent(
  source: HoyolabFilterSource,
  rowsInput: unknown,
  groupsInput: unknown,
  pageMapId: number | null,
  baseline: boolean,
): Promise<void> {
  if (shuttingDown || fixtureMode) return;
  const rows = sanitizeHoyolabLabelVisibilityRows(rowsInput);
  if (!rows.length) return;
  const groups = sanitizeHoyolabLabelVisibilityRows(groupsInput);
  hoyolabFilterSyncRetryAttempts.manager = 0;
  hoyolabFilterSyncRetryAttempts.mapWindow = 0;
  const { changed } = hoyolabFilterSyncState.reconcile(source, rows, pageMapId, baseline);
  const notes: string[] = [];
  if (changed.length) notes.push(`${source} ${changed.length}건`);
  const persisted = persistHoyolabPageFilterChanges(changed, groups);
  if (persisted) {
    broadcastFiltersState();
    pushMarkers();
    notes.push(`앱 필터 ${persisted}건 반영`);
  }
  const appliedSelf = await flushHoyolabFilterPending(source);
  if (appliedSelf) notes.push(`${source} ${appliedSelf}건 적용`);
  if (notes.length) log(db, 'info', 'hoyolab-map', `마커 표시 선택 실시간 동기화: ${notes.join(', ')}`);
}

function enqueueHoyolabFilterEvent(
  source: HoyolabFilterSource,
  rowsInput: unknown,
  groupsInput: unknown,
  pageMapId: number | null,
  baseline = false,
): void {
  hoyolabFilterSyncChain = hoyolabFilterSyncChain
    .then(() => handleHoyolabFilterEvent(source, rowsInput, groupsInput, pageMapId, baseline))
    .catch((error) => warnHoyolabFilterSync(`마커 표시 선택 동기화 실패: ${String(error).slice(0, 180)}`));
}

/** 지도 페이지 준비 시점에 표시 선택 스냅샷을 한 번 읽어 베이스라인으로 병합한다(페이지 훅 유실 대비). */
async function snapshotHoyolabManagerLabelFiltersOnce(view: WebContentsView): Promise<void> {
  if (shuttingDown || fixtureMode || hoyolabView !== view || !hoyolabManagerReady) return;
  const r = await sync.readLabelFilters(8000).catch(() => null);
  if (!r?.ok || hoyolabView !== view || !hoyolabManagerReady) return;
  const rawMapId = Number(r.page_map_id);
  enqueueHoyolabFilterEvent(
    'mapWindow', r.labels, r.groups,
    Number.isSafeInteger(rawMapId) && rawMapId > 0 ? rawMapId : null,
    true,
  );
}

/** 페이지의 실제 지역 경계 목록을 읽는다. 지도/지역 데이터가 아직 없으면 잠시 후 재시도. */
async function refreshHoyolabAreaList(force = false): Promise<HoyolabArea[]> {
  const now = Date.now();
  if (!force && hoyolabMapAreas && now - hoyolabMapAreasAt < 300_000) return hoyolabMapAreas;
  if (!force && now < hoyolabMapAreasRetryAt) return hoyolabMapAreas ?? [];
  const wc = hoyolabWebContents();
  if (!wc || wc.isLoading()) return hoyolabMapAreas ?? [];
  try {
    if (!(await ensureHoyolabPageBridge())) return hoyolabMapAreas ?? [];
    const result = await wc.executeJavaScript(
      `window.__genshinOverlayHoyolab.areas()`,
      true,
    ) as { ok?: unknown; areas?: unknown; current?: unknown } | null;
    if (result && result.ok === true) {
      const current = result.current && typeof result.current === 'object'
        ? result.current as Record<string, unknown>
        : null;
      const currentId = Number(current?.id);
      const currentMapId = Number(current?.map_id);
      hoyolabMapPageAreaId = Number.isSafeInteger(currentId) && currentId >= 0 ? currentId : null;
      hoyolabMapPageAreaMapId = Number.isSafeInteger(currentMapId) && currentMapId > 0 ? currentMapId : null;
      const areas = parseHoyolabAreas(result.areas);
      if (areas.length) {
        hoyolabMapAreas = areas;
        hoyolabMapAreasAt = now;
        hoyolabMapAreasRetryAt = 0;
        return areas;
      }
    }
    hoyolabMapAreasRetryAt = now + 1500;
    return hoyolabMapAreas ?? [];
  } catch {
    hoyolabMapBridgeReady = false;
    hoyolabMapAreasRetryAt = now + 1500;
    return hoyolabMapAreas ?? [];
  }
}

async function setHoyolabPageArea(areaId: number): Promise<{
  ok: boolean;
  changed?: boolean;
  paused?: boolean;
  reason?: string;
  area?: { id?: unknown; name?: unknown; map_id?: unknown };
}> {
  const wc = hoyolabWebContents();
  if (!wc) return { ok: false, reason: 'window-closed' };
  if (wc.isLoading()) return { ok: false, reason: 'loading' };
  try {
    if (!(await ensureHoyolabPageBridge())) return { ok: false, reason: 'loading' };
    const result = await wc.executeJavaScript(
      `window.__genshinOverlayHoyolab.setArea(${Math.round(areaId)})`,
      true,
    ) as {
      ok?: unknown;
      changed?: unknown;
      paused?: unknown;
      reason?: unknown;
      area?: { id?: unknown; name?: unknown; map_id?: unknown };
    } | null;
    if (!result || typeof result !== 'object') return { ok: false, reason: 'bad-result' };
    if (result.ok !== true) {
      return { ok: false, reason: typeof result.reason === 'string' ? result.reason : 'page-rejected' };
    }
    return {
      ok: true,
      changed: result.changed === true,
      paused: result.paused === true,
      area: result.area,
    };
  } catch (error) {
    hoyolabMapBridgeReady = false;
    return { ok: false, reason: String(error).slice(0, 180) };
  }
}

/**
 * HoYoLAB 지도 페이지의 지역 선택을 지도 전체(티바트)로 고정한다.
 * 좌표 기반 자동 전환은 하지 않는다. 조작 모드 중에는 건드리지 않고,
 * 끝나면 invalidate된 상태를 다시 읽어 전체로 고정한다.
 */
async function syncHoyolabMapWholeArea(mapId: number): Promise<void> {
  if (hoyolabMapAreaBusy || shuttingDown || fixtureMode) return;
  if (hoyolabWindowInteractive()) return;
  const wc = hoyolabWebContents();
  if (!wc || wc.isLoading()) return;
  hoyolabMapAreaBusy = true;
  try {
    const mapChanged = hoyolabMapLastAreaMapId !== mapId;
    if (mapChanged) {
      // 지도가 바뀌면 이전 지도의 지역 id를 비교 기준으로 쓰지 않는다.
      hoyolabMapLastAreaId = null;
      hoyolabMapLastAreaName = null;
      hoyolabMapLastAreaMapId = mapId;
    }
    const forceRefresh = mapChanged || hoyolabMapLastAreaId === null;
    const areas = await refreshHoyolabAreaList(forceRefresh);
    if (!areas.length) return;
    const area = findWholeMapArea(areas, mapId);
    if (!area) {
      // 전체 지역이 없는 지도: 페이지가 고른 지역을 표시 상태에만 반영한다.
      if (hoyolabMapPageAreaMapId === mapId && hoyolabMapPageAreaId !== null) {
        const current = areas.find((a) => a.map_id === mapId && a.id === hoyolabMapPageAreaId);
        if (current && (current.id !== hoyolabMapLastAreaId || current.name !== hoyolabMapLastAreaName)) {
          hoyolabMapLastAreaId = current.id;
          hoyolabMapLastAreaName = current.name;
          broadcastHoyolabMapState();
        }
      }
      return;
    }
    if (area.id === hoyolabMapLastAreaId) {
      if (hoyolabMapLastAreaName !== area.name) {
        hoyolabMapLastAreaName = area.name;
        broadcastHoyolabMapState();
      }
      return;
    }
    const result = await setHoyolabPageArea(area.id);
    if (!result.ok) {
      // 지도 경로 전환 중이면 다음 tick에 다시 시도한다.
      if (result.reason !== 'map-mismatch' && result.reason !== 'loading' && Date.now() - hoyolabMapAreaErrorAt > 10_000) {
        hoyolabMapAreaErrorAt = Date.now();
        log(db, 'warn', 'hoyolab-map', `지역 전체 고정 실패 map=${mapId} area=${area.id}(${area.name}) reason=${result.reason ?? 'unknown'}`);
      }
      return;
    }
    if (result.paused) return;
    hoyolabMapLastAreaId = area.id;
    hoyolabMapLastAreaName = area.name;
    hoyolabMapLastAreaMapId = mapId;
    if (result.changed) {
      log(db, 'info', 'hoyolab-map', `지역 선택을 전체로 고정 map=${mapId} area=${area.id}(${area.name})`);
    }
    broadcastHoyolabMapState();
  } catch (error) {
    if (Date.now() - hoyolabMapAreaErrorAt > 10_000) {
      hoyolabMapAreaErrorAt = Date.now();
      log(db, 'warn', 'hoyolab-map', `지역 전체 고정 실패: ${String(error).slice(0, 180)}`);
    }
  } finally {
    hoyolabMapAreaBusy = false;
  }
}

async function setHoyolabPageCenter(mapId: number, x: number, y: number): Promise<{ ok: boolean; via?: 'map' | 'router'; paused?: boolean; reason?: string }> {
  const wc = hoyolabWebContents();
  if (!wc) return { ok: false, reason: 'window-closed' };
  if (wc.isLoading()) return { ok: false, reason: 'loading' };
  try {
    if (!(await ensureHoyolabPageBridge())) return { ok: false, reason: 'loading' };
    const result = await wc.executeJavaScript(
      `window.__genshinOverlayHoyolab.setCenter(${Math.round(mapId)}, ${Number(x)}, ${Number(y)})`,
      true,
    ) as { ok?: unknown; via?: unknown; paused?: unknown; reason?: unknown } | null;
    if (!result || typeof result !== 'object') return { ok: false, reason: 'bad-result' };
    if (result.ok !== true) return { ok: false, reason: typeof result.reason === 'string' ? result.reason : 'page-rejected' };
    return {
      ok: true,
      via: result.via === 'router' ? 'router' : 'map',
      paused: result.paused === true,
    };
  } catch (error) {
    hoyolabMapBridgeReady = false;
    return { ok: false, reason: String(error).slice(0, 180) };
  }
}

/** 지도 컨테이너 중앙에 캐릭터 위치/방향 마커를 표시하거나 숨긴다. */
async function setHoyolabPageMarker(heading: number, visible: boolean): Promise<boolean> {
  if (!visible && hoyolabMapMarkerHidden) return true;
  const wc = hoyolabWebContents();
  if (!wc || wc.isLoading()) return false;
  try {
    if (!(await ensureHoyolabPageBridge())) return false;
    const result = await wc.executeJavaScript(
      `window.__genshinOverlayHoyolab.setPlayerMarker(${Number(heading).toFixed(1)}, ${visible ? 'true' : 'false'})`,
      true,
    ) as { ok?: unknown; paused?: unknown } | null;
    const ok = result?.ok === true;
    if (ok) hoyolabMapMarkerHidden = !visible;
    return ok && result?.paused !== true;
  } catch {
    hoyolabMapBridgeReady = false;
    return false;
  }
}

async function centerHoyolabMap(force = false): Promise<{ ok: boolean; skipped?: boolean; paused?: boolean; reason?: string }> {
  const win = hoyolabMapWin;
  if (!win || win.isDestroyed()) return { ok: false, reason: 'HoYoLAB 지도 창이 열려 있지 않습니다.' };
  const pose = activeMarkerPose();
  const target = hoyolabMapTargetFromPose(pose);
  const now = Date.now();
  if (!target) {
    if (pose) {
      hoyolabMapLastError = `지원하지 않는 지도/좌표입니다 (map ${pose.mapId})`;
      broadcastHoyolabMapState();
      if (force) return { ok: false, reason: hoyolabMapLastError };
    }
    if (force) return { ok: false, reason: '아직 위치가 인식되지 않았습니다. 미니맵 추적이 잡히거나 게임 지도를 열어 주세요.' };
    return { ok: false, reason: 'no-target' };
  }
  hoyolabMapLastTargetAt = now;
  hoyolabMapLastMapId = target.mapId;
  hoyolabMapLastFloor = pose?.floor ?? null;
  // 지역 선택은 좌표로 자동 전환하지 않고 전체(티바트)로 고정한다(브리지에서
  // fitBounds는 잠시 막아 추적 중심/배율이 튀지 않게 한다). 그 뒤 중심을 보낸다.
  await syncHoyolabMapWholeArea(target.mapId);
  if (!force && !shouldCenterHoyolabMap(hoyolabMapLastSent, target, now)) {
    return { ok: true, skipped: true };
  }
  const result = await setHoyolabPageCenter(target.mapId, target.x, target.y);
  const after = Date.now();
  if (result.ok && result.paused) {
    hoyolabMapRetryAt = after + 250;
    broadcastHoyolabMapState();
    return { ok: true, paused: true };
  }
  if (result.ok && result.via === 'map') {
    hoyolabMapLastSent = { mapId: target.mapId, x: target.x, y: target.y, at: after };
    hoyolabMapLastCenterAt = after;
    hoyolabMapPageReady = true;
    hoyolabMapLastError = null;
    hoyolabMapRetryAt = 0;
    broadcastHoyolabMapState();
    return { ok: true };
  }
  if (result.ok && result.via === 'router') {
    // 라우트 전환 중에는 새 지도 컴포넌트가 준비될 때까지 잠시 쉰다.
    hoyolabMapLastSent = null;
    hoyolabMapPageReady = false;
    hoyolabMapLastError = 'HoYoLAB 지도 전환 중';
    hoyolabMapRetryAt = after + 800;
    broadcastHoyolabMapState(true);
    return { ok: true, skipped: true };
  }
  hoyolabMapPageReady = false;
  const reason = result.reason ?? 'unknown';
  hoyolabMapLastError = reason === 'no-map' || reason === 'no-root' || reason === 'loading'
    ? 'HoYoLAB 지도 페이지 준비 중'
    : `지도 중심 이동 실패: ${reason}`;
  hoyolabMapRetryAt = after + 500;
  broadcastHoyolabMapState();
  if (force) return { ok: false, reason: hoyolabMapLastError };
  return { ok: false, reason };
}

async function tickHoyolabMap(): Promise<void> {
  if (shuttingDown || fixtureMode || hoyolabMapTickBusy) return;
  if (!hoyolabMapVisible()) return;
  applyHoyolabMapFollow();
  hoyolabMapTickBusy = true;
  try {
    const pose = activeMarkerPose();
    const markerWanted = Boolean(pose && pose.mode === 'minimap' && !mapOpen);
    if (Date.now() < hoyolabMapRetryAt) {
      await setHoyolabPageMarker(minimapHeadingDeg, false);
      return;
    }
    if (!pose) {
      await setHoyolabPageMarker(minimapHeadingDeg, false);
      return;
    }
    hoyolabMapLastMapId = pose.mapId;
    hoyolabMapLastFloor = pose.floor ?? null;
    const centered = await centerHoyolabMap(false);
    const showMarker = markerWanted && !mapOpen && centered.ok !== false && centered.paused !== true;
    await setHoyolabPageMarker(minimapHeadingDeg, showMarker);
  } catch (error) {
    hoyolabMapLastError = String(error).slice(0, 180);
    hoyolabMapRetryAt = Date.now() + 1000;
    await setHoyolabPageMarker(minimapHeadingDeg, false).catch(() => undefined);
  } finally {
    hoyolabMapTickBusy = false;
    broadcastHoyolabMapState();
  }
}

function resetHoyolabMapBounds(): { ok: boolean; bounds: WindowBounds } {
  const fallback = defaultHoyolabMapBounds(screen.getPrimaryDisplay().workArea);
  const win = hoyolabMapWin;
  if (win && !win.isDestroyed()) {
    if (hoyolabMapCollapsed) setHoyolabMapCollapsed(false, false);
    try { win.setBounds(fallback); } catch { /* ignore */ }
    if (!mapOpen) applyHoyolabMapFollow(true);
  }
  try { persist.setSetting(HOYOLAB_MAP_BOUNDS_SETTING, fallback); } catch { /* ignore */ }
  broadcastHoyolabMapState(true);
  return { ok: true, bounds: fallback };
}

function handleHoyolabMapMarkerInput(payload: unknown, sender: Electron.WebContents | null): void {
  const wc = hoyolabWebContents();
  if (!wc || sender !== wc) return;
  const p = payload as { type?: unknown; map_id?: unknown; point_id?: unknown } | null;
  if (!p || p.type !== 'marker_context') return;
  const mapId = Number(p.map_id);
  const pointId = Number(p.point_id);
  if (!Number.isSafeInteger(mapId) || mapId <= 0 || !Number.isSafeInteger(pointId) || pointId <= 0) return;
  const marker = persist.markerById(mapId, pointId);
  if (!marker) {
    try { wc.send('hoyolab_map:marker_state', { type: 'marker_state', point_id: pointId, favorite: false, error: 'not_found' }); } catch { /* page may be navigating */ }
    return;
  }
  const favorite = !persist.getFavorites(mapId).has(pointId);
  try {
    persist.atomic(() => {
      const uh = persist.applyFavorites(mapId, [{ point_id: pointId, favorite }]);
      persist.pushUndo({ kind: 'favorites', map_id: mapId, entries: uh.previous });
    });
  } catch (error) {
    log(db, 'warn', 'hoyolab-map', `지도 창 즐겨찾기 변경 실패: ${String(error)}`);
    return;
  }
  pushMarkers();
  try {
    wc.send('hoyolab_map:marker_state', { type: 'marker_state', point_id: pointId, favorite });
  } catch { /* page may be navigating */ }
  log(db, 'info', 'hoyolab-map', `지도 창 즐겨찾기 ${favorite ? '추가' : '해제'} map=${mapId} point=${pointId}`);
}

// 사이트 팝업의 핀/언핀은 페이지 Vuex(markPointList) 커밋으로 감지된다(지도 브리지 훅).
// HoYoLAB의 marked 상태는 앱의 수집(collected) 기록과 같은 의미다. 사이트가 이미
// 서버에 반영한 상태를 앱 collected에 즉시 맞추고 오버레이 마커를 다시 표시한다.
function handleHoyolabPinChanged(payload: unknown, sender: Electron.WebContents | null): void {
  const wc = hoyolabWebContents();
  if (!wc || sender !== wc) return;
  const p = payload as {
    type?: unknown; map_id?: unknown; point_id?: unknown; marked?: unknown;
  } | null;
  if (!p || p.type !== 'pin_changed') return;
  const mapId = Number(p.map_id);
  const pointId = Number(p.point_id);
  if (!Number.isSafeInteger(mapId) || mapId <= 0 || !Number.isSafeInteger(pointId) || pointId <= 0 || typeof p.marked !== 'boolean') return;
  const marked = p.marked;
  const marker = persist.markerById(mapId, pointId);
  if (!marker) {
    log(db, 'info', 'hoyolab-map', `지도 창 핀 동기화 건너뜀(앱 마커 없음) map=${mapId} point=${pointId} marked=${marked}`);
    return;
  }
  if (persist.getCollected(mapId).has(pointId) === marked) return;
  try {
    persist.atomic(() => {
      const account = queueAccount();
      const uh = persist.applyCollected(mapId, [{
        point_id: pointId,
        collected: marked,
        source: 'remote',
        ...(account ? { accountId: account } : {}),
      }]);
      persist.pushUndo({ kind: 'collected', map_id: mapId, entries: uh.previous });
      // 사이트가 이미 서버에 반영했으므로 같은 포인트의 반대 대기 작업만 정리한다.
      persist.supersedePendingOps(account, mapId, [pointId], 'HoYoLAB 지도에서 직접 변경됨');
    });
  } catch (error) {
    log(db, 'warn', 'hoyolab-map', `지도 창 핀 동기화 실패: ${String(error)}`);
    return;
  }
  markerStateCache = null;
  countsSignature = '';
  pushMarkers();
  log(db, 'info', 'hoyolab-map', `지도 창 핀 동기화(수집 ${marked ? '추가' : '해제'}) map=${mapId} point=${pointId}`);
}

function hoyolabMapSuppressesMinimapMarkers(): boolean {
  return hoyolabMapVisible() && hoyolabMapEnabled();
}

function createTray(): void {
  try {
    const iconPath = path.join(APP_ROOT, 'assets', 'tray.png');
    const img = nativeImage.createFromPath(iconPath);
    if (img.isEmpty()) throw new Error(`트레이 아이콘을 읽지 못했습니다: ${iconPath}`);
    // macOS 메뉴 막대에서는 템플릿 이미지로 표시해야 다크/라이트 모드에서 모두 보인다.
    if (process.platform === 'darwin') img.setTemplateImage(true);
    tray = new Tray(img);
    tray.setToolTip('Genshin Overlay — 클릭하여 설정 열기');
    trayMenuTemplate = buildTrayMenuTemplate();
    const menu = Menu.buildFromTemplate(trayMenuTemplate);
    // macOS에서 setContextMenu를 지정하면 왼쪽 클릭도 메뉴를 열어 버린다.
    // 왼쪽 클릭은 창 열기, 오른쪽 클릭은 메뉴로 분리한다.
    if (process.platform === 'darwin') {
      tray.on('click', () => { log(db, 'info', 'tray', '트레이 클릭 → 설정 창 열기'); showControlWindow(); });
      tray.on('right-click', () => { tray?.popUpContextMenu(Menu.buildFromTemplate(buildTrayMenuTemplate())); });
    } else {
      tray.setContextMenu(menu);
      tray.on('click', () => { log(db, 'info', 'tray', '트레이 클릭 → 설정 창 열기'); showControlWindow(); });
    }
  } catch (e) {
    log(db, 'warn', 'tray', `트레이 생성 실패: ${String(e)}`);
  }
}

/** 클릭 모드 표시를 포함한 트레이 메뉴 템플릿(전환 시 갱신해 재설정한다). */
function buildTrayMenuTemplate(): Electron.MenuItemConstructorOptions[] {
  return [
    { label: '설정 창 열기', click: () => { log(db, 'info', 'tray', '메뉴에서 설정 창 열기'); showControlWindow(); } },
    { label: `클릭 모드 (${clickMode ? '켜짐' : '꺼짐'})`, click: () => { setClickMode(!clickMode, '트레이 메뉴'); } },
    { label: `HoYoLAB 지도 창 ${hoyolabMapVisible() ? '숨기기' : '열기'}`, click: () => { setHoyolabMapEnabled(!hoyolabMapVisible(), '트레이 메뉴'); } },
    { label: 'HoYoLAB 관리 창 열기…', click: () => { openHoyolabManagerWindow(true); } },
    { type: 'separator' },
    { label: '엔진 핑 테스트', click: () => engineHandleRef?.client.ping() },
    { type: 'separator' },
    { label: '종료', click: () => { app.quit(); } },
  ];
}

/** 클릭 모드 전환 후 트레이 메뉴 라벨을 갱신한다. */
function refreshTrayMenu(): void {
  if (!tray || process.platform === 'darwin') return;
  try { tray.setContextMenu(Menu.buildFromTemplate(buildTrayMenuTemplate())); } catch { /* noop */ }
}

// ==================== 입력 정책 ====================

/** 입력 진단 스냅샷(설정 창/로그 공용). */
function inputSnapshot(): {
  clickChord: string;
  clickChordMask: number;
  state: number;
  healthy: boolean;
  receiving: boolean;
  clickMode: boolean;
  mode: 'map' | 'minimap';
  protection: {ok: boolean; error?: string};
  elevation: {self: boolean; game: boolean | null} | null;
} {
  return {
    clickChord: clickChordLabel(overlayChordMask),
    clickChordMask: overlayChordMask,
    state: modifierState & 15,
    healthy: overlayActivationProtection.ok && Date.now() - lastModifierAt < 350,
    receiving,
    clickMode,
    mode: minimapInputMode() ? 'minimap' : 'map',
    protection: {...overlayActivationProtection},
    elevation: inputElevation ? {...inputElevation} : null,
  };
}

/** armed/healthy/receiving/조합키가 바뀔 때만 렌더러에 알린다(8ms tick마다 IPC 금지). */
function broadcastInputState(force = false): void {
  const snap = inputSnapshot();
  const armed = overlayVisible && (clickMode || (snap.healthy && (
    minimapInputMode() ? isMinimapClickChord(modifierState, overlayChordMask) : matchesClickChord(modifierState, overlayChordMask)
  )));
  const payload = {
    armed,
    chord: snap.clickChord,
    chordMask: snap.clickChordMask,
    healthy: snap.healthy,
    receiving: snap.receiving,
    state: snap.state,
    clickMode: snap.clickMode,
    protectionOk: snap.protection.ok,
  };
  const signature = JSON.stringify(payload);
  if (!force && signature === lastInputBroadcast) return;
  lastInputBroadcast = signature;
  broadcast('overlay:state', payload);
}

/** 클릭 모드 전환(설정 창 버튼·트레이 메뉴). 조합키 감지가 안 되는 환경의 대체 입력 경로. */
function setClickMode(enabled: boolean, source: string): { ok: boolean; clickMode: boolean } {
  const next = enabled === true;
  if (next !== clickMode) {
    clickMode = next;
    persist.setSetting('input.click_mode', next);
    gestureTracker.invalidate('클릭 모드 변경');
    log(db, 'info', 'input', `클릭 모드 ${next ? '켜짐' : '꺼짐'} (${source})${next ? ' — 조합키 없이 마커·패널 위에서 클릭이 동작합니다' : ''}`);
    refreshTrayMenu();
  }
  updateInput();
  broadcastInputState(true);
  return { ok: true, clickMode: next };
}

/**
 * 게임 프로세스의 관리자 권한 여부를 확인해 입력 진단에 반영한다.
 * 원신은 UAC로 관리자 권한으로 실행되고, 그 포커스 중에는 UIPI 때문에 일반 권한 프로세스의
 * GetAsyncKeyState가 0을 반환한다(조합키 감지 불가 → 클릭이 게임으로 통과).
 */
function checkGameElevation(pid: number): void {
  if (process.platform !== 'win32' || !pid || pid === elevationCheckedPid) return;
  elevationCheckedPid = pid;
  const helper = path.join(APP_ROOT, 'native', 'overlay-windows.exe');
  if (!fs.existsSync(helper)) return;
  execFile(helper, ['-Elevation', '-Pid', String(pid)], { windowsHide: true, encoding: 'utf8', timeout: 8000 }, (err, stdout) => {
    if (err) {
      log(db, 'warn', 'input', `게임 권한 확인 실패: ${err.message}`);
      return;
    }
    const parsed = Object.fromEntries(String(stdout).trim().split(';').map((part) => part.split('=')));
    const self = parsed.self === '1';
    const game = parsed.game === '1' ? true : parsed.game === '0' ? false : null;
    inputElevation = { self, game };
    if (game === true && !self) {
      log(db, 'warn', 'input', '게임이 관리자 권한으로 실행 중입니다. 게임 포커스 중에는 조합키가 감지되지 않을 수 있습니다. 앱을 관리자 권한으로 실행하거나 클릭 모드를 사용하세요.');
    }
    broadcastInputState(true);
  });
}

function startInputPolicy(): void {
  const selftestInputOnly = process.argv.includes('--selftest-input');
  const selftest = process.argv.includes('--selftest');
  if (!fixtureMode && !selftestInputOnly && !selftest) {
    try {
      const mm = require('./modifier-monitor');
      stopModifiers = mm.monitorModifiers(
        path.join(APP_ROOT, 'native'),
        (state: number) => {
          // The physical helper is disabled in fixtures. Synthetic gesture
          // samples remain separate from this hardware presentation hint.
          const hide=shouldHideForGamePress(modifierState,state,startRequested && gameWindowReady && mapOpen && mapLocated,receiving);
          const previousModifiers = modifierState & 15;
          onNativeState(state,Date.now());
          if ((state & 15) !== previousModifiers) {
            log(db, 'info', 'input', `수식 키 ${previousModifiers} → ${state & 15} (받기=${matchesClickChord(state, overlayChordMask) ? '조합 일치' : '불일치'}, 설정=${clickChordLabel(overlayChordMask)})`);
          }
          if(hide){
            minimumLocationCapturedAt=Date.now();
            clearLocation('지도 조작 시작 · 마커 숨김');
            engineHandleRef?.client.invalidateView();
          }
        },
        (m: string) => {
          log(db, 'warn', 'input', `수식 키 모니터: ${m}`);
          lastModifierAt = 0;
          broadcastInputState(true);
        },
      );
      log(db, 'info', 'input', `수식 키 모니터 시작 (${process.platform === 'win32' ? 'modifiers-windows.exe/PS 폴백' : 'modifiers-macos'})`);
    } catch (e) {
      log(db, 'error', 'input', `수식 키 모니터 로드 실패: ${String(e)}`);
    }
  }
  inputTimer = setInterval(updateInput, 8);
}

/** native 수식 키/버튼 sample 수신(모니터또는 selftest 가짜 공급). */
function onNativeState(state: number, at: number): void {
  // down edge에서 보관할 시작 맥락은 sample 적용 전의 심박 상태로 평가한다.
  // → 오랜 공백 직후 첫 sample의 제스처는 무소유로 시작해 claim 불가(무효화 정책과 정합).
  const beginCtx = gestureBeginContext(state, at);
  modifierState = state;
  lastModifierAt = at;
  gestureTracker.push(state, at, beginCtx);
}

/** 마지막 updateInput tick이 계산한 커서(overlay 로컬 DIP). fakeCursor면 그 값을 그대로 쓴다. */
let lastCursorLocal: { x: number; y: number } | null = null;
/** 마지막으로 렌더러에 주입한 합성 호버 위치. null이면 다음 tick에 강제 전송한다. */
let lastHoverMove: HoverMoveState | null = null;

/**
 * macOS 비활성 패널은 클릭 수신 중(ignore=false) 네이티브 mousemove를 받지 못할 수 있다.
 * 폴링한 커서 위치를 합성 mousemove로 주입해 클릭 수신 여부와 무관하게 DOM 호버를 유지한다.
 * (포워딩/네이티브 이동이 정상인 환경에서도 같은 위치의 중복 move는 무해하다.)
 */
function sendOverlayHoverMove(force = false): void {
  if (fixtureMode || !overlayVisible || !overlay || overlay.isDestroyed()) return;
  if (overlay.webContents.isDestroyed()) return;
  const local = lastCursorLocal;
  if (!local) return;
  const plan = planHoverMove(lastHoverMove, local.x, local.y, Date.now(), force);
  if (!plan.send) return;
  lastHoverMove = plan.state;
  try {
    overlay.webContents.sendInputEvent({ type: 'mouseMove', x: plan.state.x, y: plan.state.y });
  } catch {
    // 렌더러가 내려가는 중이면 다음 tick에서 다시 시도한다.
    lastHoverMove = null;
  }
}

/** 커서가 현재 등록된 조작 대상 rect 위인지(오버레이 로컬 좌표 기준). */
function computeOverTarget(): boolean {
  const local = lastCursorLocal;
  if (!local) return false;
  // 미니맵은 로스터 전체가 매 프레임 이동하므로 renderer가 publish한 rect 대신
  // 현재 로스터+shift로 직접 히트 테스트한다(IPC/React 갱신 지연 영향 없음).
  if (minimapInputMode()) return minimapCursorOverMarker(local);
  return inputTargets.some((t) => local.x >= t.x && local.y >= t.y && local.x < t.x + t.width && local.y < t.y + t.height);
}

/** 물리 down 시점의 제스처 소유권 맥락 — review 1차 항목: 시작 조건 보관. */
function gestureBeginContext(state: number, at: number): GestureBeginContext {
  const visible = browserLikeWindow() && overlayVisible;
  const healthy = visible && overlayActivationProtection.ok && at - lastModifierAt < 350;
  // down sample 자체에 조합키가 포함되어야 소유권 생김. 미니맵은 Alt/Command(Win)
  // 단독도 조합키로 인정하고, 클릭 모드에서는 수신 중(receiving)이면 소유권을 준다.
  const chord = clickMode
    ? receiving
    : minimapInputMode() ? isMinimapClickChord(state, overlayChordMask) : matchesClickChord(state, overlayChordMask);
  const overTarget = computeOverTarget();
  const owned = receiving && chord && healthy && overTarget && visible;
  return { owned, overTarget, visible, healthy };
}

function updateInput(): void {
  if (shuttingDown || !browserLikeWindow() || overlayTestUntil>Date.now()) return;
  const healthy = overlayActivationProtection.ok && Date.now() - lastModifierAt < 350;
  // 모니터가 죽었거나 Windows가 출력을 막은 경우를 로그로 남긴다(5초에 한 번).
  if (!fixtureMode && Date.now() - lastModifierAt >= 2000 && Date.now() - lastHeartbeatWarningAt >= 5000) {
    lastHeartbeatWarningAt = Date.now();
    log(db, 'warn', 'input', `수식 키 모니터 heartbeat 없음 (보호=${overlayActivationProtection.ok ? '정상' : '실패'}) — ${clickChordLabel(overlayChordMask)} 클릭이 통과될 수 있습니다.`);
  }
  // fakeCursor(selftest)는 이미 overlay-local 좌표로 관리 — 화면 커서를 대체한다.
  const local = fakeCursor ?? (fixtureMode ? {x:-100000,y:-100000} : null);
  const cursor = local ?? screen.getCursorScreenPoint();
  const bounds = overlay!.getBounds();
  const x = local ? cursor.x : cursor.x - bounds.x;
  const y = local ? cursor.y : cursor.y - bounds.y;
  lastCursorLocal = { x, y };
  const overTarget = computeOverTarget();
  const minimap = minimapInputMode();
  // 클릭 모드: 조합키·모니터 심박과 무관하게 조작 대상 위에서만 수신한다.
  // 빈 공간 클릭은 여전히 게임으로 통과하며, 마커 위 드래그는 renderer가 무시한다.
  // 미니맵 모드는 설정 조합키 외에 Alt 단독(게임 마우스 커서)도 수신 허용한다.
  const next = clickMode
    ? (overlayVisible && overTarget)
    : shouldReceiveMouse({ state: modifierState, overTarget, visible: overlayVisible, healthy, wasReceiving: receiving, chordMask: overlayChordMask, minimap });
  const wasReceiving = receiving;
  if (next !== receiving) {
    receiving = next;
    overlay!.setIgnoreMouseEvents(!receiving, { forward: true });
    log(db, 'info', 'input', `오버레이 클릭 수신=${receiving} chord=${modifierState & 15} 설정=${overlayChordMask} clickMode=${clickMode} overTarget=${overTarget} healthy=${healthy} cursor=${Math.round(x)},${Math.round(y)} targets=${inputTargets.length}`);
  }
  // armed는 '지금 클릭하면 오버레이가 받는다'는 신호. 미니맵의 Alt/Command(Win) 단독도
  // 포함해 Windows 근투명 바탕이 그 키를 누르는 순간 미리 깔리게 한다.
  const armed = overlayVisible && (clickMode || (healthy && (minimap ? isMinimapClickChord(modifierState, overlayChordMask) : matchesClickChord(modifierState, overlayChordMask))));
  // 무효화: heartbeat 공백·오버레이 비표시가 확인되는 즉시 살아 있는 제스처 전체를 무효화해
  // 기존 claim 요청을 거부한다(지도 닫힘·renderer 소실도 각각의 경로에서 무효화한다).
  // 클릭 모드 직접 수용 경로는 트래커를 쓰지 않으므로 영향을 받지 않는다.
  // sweep: pending 기한 만료 폐기와 후행 sample 해석을 주기 처리한다(DOM-first 순서 역전).
  gestureTracker.sweep(Date.now());
  if (!healthy && !clickMode) gestureTracker.invalidate('helper heartbeat 공백');
  else if (!overlayVisible) gestureTracker.invalidate('오버레이 비표시');
  // 수신으로 전환되는 순간에는 커서가 그대로여도 합성 move를 한 번 보낸다.
  // (조합키를 다시 눌렀을 때 이동 없이도 말풍선이 즉시 뜨도록)
  sendOverlayHoverMove(next && !wasReceiving);
  broadcastInputState();
}

// ==================== assets/db 로딩 (오프라인 캐시) ====================

async function loadAssetsIntoDb(): Promise<void> {
  const assetsDir = path.join(APP_ROOT, 'assets');
  for (const mid of [2, 7, 9, 34]) {
    try {
      const raw = fs.readFileSync(path.join(assetsDir, `points_map${mid}.json`), 'utf8');
      const data = JSON.parse(raw) as {
        labels: Record<string, { id: number; name: string; parent: number; icon?: string }>;
        points: Array<{ id: number; label_id: number; x_pos: number; y_pos: number; area_id: number; point_group?: { group_id: number; floor_id: number } | null }>;
      };
      const offset = HOYOLAB_OFFSET[mid];
      const rows = data.points.map((p) => ({
        map_id: mid,
        point_id: p.id,
        label_id: p.label_id,
        area_id: p.area_id,
        x: p.x_pos * 0.5 + offset[0],
        y: p.y_pos * 0.5 + offset[1],
        floor_id: p.point_group?.floor_id ?? null,
        group_id: p.point_group?.group_id ?? null,
        source: 'bundled',
      }));
      db.exec('BEGIN');
      try {
      persist.upsertMarkers(rows);
      markerTotals.clear();
      const labelData = data.labels ?? JSON.parse(fs.readFileSync(path.join(assetsDir, `label_tree_map${mid}.json`), 'utf8')).labels;
      const labels = Object.values(labelData as typeof data.labels).map((l) => ({ label_id: l.id, name: l.name, parent_id: l.parent, icon: l.icon, map_id: mid }));
      persist.upsertLabelMeta(labels);
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      log(db, 'info', 'assets', `맵 ${mid} 마커 ${rows.length}개 캐싱 완료`);
    } catch (e) {
      log(db, 'warn', 'assets', `맵 ${mid} 마커 로딩 실패: ${String(e)}`);
    }
  }
}

function captureSnapshot(): CaptureDiagnostics & {performance:Record<string,unknown>} {
  return {...captureTelemetry,performance:trackingPerformance,revision:captureRevision,selected:selectedWindow,selection:selectionState,requested:startRequested,
    engineState,detail:engineDetail,mapOpen,located:mapLocated,mapId:currentMapId,floorId:lastFloor,
    markers:currentMarkers.length,overlayVisible,testUntil:overlayTestUntil,events:[...captureEvents],inputError:overlayActivationProtection.error};
}
function publishCaptureDiagnostics(): void {
  captureRevision++;
  const d=captureSnapshot();
  const feedback=captureFeedback(d);
  const summary=feedback.title;
  if(summary!==lastCaptureSummary){lastCaptureSummary=summary;captureEvents.unshift({at:Date.now(),text:summary});captureEvents.splice(12);}
  broadcast('capture:status',captureSnapshot());
}

let lastThumbnailError='';
let previewsEnabled=false;
let previewMonitor:NodeJS.Timeout|undefined;
const windowThumbnails=new WindowThumbnails({
  direct:feedbackSelftest ? (windows,signal)=>captureMacThumbnails('/synthetic-native',windows,{signal,run:async(_file,input)=>{
    const targets=JSON.parse(input).windows;
    if(targets.some((w:{window_id:string})=>w.window_id==='diagnostic-error'))throw new Error('Command failed: /synthetic/long/path/capture-macos --thumbnails Assertion failed: (did_initialize), function CGS_REQUIRE_INIT, file CGInitialization.c, line 44.');
    const image=nativeImage.createFromBitmap(Buffer.from([40,160,90,255,40,160,90,255,40,160,90,255,40,160,90,255]),{width:2,height:2});
    return JSON.stringify({ok:true,windows:targets.map((w:object)=>({...w,image:'data:image/jpeg;base64,'+image.toJPEG(65).toString('base64'),capturedAt:Date.now(),reason:null}))});
  }}) : process.platform==='darwin' && !fixtureMode ? (windows,signal)=>captureMacThumbnails(path.join(APP_ROOT,'native'),windows,{signal}) : undefined,
  allowed:()=>!shuttingDown && !!mainWin && !mainWin.isDestroyed() && mainWin.isVisible() && !mainWin.isMinimized() && (!fixtureMode || feedbackSelftest),
  permission:()=>feedbackSelftest || process.platform!=='darwin' || !['denied','restricted'].includes(systemPreferences.getMediaAccessStatus('screen')),
  sources:async()=>{
    if(feedbackSelftest)return [{id:'window:diagnostic-fixture:0',thumbnail:nativeImage.createFromBitmap(Buffer.from([40,160,90,255,40,160,90,255,40,160,90,255,40,160,90,255]),{width:2,height:2})}];
    if(fixtureMode)throw new Error('fixture 가드: 실제 창 미리보기 금지');
    return desktopCapturer.getSources({types:['window'],thumbnailSize:{width:320,height:180},fetchWindowIcons:false});
  },
});

// ==================== IPC ====================

// 마커 말풍선 상세 캐시. 지도 탭이 없거나 응답이 실패한 값은 캐시하지 않는다.
const markerDetailCache = new Map<number, { at: number; value: MarkerDetail }>();
const markerDetailInflight = new Map<number, Promise<MarkerDetailResult>>();
let markerDetailErrorLogAt = 0;

function logMarkerDetailIssue(pointId: number, message: string): void {
  if (Date.now() - markerDetailErrorLogAt <= 5000) return;
  markerDetailErrorLogAt = Date.now();
  try { log(db, 'warn', 'hoyolab-map', `마커 상세 조회 실패 point=${pointId}: ${message.slice(0, 180)}`); } catch { /* ignore */ }
}

function hoyolabMapWindowOpen(): boolean {
  return hoyolabPageAlive();
}

/** 숨김 로딩된 지도 페이지에서 마커 상세를 읽는다. 로딩 중이면 null(잠시 후 재시도). */
async function fetchHoyolabDetailFromMapWindow(pointId: number): Promise<HoyolabDetailResponse | null> {
  if (!hoyolabMapWindowOpen()) return null;
  const wc = hoyolabWebContents();
  if (!wc || wc.isLoading()) return null;
  try {
    if (!(await ensureHoyolabPageBridge())) return null;
    const raw = await wc.executeJavaScript(
      `(() => { const b = window.__genshinOverlayHoyolab; return b && typeof b.detail === 'function' ? b.detail(${pointId}) : null; })()`,
      true,
    );
    if (raw === null || raw === undefined) return null;
    const validated = validateManagerDetailResponse(raw);
    if (validated) return validated;
    return { ok: false, point_id: pointId, content: '', img: null, error: 'HoYoLAB 지도 응답 형식 오류' };
  } catch (error) {
    hoyolabMapBridgeReady = false;
    return {
      ok: false,
      point_id: pointId,
      content: '',
      img: null,
      error: `HoYoLAB 지도 호출 실패: ${String(error).slice(0, 180)}`,
    };
  }
}

function hoyolabMapDetailPreparing(): boolean {
  const wc = hoyolabWebContents();
  if (!wc) return false;
  try {
    const url = wc.getURL();
    if (!url || !isAllowedHoyolabUrl(url)) return false;
  } catch {
    return false;
  }
  if (wc.isLoading()) return true;
  return !hoyolabMapBridgeReady;
}

/** 지도 창 페이지가 아직 로딩 중이면 잠깐 기다렸다가 상세를 다시 읽는다. */
async function fetchHoyolabDetailFromMapWindowWhenReady(
  pointId: number,
  waitMs = 4000,
): Promise<HoyolabDetailResponse | null> {
  let response = await fetchHoyolabDetailFromMapWindow(pointId);
  if (response || !hoyolabMapDetailPreparing()) return response;
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    response = await fetchHoyolabDetailFromMapWindow(pointId);
    if (response || !hoyolabMapDetailPreparing()) return response;
  }
  return response;
}

function hoyolabDetailSourceReady(): boolean {
  if (hoyolabManagerOpen() && hoyolabManagerReady) return true;
  const wc = hoyolabWebContents();
  return Boolean(wc && !wc.isLoading() && hoyolabMapBridgeReady);
}

/** 관리 창이 이미 열려 있는데 '열어 달라'고 안내하지 않도록, 숨김 로딩된 지도 창까지 포함해 실제 상태에 맞는 문구를 고른다. */
function hoyolabManagerDetailUnavailableMessage(): string {
  const mapOpen = hoyolabMapWindowOpen();
  const wc = hoyolabWebContents();
  const mapPreparing = mapOpen && Boolean(wc && (wc.isLoading() || !hoyolabMapBridgeReady));
  if ((hoyolabManagerOpen() && hoyolabManagerLoading) || (!hoyolabManagerOpen() && mapPreparing)) {
    return 'HoYoLAB 지도 페이지를 준비하는 중입니다. 잠시 후 다시 시도해 주세요.';
  }
  if (hoyolabManagerOpen() && hoyolabManagerLastError) {
    return `HoYoLAB 지도 페이지를 준비하지 못했습니다: ${hoyolabManagerLastError.slice(0, 200)}`;
  }
  if (mapOpen && hoyolabMapLastError) {
    return `HoYoLAB 지도 창을 준비하지 못했습니다: ${hoyolabMapLastError.slice(0, 200)}`;
  }
  if (hoyolabManagerOpen() && hoyolabManagerVisible() && !hoyolabManagerReady) {
    return 'HoYoLAB 창이 인터랙티브 지도 페이지를 보고 있지 않습니다. 지도 페이지를 연 뒤 다시 시도해 주세요.';
  }
  if (hoyolabManagerOpen() && !hoyolabManagerReady) {
    return 'HoYoLAB 지도 페이지를 준비하는 중입니다. 잠시 후 다시 시도해 주세요.';
  }
  if (mapOpen && mapPreparing) {
    return 'HoYoLAB 지도 페이지를 준비하는 중입니다. 잠시 후 다시 시도해 주세요.';
  }
  return 'HoYoLAB 지도 페이지가 준비되지 않았습니다. 잠시 후 다시 시도해 주세요.';
}

async function resolveMarkerDetail(pointId: number): Promise<MarkerDetailResult> {
  if (!Number.isSafeInteger(pointId) || pointId <= 0) return { ok: false, error: '마커 ID 오류' };
  const now = Date.now();
  const cached = markerDetailCache.get(pointId);
  if (cached && now - cached.at < DETAIL_CACHE_TTL_MS) return { ok: true, ...cached.value };
  const pending = markerDetailInflight.get(pointId);
  if (pending) return pending;

  const task = (async (): Promise<MarkerDetailResult> => {
    // 호버는 우발적으로 발생할 수 있으므로 fixture 위반(앱 종료)으로 승격하지 않고
    // 원격 조회만 생략한다. fixture에는 HoYoLAB 관리 창도 열지 않는다.
    if (fixtureMode) return { ok: false, error: 'fixture 모드에서는 마커 상세를 읽지 않습니다.' };
    let managerAttempted = false;
    let managerResponse: HoyolabDetailResponse | null = null;
    if (hoyolabManagerOpen() && hoyolabManagerReady) {
      managerAttempted = true;
      managerResponse = await sync.fetchDetail(pointId);
    }
    let response: HoyolabDetailResponse | null = managerResponse
      && !(managerResponse.error === HOYOLAB_MANAGER_NOT_READY_MESSAGE && !managerResponse.ok)
      ? managerResponse
      : null;
    if (!response) {
      // 관리 창을 한 번도 열지 않았어도 앱 시작 시 숨김 로딩된 지도 창이
      // 준비되어 있으면 그 페이지에서 공개 상세를 읽는다.
      response = await fetchHoyolabDetailFromMapWindowWhenReady(pointId);
    }
    if (!response && !managerAttempted && hoyolabManagerOpen()) {
      const win = hoyolabManagerShell ?? hoyolabMapWin;
      if (hoyolabManagerReady) {
        managerAttempted = true;
        response = await sync.fetchDetail(pointId);
      } else if (hoyolabManagerLoading && win && !win.isDestroyed()
        && await waitForHoyolabManagerReady(win, 4000)) {
        managerAttempted = true;
        response = await sync.fetchDetail(pointId);
      }
    }
    if (!response) {
      const message = hoyolabDetailSourceReady()
        ? 'HoYoLAB 지도 응답 시간 초과 — 잠시 후 다시 시도해 주세요.'
        : hoyolabManagerDetailUnavailableMessage();
      logMarkerDetailIssue(pointId, message);
      return { ok: false, error: message };
    }
    if (!response.ok) {
      const error = response.error ?? 'HoYoLAB 마커 상세를 읽지 못했습니다.';
      if (error === HOYOLAB_MANAGER_NOT_READY_MESSAGE) {
        const message = hoyolabManagerDetailUnavailableMessage();
        logMarkerDetailIssue(pointId, message);
        return { ok: false, error: message };
      }
      logMarkerDetailIssue(pointId, error);
      return { ok: false, error: error.slice(0, 300) };
    }
    const row = db.prepare('SELECT label_id FROM marker_cache WHERE point_id=? LIMIT 1').get(pointId) as { label_id?: number } | undefined;
    const labelId = Number.isSafeInteger(response.label_id) && Number(response.label_id) > 0
      ? Number(response.label_id)
      : (Number.isSafeInteger(row?.label_id) && Number(row?.label_id) > 0 ? Number(row?.label_id) : null);
    const value: MarkerDetail = {
      point_id: pointId,
      label_id: labelId,
      label_name: labelId === null ? null : (persist.labelNames().get(labelId)?.name ?? null),
      content: normalizeDetailContent(response.content),
      image_url: normalizeDetailImageUrl(response.img),
      fetched_at: Date.now(),
    };
    markerDetailCache.set(pointId, { at: value.fetched_at, value });
    if (markerDetailCache.size > DETAIL_CACHE_MAX) {
      const oldest = markerDetailCache.keys().next().value;
      if (oldest !== undefined) markerDetailCache.delete(oldest);
    }
    return { ok: true, ...value };
  })();
  markerDetailInflight.set(pointId, task);
  try { return await task; } finally { markerDetailInflight.delete(pointId); }
}

/** 설정 창(또는 내부 호출)만 허용한다. 오버레이/외부 렌더러의 조작을 막는다. */
function isControlSender(sender?: Electron.WebContents): boolean {
  if (!sender) return true;
  return Boolean(mainWin && !mainWin.isDestroyed() && sender === mainWin.webContents);
}

const ipcHandlerMap: Record<string, (payload: unknown, sender?: Electron.WebContents) => Promise<unknown> | unknown> = {
  'app:quit': () => { app.quit(); return true; },
  'hoyolab_map:status': () => hoyolabMapStatePayload(),
  'hoyolab_map:toggle': (payload, sender) => {
    if (!isControlSender(sender)) return { error: '설정 창에서만 HoYoLAB 지도 창을 전환할 수 있습니다.' };
    const enabled = Boolean((payload as { enabled?: unknown } | undefined)?.enabled);
    return setHoyolabMapEnabled(enabled, '설정 창');
  },
  'hoyolab_map:interaction': (payload, sender) => {
    if (!isControlSender(sender)) return { error: '설정 창에서만 지도 조작 모드를 전환할 수 있습니다.' };
    const enabled = Boolean((payload as { enabled?: unknown } | undefined)?.enabled);
    return setHoyolabMapInteraction(enabled);
  },
  'hoyolab_map:focus_now': async (_payload, sender) => {
    if (!isControlSender(sender)) return { ok: false, error: '설정 창에서만 지도 중심을 이동할 수 있습니다.' };
    return centerHoyolabMap(true);
  },
  'hoyolab_map:follow': (payload, sender) => {
    if (!isControlSender(sender)) return { ok: false, error: '설정 창에서만 위치 추적을 전환할 수 있습니다.' };
    const enabled = Boolean((payload as { enabled?: unknown } | undefined)?.enabled);
    try { persist.setSetting(HOYOLAB_MAP_FOLLOW_SETTING, enabled); } catch (error) { return { ok: false, error: String(error) }; }
    if (enabled) applyHoyolabMapFollow(true);
    broadcastHoyolabMapState(true);
    return { ok: true, follow: enabled };
  },
  'hoyolab_manager:open': (_payload, sender) => {
    if (!isControlSender(sender)) return { ok: false, error: '설정 창에서만 HoYoLAB 관리 창을 열 수 있습니다.' };
    return openHoyolabManagerWindow(true);
  },
  'hoyolab_map:opacity': (payload, sender) => {
    if (!isControlSender(sender)) return { ok: false, error: '설정 창에서만 지도 창 투명도를 바꿀 수 있습니다.' };
    const raw = (payload as { opacity?: unknown } | undefined)?.opacity;
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return { ok: false, error: '지도 창 투명도 값이 올바르지 않습니다.' };
    const opacity = sanitizeHoyolabMapOpacity(raw);
    try { persist.setSetting(HOYOLAB_MAP_OPACITY_SETTING, opacity); } catch (error) { return { ok: false, error: String(error) }; }
    const win = hoyolabMapWin;
    if (win && !win.isDestroyed()) applyHoyolabMapOpacity(win, opacity);
    broadcastHoyolabMapState(true);
    return { ok: true, opacity };
  },
  'hoyolab_map:size': (payload, sender) => {
    if (!isControlSender(sender)) return { ok: false, error: '설정 창에서만 지도 창 크기를 바꿀 수 있습니다.' };
    const raw = (payload as { width?: unknown } | undefined)?.width;
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return { ok: false, error: '지도 창 크기 값이 올바르지 않습니다.' };
    return resizeHoyolabMapToWidth(raw);
  },
  'hoyolab_map:size_preview': (payload, sender) => {
    if (!isControlSender(sender)) return { ok: false, error: '설정 창에서만 지도 창 크기를 조절할 수 있습니다.' };
    if ((payload as { show?: unknown } | undefined)?.show === false) {
      clearHoyolabMapSizePreview();
      syncHoyolabMapVisibility();
    } else {
      showHoyolabMapSizePreview(2500);
    }
    broadcastHoyolabMapState(true);
    return { ok: true };
  },
  'hoyolab_map:reset_bounds': (_payload, sender) => {
    if (!isControlSender(sender)) return { ok: false, error: '설정 창에서만 창 위치를 초기화할 수 있습니다.' };
    return resetHoyolabMapBounds();
  },
  'hoyolab_map:account': async (_payload, sender) => {
    if (!isControlSender(sender)) return { ok: false, error: '설정 창에서만 로그인 상태를 확인할 수 있습니다.' };
    const ready = await ensureHoyolabManagerReady();
    if (!ready.ok) return { ok: false, error: ready.error };
    return refreshHoyolabMapAccount('manual');
  },
  'hoyolab_map:reload': (_payload, sender) => {
    if (!isControlSender(sender)) return { ok: false, error: '설정 창에서만 지도 페이지를 새로고침할 수 있습니다.' };
    const wc = hoyolabWebContents();
    if (!wc) return { ok: false, error: 'HoYoLAB 지도 창이 열려 있지 않습니다.' };
    wc.reload();
    return { ok: true };
  },
  'app:info': () => ({
    // release = electron-builder로 패키징된 실행 파일. 개발 실행(npm start)은 false.
    release: app.isPackaged,
    version: app.getVersion(),
    platform: process.platform,
  }),
  'update:check': async (payload, sender) => {
    if (updateSenderDenied(sender)) return { ok: false, current: app.getVersion(), latest: null, updateAvailable: false, error: '설정 창에서만 사용할 수 있습니다.' };
    const force = !!(payload as { force?: unknown } | undefined)?.force;
    return checkForUpdate(force);
  },
  'update:download': (_payload, sender) => {
    if (updateSenderDenied(sender)) return { ok: false, error: '설정 창에서만 사용할 수 있습니다.' };
    return startUpdateDownload();
  },
  'update:status': (_payload, sender) => {
    if (updateSenderDenied(sender)) return { current: app.getVersion(), phase: 'idle', receivedBytes: 0, totalBytes: 0, path: '', error: '', downloadedTag: null, updateAvailable: false };
    return {
      current: app.getVersion(),
      ...updateDownload,
      downloadedTag: downloadedUpdate?.info.tag ?? null,
      updateAvailable: updateCache ? isUpdateAvailable(app.getVersion(), updateCache.info.version) : false,
    };
  },
  'update:cancel': (_payload, sender) => {
    if (updateSenderDenied(sender)) return { ok: false, error: '설정 창에서만 사용할 수 있습니다.' };
    updateAbort?.abort();
    return { ok: true };
  },
  'update:apply': (_payload, sender) => {
    if (updateSenderDenied(sender)) return { ok: false, error: '설정 창에서만 사용할 수 있습니다.' };
    return applyDownloadedUpdate();
  },
  'update:open_release': async (_payload, sender) => {
    if (updateSenderDenied(sender)) return { ok: false, error: '설정 창에서만 사용할 수 있습니다.' };
    await shell.openExternal(updateCache?.info.url ?? RELEASES_PAGE_URL);
    return { ok: true };
  },
  'debug:capture_overlay': (payload) => {
    const requested = parseCaptureOverlayPayload(payload);
    if (requested === null) return { ok: true, enabled: captureOverlayEnabled() };
    persist.setSetting(CAPTURE_OVERLAY_SETTING, requested);
    applyOverlayContentProtection();
    log(db, requested ? 'warn' : 'info', 'overlay', `디버그: 오버레이 캡처 ${requested ? '허용' : '제외'}`);
    return { ok: true, enabled: requested };
  },
  'state:get': () => {
    const countsMapId = currentMapId ?? manualMapId;
    return {
      profile: persist.profile(), profiles: persist.profiles(), profileEpoch,
      capture: captureSnapshot(),
      engine: { state: engineState, detail: engineDetail, started: startRequested, source: currentSource, selected_pid:selectedPid },
      map: { open: mapOpen, located: mapLocated, zoom: latestLocation?.zoom ?? null, marker_zoom_scale:markerZoomScale, floor: lastFloor, map_id: currentMapId },
      sync: sync.status,
      debug: { captureOverlay: captureOverlayEnabled() },
      browserFollow: persist.getSetting('browser.follow_game', false),
      hoyolabMap: hoyolabMapStatePayload(),
      gameWindows: gameWindowsService.list(),
      filters: Object.fromEntries(persist.getLabelFilters()),
      collapsed: persist.getSetting('panel.collapsed', false),
      panel: persist.getSetting('panel', { opacity: 1.0, markerSize: 1.0, hideCollected: false }),
      // 실제 등록에 성공해 확정된 키를 권위값으로 보고한다(저장된 '의도'가 등록 실패한 케이스 제외).
      shortcuts: registeredShortcuts ?? persist.getSetting('shortcuts.global', { toggle: 'CommandOrControl+Alt+O', quit: 'CommandOrControl+Alt+Shift+O' }),
      input: inputSnapshot(),
      counts: countsMapId != null ? { total: persist.markerCountByMap(countsMapId), collected: persist.getCollected(countsMapId).size } : null,
      minimap: { ...minimapStatePayload(), map_open: mapOpen, map_located: mapLocated, capture: startRequested },
      calibration: calibrationStatePayload(),
      markerCount: currentMarkers.length,
    };
  },
  'profiles:create': (payload) => { const next = persist.createProfile((payload as {name:string}).name); switchProfile(next.profileId); return {ok:true}; },
  'profiles:switch': (payload) => { switchProfile((payload as {id:string}).id); return {ok:true}; },
  'profiles:rename': (payload) => { persist.renameProfile((payload as {name:string}).name); broadcastProfile(); return {ok:true}; },
  'profiles:backup': async () => {
    const result = await dialog.showSaveDialog({title:'전체 DB 백업',defaultPath:'genshin-overlay-backup.sqlite3'});
    if (result.canceled || !result.filePath) return {ok:false,reason:'취소됨'};
    if (fs.existsSync(result.filePath)) return {ok:false,reason:'새 파일 이름을 선택해 주세요 (기존 백업 보존)'};
    db.prepare('VACUUM INTO ?').run(result.filePath);
    return {ok:true};
  },
  'profiles:export_file': async () => {
    const json = JSON.stringify(persist.exportProfile(),null,2); // snapshot BEFORE dialog await
    const result = await dialog.showSaveDialog({title:'선택한 프로필 내보내기',defaultPath:'genshin-overlay-profile.json',filters:[{name:'JSON',extensions:['json']}]});
    if (result.canceled || !result.filePath) return {ok:false,reason:'취소됨'};
    const temp = result.filePath + '.' + crypto.randomUUID() + '.tmp';
    try { fs.writeFileSync(temp,json,{flag:'wx',mode:0o600}); fs.renameSync(temp,result.filePath); }
    finally { if (fs.existsSync(temp)) fs.unlinkSync(temp); }
    return {ok:true};
  },
  'profiles:import_file': async () => {
    const result = await dialog.showOpenDialog({title:'새 로컬 프로필로 가져오기',properties:['openFile'],filters:[{name:'JSON',extensions:['json']}]});
    if (result.canceled || !result.filePaths[0]) return {ok:false,reason:'취소됨'};
    if (fs.statSync(result.filePaths[0]).size > 20*1024*1024) return {ok:false,reason:'파일 크기 제한 20MB'};
    return importProgress(JSON.parse(fs.readFileSync(result.filePaths[0],'utf8')));
  },
  'filters:set': (payload) => panelActionMap['filters:set']((payload ?? {}) as Record<string, unknown>),
  'filters:set_all': (payload) => panelActionMap['filters:set_all']({ value: Boolean(payload) }),
  'panel:collapse': (payload) => panelActionMap['panel:collapse']({ value: Boolean(payload) }),
  'panel:settings': (payload) => {
    // slider patch 검증: 하나라도 위반이면 전체 거부(부분 적용 없음) — renderer/저장 방호.
    const s = sanitizePanelSettings(payload);
    if (!s.ok) return { error: s.reason };
    const cur = persist.getSetting<{ opacity: number; markerSize: number; hideCollected?: boolean }>('panel', { opacity: 0.9, markerSize: 1.0 });
    const next = {
      ...cur,
      opacity: s.patch.opacity ?? cur.opacity,
      markerSize: s.patch.markerSize ?? cur.markerSize,
      hideCollected: s.patch.hideCollected ?? cur.hideCollected ?? false,
    };
    persist.setSetting('panel', next);
    broadcast('panel:settings', next);
    pushMarkers();
    return next;
  },
  'minimap:settings': (payload) => {
    const p = payload as { enabled?: unknown; auto?: unknown; dynamicScale?: unknown; placeCache?: unknown; scale?: unknown } | null;
    if (!p || typeof p !== 'object') return { error: '미니맵 설정 형식 오류' };
    const cur = minimapSettings();
    let enabled = cur.enabled;
    let auto = cur.auto;
    let dynamicScale = cur.dynamicScale;
    let placeCache = cur.placeCache;
    if (p.enabled !== undefined) {
      if (typeof p.enabled !== 'boolean') return { error: '미니맵 사용 값 오류' };
      enabled = p.enabled;
    }
    if (p.auto !== undefined) {
      if (typeof p.auto !== 'boolean') return { error: '미니맵 자동 보정 값 오류' };
      auto = p.auto;
    }
    if (p.dynamicScale !== undefined) {
      if (typeof p.dynamicScale !== 'boolean') return { error: '미니맵 동적 배율 보정 값 오류' };
      dynamicScale = p.dynamicScale;
    }
    if (p.placeCache !== undefined) {
      if (typeof p.placeCache !== 'boolean') return { error: '미니맵 장소 캐시 값 오류' };
      placeCache = p.placeCache;
    }
    const scaleByMap = { ...cur.scaleByMap };
    if (p.scale !== undefined) {
      const value = Number(p.scale);
      if (!Number.isFinite(value) || value < .1 || value > 8) return { error: '미니맵 배율은 0.1~8 사이여야 합니다' };
      const mapId = minimapAnchor?.mapId ?? currentMapId ?? manualMapId;
      if (mapId === null) return { error: '미니맵 배율을 저장할 지도가 없습니다. 먼저 큰 지도를 열어 주세요.' };
      const floor = minimapAnchor?.floor ?? (mapOpen ? lastFloor : null);
      const stored = minimapScaleToReference(value, minimapCaptureWidth());
      if (stored === null) return { error: '미니맵 배율을 저장할 수 없습니다' };
      scaleByMap[minimapScaleKey(mapId, floor)] = Math.round(stored * 1000) / 1000;
      log(db, 'info', 'minimap', `배율 저장 map=${mapId} floor=${floor ?? '-'} scale=${value.toFixed(3)} stored=${Math.round(stored * 1000) / 1000}`);
      minimapAutoStatus = { state: 'manual', scale: value, reason: null, at: Date.now() };
    } else if (!auto) {
      minimapAutoStatus = { state: 'off' };
    } else if (p.auto === true) {
      minimapAutoStatus = { state: 'idle' };
    }
    saveMinimapSettings({ enabled, auto, dynamicScale, placeCache, scaleByMap });
    notifyEngineMinimapAnchor(minimapAnchorSource, true);
    candidateCache.clear(); markerStateCache = null;
    broadcastMinimapState();
    if (!mapOpen) {
      if (minimapDataActive()) { showOverlay(); pushMarkers(false); }
      else { hideOverlay(); clearMinimapRoster(); clearOverlayInputTargets(); currentMarkers = []; rosterSignature = ''; broadcast('markers:set', []); }
    } else {
      pushMarkers(false);
    }
    publishCaptureDiagnostics();
    return { ok: true, ...minimapStatePayload() };
  },
  'minimap:place_cache_clear': () => {
    const client = engineHandleRef?.client;
    const entries = minimapPlaceStats?.entries ?? 0;
    if (client?.connected) {
      client.clearMinimapPlaces();
    } else {
      // 엔진이 아직 연결되지 않았으면 앱이 직접 캐시 디렉터리를 비운다.
      try {
        fs.rmSync(path.join(userDataDir, 'minimap-places'), { recursive: true, force: true });
      } catch (err) {
        return { error: `장소 캐시 삭제 실패: ${String(err)}` };
      }
    }
    minimapPlaceStats = {
      entries: 0,
      lookups: minimapPlaceStats?.lookups ?? 0,
      hits: minimapPlaceStats?.hits ?? 0,
      restores: minimapPlaceStats?.restores ?? 0,
      last_reason: 'manual',
      disk: Boolean(client?.connected),
    };
    minimapPlaceStatsSignature = JSON.stringify(minimapPlaceStats);
    broadcastMinimapState();
    log(db, 'info', 'minimap', `장소 캐시 삭제 entries=${entries} via=${client?.connected ? 'engine' : 'disk'}`);
    return { ok: true, entries: 0 };
  },
  'minimap:anchor_now': () => {
    if (!mapOpen || !mapLocated || !latestLocation) return { ok: false, reason: '큰 지도에서 위치를 인식한 뒤 눌러 주세요.' };
    if (currentMapId === null) return { ok: false, reason: '현재 지도를 확인한 뒤 눌러 주세요.' };
    const player = latestLocation.player;
    const point = (player ? capturePointAtlas(latestLocation.affine, player.x, player.y) : null) ?? captureCenterAtlas(latestLocation.affine);
    if (!point) return { ok: false, reason: '지도 기준 위치를 계산하지 못했습니다.' };
    minimapAnchor = { mapId: currentMapId, floor: lastFloor, x: point.x, y: point.y };
    minimapAnchorSource = player ? 'player' : 'manual';
    minimapAnchorPending = false;
    minimapTrack = { dx: 0, dy: 0 };
    minimapRebasePending = null;
    minimapHoldUntil = 0;
    clearMinimapCloseVerify();
    notifyEngineMinimapAnchor(minimapAnchorSource, true);
    broadcastMinimapState();
    return { ok: true, ...minimapStatePayload() };
  },
  'map_calibration:settings': (payload) => {
    const p = payload as { enabled?: unknown } | null;
    if (!p || typeof p !== 'object' || Array.isArray(p)) return { error: '지도 보정 설정 형식 오류' };
    if (p.enabled !== undefined && typeof p.enabled !== 'boolean') return { error: '지도 보정 사용 값 오류' };
    if (p.enabled === undefined) return { ok: true, ...calibrationStatePayload() };
    persist.setSetting(CALIBRATION_ENABLED_KEY, p.enabled);
    clearCalibrationCaches();
    // 앱 표시뿐 아니라 엔진 검출도 즉시 함께 끈다(재시작 불필요).
    engineHandleRef?.client.setMapIcons(p.enabled);
    if (p.enabled) {
      ensureCalibrationStamps();
      rebuildCalibrationField(true);
    }
    pushMarkers(true);
    log(db, 'info', 'calibration', `지도 아이콘 보정 ${p.enabled ? '켬' : '끔'} (engine icons ${p.enabled ? 'on' : 'off'})`);
    return { ok: true, ...calibrationStatePayload() };
  },
  'map_calibration:clear': (payload) => {
    const p = payload as { mapId?: unknown } | null | undefined;
    if (p !== undefined && p !== null && (typeof p !== 'object' || Array.isArray(p))) return { error: '지도 보정 초기화 형식 오류' };
    const rawMapId = p?.mapId;
    if (rawMapId !== undefined && (!Number.isSafeInteger(rawMapId) || Number(rawMapId) <= 0)) return { error: '지도 보정 초기화 지도 ID 오류' };
    const mapId = rawMapId === undefined ? undefined : Number(rawMapId);
    const removed = persist.clearCalibration(mapId);
    clearCalibrationCaches();
    calibrationStampsReady = false;
    ensureCalibrationStamps();
    rebuildCalibrationField(true);
    pushMarkers(true);
    log(db, 'info', 'calibration', `calibration reset map=${mapId ?? 'all'} pairs=${removed}`);
    return { ok: true, removed, ...calibrationStatePayload() };
  },
  'collected:set': (payload) => {
    const p = payload as { map_id?: number; point_id: number; collected: boolean };
    const mapId = p.map_id ?? currentMapId ?? manualMapId;
    if (!mapId) return { error: '마커 지도가 확인되지 않았다 (수동 지도 선택 필요)' };
    return applyCollected(mapId, [{ point_id: p.point_id, collected: Boolean(p.collected) }]);
  },
  'collected:batch': (payload) => {
    const p = payload as { map_id: number; point_ids: number[]; collected: boolean; only_label_ids?: number[] };
    const targets = p.only_label_ids
      ? p.point_ids.filter((id) => {
          const m = persist.markerById(p.map_id, id);
          return Boolean(m && p.only_label_ids?.includes(m.label_id));
        })
      : p.point_ids;
    return applyCollected(p.map_id, targets.map((point_id) => ({ point_id, collected: Boolean(p.collected) })));
  },
  'favorites:set': (payload) => {
    const p = payload as { point_id: number; favorite: boolean; map_id?: number };
    const mapId = p.map_id ?? currentMapId ?? manualMapId;
    if (!mapId) return { error: '마커 지도가 확인되지 않았다' };
    persist.atomic(() => {
      const uh = persist.applyFavorites(mapId, [{ point_id: p.point_id, favorite: Boolean(p.favorite) }]);
      persist.pushUndo({ kind: 'favorites', map_id: mapId, entries: uh.previous });
    });
    pushMarkers();
    return true;
  },
  'undo': () => {
    const result = persist.atomic(() => {
      const last = persist.popUndo();
      if (!last || !last.entries.length) return { ok: false, reason: '취소 항목 없음' };
      if (last.kind === 'collected') {
        persist.applyCollected(last.map_id, last.entries.map(e => ({point_id:e.point_id,collected:e.collected})));
        persist.enqueue(queueAccount(), last.map_id, last.entries.map(e => ({point_id:e.point_id,action:e.collected?'mark':'unmark'})));
      } else persist.applyFavorites(last.map_id, last.entries.map(e => ({point_id:e.point_id,favorite:e.favorite,note:e.note})));
      return {ok:true};
    });
    sync.scheduleFlush(); pushMarkers(); return result;
  },
  'floor:set': (payload) => {
    manualFloor = payload === null ? null : Number(payload);
    engineHandleRef?.client.setLayer(manualFloor === null ? 'auto' : 'floor', manualFloor, manualMapId);
    clearLocation('수동 층 변경');
    minimapAnchor = null; minimapAnchorPending = false;
    broadcastMinimapState();
    return true;
  },
  'map:select': (payload) => {
    manualMapId = payload === null ? null : Number(payload);
    engineHandleRef?.client.setLayer(manualFloor === null ? 'auto' : 'floor', manualFloor, manualMapId);
    clearLocation('수동 지도 변경');
    minimapAnchor = null; minimapAnchorPending = false;
    broadcastMinimapState();
    return true;
  },
  'game:window_select': (payload) => {
    if (!feedbackSelftest && fixtureGuard.denyCapture('game:window_select')) return { error: 'fixture 모드에서 게임 창 선택 금지' };
    const p = payload as { pid: number; title: string; window_id?: string };
    if (!Number.isSafeInteger(p?.pid) || p.pid <= 0 || typeof p.title !== 'string' || !gameWindowsService.list().some(w=>w.pid===p.pid && (p.window_id === undefined || w.window_id===p.window_id))) return {ok:false,error:'게임 창 목록을 새로 고친 뒤 다시 선택해 주세요.'};
    if (feedbackSelftest && p.window_id !== 'diagnostic-fixture') return {ok:false,error:'합성 창만 선택할 수 있습니다.'};
    selectedPid = p.pid;
    selectedWindow = {pid:p.pid,title:p.title,window_id:p.window_id};
    engineState='idle'; engineDetail='창 선택 확인 중';
    selectionState = 'pending';
    startRequested=false;
    gameWindowMinimized = false;
    syncHoyolabMapVisibility();
    captureTelemetry.window = null;
    captureTelemetry.lastFrameAt=0;
    captureTelemetry.frames=0;captureTelemetry.width=0;captureTelemetry.height=0;
    if (selectionTimer) clearTimeout(selectionTimer);
    selectionTimer=setTimeout(()=>{if(selectionState==='pending'){selectionState='failed';engineDetail='창 선택 응답이 10초 안에 도착하지 않았습니다. 엔진 상태를 확인해 주세요.';publishCaptureDiagnostics();}},10000);
    windowTitleHint = p.title;
    persist.setSetting('game.window', { pid: p.pid, title: p.title });
    currentSource = 'window';
    gameWindowReady = false;
    gameWindowVisible = false;
    gameWindowActive = false;
    hideOverlay();
    clearLocation('게임 창 변경');
    resetMinimapState();
    engineHandleRef?.client.selectWindow(p.pid, p.title, p.window_id);
    if(feedbackSelftest)setImmediate(()=>onEngineMessage({v:2,type:'engine.status',seq:0,state:'primary_ok',detail:'합성 창 선택 완료',fps:0}));
    if (startRequested) startCapture('window');
    publishCaptureDiagnostics();
    return {ok:true,capture:captureSnapshot()};
  },
  'game:window_list': () => {
    if (fixtureMode) return [];
    engineHandleRef?.client.listWindows();
    return gameWindowsService.list();
  },
  'capture:status': () => captureSnapshot(),
  'game:preview_enabled': (value,sender)=>{
    if(!mainWin || mainWin.isDestroyed() || sender!==mainWin.webContents)return false;
    previewsEnabled=value===true;
    if(!previewsEnabled)windowThumbnails.clear();
    return true;
  },
  'game:thumbnails': async (_payload,sender)=>{
    if(!mainWin || mainWin.isDestroyed() || sender!==mainWin.webContents || !mainWin.isVisible() || mainWin.isMinimized())return [];
    const rows=startRequested && gameWindowReady ? windowThumbnails.peek(gameWindowsService.list()) : await windowThumbnails.get(gameWindowsService.list());
    const failures=rows.filter(r=>r.reason && r.detail).map(r=>({window_id:r.window_id,pid:r.pid,reason:r.reason,detail:r.detail}));
    const signature=JSON.stringify(failures);
    if(failures.length && signature!==lastThumbnailError)log(db,'warn','thumbnail','미리보기 실패',failures.slice(0,5));
    lastThumbnailError=signature;
    return rows;
  },
  'overlay:test': () => {
    if (!browserLikeWindow()) return {ok:false,error:'오버레이 창 준비 중입니다.'};
    overlayTestUntil=Date.now()+5000;
    if (overlayTestTimer) clearTimeout(overlayTestTimer);
    gestureTracker.invalidate('표시 테스트'); receiving=false;
    const target=gameWindowsService.list().find(w=>w.pid===selectedWindow?.pid && w.window_id===selectedWindow?.window_id);
    const rect=target?.content_rect;
    if (rect) overlay!.setBounds(target?.coordinate_space === 'physical' && process.platform === 'win32' ? screen.screenToDipRect(null,rect) : rect);
    else if (!fixtureMode) overlay!.setBounds(screen.getPrimaryDisplay().workArea);
    raiseOverlay();
    overlay!.setIgnoreMouseEvents(true,{forward:true});
    overlay!.showInactive();
    publishCaptureDiagnostics();
    overlayTestTimer=setTimeout(()=>{overlayTestUntil=0; if(mapOpen && gameWindowReady)showOverlay();else hideOverlay();publishCaptureDiagnostics();},5000);
    return {ok:true,capture:captureSnapshot()};
  },
  'capture:start': () => {
    if (!fixtureMode && selectedPid === null) return {ok:false,error:'게임 창을 먼저 선택해 주세요.'};
    if (!fixtureMode && selectionState !== 'confirmed') return {ok:false,error:'창 선택 확인이 완료된 뒤 다시 시도해 주세요.'};
    startRequested = true;
    captureTelemetry.lastFrameAt=0;
    startCapture(fixtureMode ? 'fixture' : currentSource);
    syncHoyolabMapVisibility();
    publishCaptureDiagnostics();
    return {ok:true,capture:captureSnapshot()};
  },
  'capture:stop': () => {
    startRequested = false;
    hoyolabMapExplicitlyOpen = false;
    engineStarted = false;
    gameWindowReady = fixtureMode;
    gameWindowVisible = false;
    gameWindowActive = false;
    gameWindowMinimized = false;
    mapOpen = false;
    hideOverlay();
    clearLocation('캡처 중지');
    resetMinimapState();
    broadcast('engine:map', { open: false, minimap: false });
    engineHandleRef?.client.stopCapture();
    syncHoyolabMapVisibility();
    publishCaptureDiagnostics();
    return {ok:true,capture:captureSnapshot()};
  },
  'capture:source': (payload) => {
    if (fixtureGuard.denyCapture('capture:source(window)')) return { error: 'fixture 모드에서 창 캡처 전환 금지' };
    const p = payload as { source: 'window' | 'fixture' };
    if (p.source !== 'window' && p.source !== 'fixture') return { error: '캡처 소스 오류' };
    currentSource = p.source;
    gameWindowReady = fixtureMode;
    mapOpen = false;
    hideOverlay();
    clearLocation('캡처 소스 변경');
    resetMinimapState();
    engineHandleRef?.client.stopCapture();
    engineHandleRef?.client.setSource(p.source, windowTitleHint);
    if (startRequested) engineHandleRef?.client.startCapture(p.source);
    return true;
  },
  'recognition:catalog': () => ({
    maps: [{ id: 2, name: '테이바트' }, { id: 7, name: '연하궁' }, { id: 9, name: '층암거연 지하' }, { id: 34, name: '지난날의 바다' }],
    floors: JSON.parse(fs.readFileSync(resolveDataPath('data/floors.json'), 'utf8')),
  }),
  'recognition:layer': (payload) => {
    const p = payload as { mode: 'auto' | 'surface' | 'floor'; map_id?: number | null; floor_id?: number | null };
    if (!p || !['auto', 'surface', 'floor'].includes(p.mode)) return { error: '층 모드 오류' };
    manualMapId = p.map_id ?? null;
    manualFloor = p.mode === 'floor' ? p.floor_id ?? null : null;
    if (p.mode === 'floor' && !manualFloor) return { error: '층을 선택하세요' };
    clearLocation('인식 범위 변경');
    minimapAnchor = null; minimapAnchorPending = false;
    broadcastMinimapState();
    engineHandleRef?.client.setLayer(p.mode, manualFloor, manualMapId);
    return true;
  },
  'performance:rendered': (payload,sender) => {
    if(sender!==overlay?.webContents || !payload || typeof payload!=='object')return false;
    const p=payload as {captured_at?:number;render_ms?:number;pixi_renderer?:unknown};
    if(typeof p.captured_at==='number' && Date.now()-p.captured_at>=0 && Date.now()-p.captured_at<10000)trackingPerformance={...trackingPerformance,renderer_age_ms:Date.now()-p.captured_at,render_ms:p.render_ms};
    if(typeof p.pixi_renderer==='string' && p.pixi_renderer && trackingPerformance.pixi_renderer!==p.pixi_renderer){
      trackingPerformance={...trackingPerformance,pixi_renderer:p.pixi_renderer};
      log(db,'info','gpu',`Pixi renderer: ${p.pixi_renderer}`);
    }
    return true;
  },
  'markers:current': () => {
    // snapshot 응답이 renderer에 적용된 뒤 현재 shift를 다시 보내 마커가
    // 원점에 잠깐 머무는 것을 막는다(렌더러 리로드·초기 snapshot 경로).
    if (minimapRoster) setImmediate(() => { if (minimapRoster) broadcast('markers:shift', minimapRosterShift); });
    return currentMarkers;
  },
  'markers:input': (payload, sender) => routeMarkerInput(payload as { kind: 'click' | 'contextmenu'; map_id: number; point_id: number; press?: { id: number; downAt: number } | null }, sender ?? null),
  'hoyolab:detail': (payload, sender) => {
    // 말풍선은 오버레이 마커에서만 요청한다. 설정 창/외부 sender의 임의 조회를 막는다.
    if (!overlay || overlay.isDestroyed() || sender !== overlay.webContents) {
      return { ok: false, error: '오버레이에서만 마커 상세를 요청할 수 있습니다.' };
    }
    const pointId = Number((payload as { point_id?: unknown } | null)?.point_id);
    return resolveMarkerDetail(pointId);
  },
  'panel:input': (payload, sender) => routePanelInput(payload, sender ?? null),
  'shortcuts:set': (payload) => {
    const p = payload as { toggle?: string; quit?: string; clickChord?: string };
    return applyShortcuts({
      toggle: typeof p.toggle === 'string' && p.toggle.trim() ? p.toggle.trim() : undefined,
      quit: typeof p.quit === 'string' && p.quit.trim() ? p.quit.trim() : undefined,
      clickChord: typeof p.clickChord === 'string' && p.clickChord.trim() ? p.clickChord.trim() : undefined,
    });
  },
  'input:set_click_mode': (payload, sender) => {
    // 설정 창에서만 바꾼다(오버레이 창이나 외부 sender 조작 차단).
    if (sender && mainWin && !mainWin.isDestroyed() && sender !== mainWin.webContents) {
      return { ok: false, error: '설정 창에서만 클릭 모드를 변경할 수 있습니다.' };
    }
    const p = payload as { enabled?: unknown } | null;
    const enabled = p && typeof p.enabled === 'boolean' ? p.enabled : !clickMode;
    return setClickMode(enabled, '설정 창');
  },
  'labels:list': () => {
    const names=JSON.parse(fs.readFileSync(path.join(APP_ROOT,'assets','regions.json'),'utf8')) as Array<{map_id:number;area_id:number;name:string}>;
    const rows=db.prepare('SELECT DISTINCT map_id,area_id,label_id FROM marker_cache').all() as Array<{map_id:number;area_id:number;label_id:number}>;
    return [...persist.labelNames().entries()].map(([label_id,meta])=>({label_id,...meta,regions:rows.filter(r=>r.label_id===label_id).map(r=>({map_id:r.map_id,area_id:r.area_id,name:names.find(n=>n.map_id===r.map_id&&n.area_id===r.area_id)?.name??`기타 지역 (${r.area_id})`}))}));
  },
  'sync:connect': async () => {
    if (fixtureGuard.denyRemote('sync:connect IPC')) return { error: 'fixture 모드에서 원격 계정 연결 금지' };
    const ready = await ensureHoyolabManagerReady();
    if (!ready.ok) return { error: ready.error };
    return withDeadline(20000, '계정 연결', async () => {
      const r = await refreshHoyolabMapAccount('manual');
      if (!r.ok || !r.account) {
        return { error: r.error ?? 'HoYoLAB 로그인 계정을 확인하지 못했습니다. 관리 창에서 로그인한 뒤 다시 시도해 주세요.' };
      }
      try { persist.linkProfile(r.account); } catch (error) { return { error: String(error) }; }
      broadcastProfile();
      return { ok: true, account: r.account, account_name: r.name ?? null };
    }, deadlineLogged('계정 연결'));
  },
  'sync:refresh': async () => {
    if (fixtureGuard.denyRemote('sync:refresh IPC')) return { error: 'fixture 모드에서 원격 새로 고침 금지' };
    const ready = await ensureHoyolabManagerReady();
    if (!ready.ok) return { error: ready.error };
    return withDeadline(45000, '원격 상태 읽기', async () => {
      // 게임 지도 열림 여부와 무관하게 HoYoLAB 관리 창의 현재 지도를 기준으로 읽는다.
      const snapshot = await remoteCollectedSnapshot();
      return snapshot.ok
        ? { ok: true, mapId: snapshot.mapId, collected: snapshot.collected.length, account: snapshot.account }
        : { error: snapshot.error };
    }, deadlineLogged('원격 상태 읽기'));
  },
  'sync:follow': (payload) => {
    const enabled = Boolean((payload as { enabled?: unknown } | undefined)?.enabled);
    persist.setSetting('browser.follow_game', enabled);
    if (enabled) maybeFocusBrowserMap({ force: true });
    return { ok: true, enabled };
  },
  'sync:focus_now': async () => {
    if (fixtureGuard.denyRemote('sync:focus_now IPC')) return { error: 'fixture 모드에서 지도 이동 금지' };
    const ready = await ensureHoyolabManagerReady();
    if (!ready.ok) return { ok: false, reason: ready.error };
    const result = maybeFocusBrowserMap({ force: true, wait: true });
    if (!result.ok) return result;
    const response = await result.focus;
    if (!response) return { ok: false, reason: 'HoYoLAB 지도 응답 시간 초과' };
    return response.ok
      ? { ok: true, via: response.via ?? null, stale: result.stale === true }
      : { ok: false, reason: response.error ?? 'HoYoLAB 지도 중심 이동 실패' };
  },
  'sync:diff': async () => {
    if (fixtureGuard.denyRemote('sync:diff IPC')) return { error: 'fixture 모드에서 원격 비교 금지' };
    const ready = await ensureHoyolabManagerReady();
    if (!ready.ok) return { error: ready.error };
    return withDeadline(70000, '원격 비교', async () => {
      const account = await ensureWritableAccount();
      if (!account) return { error: '현재 프로필이 HoYoLAB 계정에 연결되어 있지 않습니다. 먼저 계정을 연결해 주세요.' };
      const snapshot = await remoteCollectedSnapshot();
      if (!snapshot.ok) return { error: snapshot.error };
      if (snapshot.account !== account) return { error: 'HoYoLAB 관리 창 계정이 현재 프로필과 다릅니다. 계정을 다시 확인해 주세요.' };
      // collected+at을 함께 돌려주면 덮어쓰기 단계에서 이 스냅샷을 재사용해
      // 확인 후 원격을 다시 읽는 대기(최대 수십 초)를 건너뛸 수 있다.
      return { ok: true, mapId: snapshot.mapId, account, ...remoteDiff(snapshot.mapId, snapshot.collected), collected: snapshot.collected, at: Date.now() };
    }, deadlineLogged('원격 비교'));
  },
  'sync:apply_remote': async (payload) => {
    if (fixtureGuard.denyRemote('sync:apply_remote IPC')) return { error: 'fixture 모드에서 원격 덮어쓰기 금지' };
    const ready = await ensureHoyolabManagerReady();
    if (!ready.ok) return { error: ready.error };
    return withDeadline(70000, '원격 덮어쓰기(HoYoLAB → 앱)', async () => {
      const account = await ensureWritableAccount();
      if (!account) return { error: '현재 프로필이 HoYoLAB 계정에 연결되어 있지 않습니다. 먼저 계정을 연결해 주세요.' };
      // 설정 창 확인 상자에서 보여준 diff 스냅샷을 재사용한다. 계정이 바뀌었거나
      // 스냅샷이 오래(120초)됐으면 검증이 실패해 새로 읽는다(fail closed).
      const reuse = parseReusableSnapshot((payload as { diff?: unknown } | null)?.diff, account, Date.now());
      const snapshot = await remoteCollectedSnapshot(reuse);
      if (!snapshot.ok) return { error: snapshot.error };
      if (snapshot.account !== account) return { error: 'HoYoLAB 관리 창 계정이 현재 프로필과 다릅니다. 계정을 다시 확인해 주세요.' };
      let backup: string;
      try { backup = backupCurrentProfile('remote-apply'); } catch (error) { return { error: '로컬 기록 백업 실패로 덮어쓰기를 중단했습니다: ' + String(error) }; }
      const changed = applyRemoteSnapshot(snapshot.mapId, account, snapshot.collected);
      return { ok: true, changed, backup };
    }, deadlineLogged('원격 덮어쓰기'));
  },
  'sync:push_all': async (payload) => {
    if (fixtureGuard.denyRemote('sync:push_all IPC')) return { error: 'fixture 모드에서 원격 덮어쓰기 금지' };
    const ready = await ensureHoyolabManagerReady();
    if (!ready.ok) return { error: ready.error };
    return withDeadline(70000, '원격 반영(앱 → HoYoLAB)', async () => {
      const account = await ensureWritableAccount();
      if (!account) return { error: '현재 프로필이 HoYoLAB 계정에 연결되어 있지 않습니다. 먼저 계정을 연결해 주세요.' };
      const reuse = parseReusableSnapshot((payload as { diff?: unknown } | null)?.diff, account, Date.now());
      const snapshot = await remoteCollectedSnapshot(reuse);
      if (!snapshot.ok) return { error: snapshot.error };
      if (snapshot.account !== account) return { error: 'HoYoLAB 관리 창 계정이 현재 프로필과 다릅니다.' };
      let backup: string;
      try { backup = backupCurrentProfile('remote-push'); } catch (error) { return { error: '로컬 기록 백업 실패로 덮어쓰기를 중단했습니다: ' + String(error) }; }
      const remote = new Set(snapshot.collected);
      const local = persist.getCollected(snapshot.mapId);
      const ops: Array<{ point_id: number; action: 'mark' | 'unmark' }> = [];
      for (const pointId of local) if (!remote.has(pointId)) ops.push({ point_id: pointId, action: 'mark' });
      for (const pointId of remote) if (!local.has(pointId)) ops.push({ point_id: pointId, action: 'unmark' });
      if (!ops.length) return { ok: true, queued: 0, backup };
      persist.enqueue(account, snapshot.mapId, ops);
      sync.scheduleFlush();
      return { ok: true, queued: ops.length, backup };
    }, deadlineLogged('원격 반영'));
  },
  'sync:flush': async () => {
    const ready = await ensureHoyolabManagerReady();
    if (!ready.ok) return { error: ready.error };
    return withDeadline(120000, '대기 변경 전송', async () => sync.flushPending(true), deadlineLogged('대기 변경 전송'));
  },
  'sync:filters_pull': async () => {
    if (fixtureGuard.denyRemote('sync:filters_pull IPC')) return { error: 'fixture 모드에서 지도 표시 항목 읽기 금지' };
    const ready = await ensureHoyolabManagerReady();
    if (!ready.ok) return { error: ready.error };
    const startedAt = Date.now();
    log(db, 'info', 'sync', '지도 표시 항목 읽기 요청 (HoYoLAB 관리 창 경유)');
    return withDeadline(30000, '지도 표시 항목 읽기', async () => {
      const r = await sync.readLabelFilters();
      if (!r) return { error: 'HoYoLAB 관리 창 응답이 없습니다. 관리 창 상태를 확인한 뒤 다시 시도해 주세요.' };
      if (!r.ok) return { error: r.error ?? '지도 표시 항목 읽기 실패' };
      // 페이지가 돌려준 leaf 상태를 앱 종류 필터에 그대로 반영한다. 부모(그룹) 값은
      // 자식이 전부 켜져 있을 때만 true로 온다. 관리 창에 없는 종류(다른 지역)는 건드리지 않는다.
      const labels = (r.labels ?? []).filter((row) => Number.isSafeInteger(row.label_id) && row.label_id > 0 && typeof row.visible === 'boolean');
      const groups = (r.groups ?? []).filter((row) => Number.isSafeInteger(row.label_id) && row.label_id > 0 && typeof row.visible === 'boolean');
      if (!labels.length) return { error: '지도 페이지에서 표시 항목을 찾지 못했습니다. 지도가 완전히 로드된 뒤 다시 시도해 주세요.' };
      let onCount = 0;
      let offCount = 0;
      const touched: number[] = [];
      for (const row of labels) {
        persist.setLabelFilter(row.label_id, row.visible);
        touched.push(row.label_id);
        if (row.visible) onCount += 1; else offCount += 1;
      }
      for (const g of groups) { persist.setLabelFilter(g.label_id, g.visible); touched.push(g.label_id); }
      // 종류 필터를 직접 바꿨으니 그 라벨의 지역별 무시 설정도 함께 지운다(filters:set과 같은 규칙).
      clearRegionOverrides(touched);
      broadcastFiltersState();
      syncAppLabelFiltersToHoyolab(labels.map((row) => row.label_id));
      pushMarkers();
      log(db, 'info', 'sync', `지도 표시 항목 읽기 완료 map=${r.page_map_id ?? '?'} 항목=${labels.length} 켜짐=${onCount} 꺼짐=${offCount} elapsed=${Date.now() - startedAt}ms`);
      return { ok: true, mapId: r.page_map_id ?? null, total: labels.length, on: onCount, off: offCount };
    }, deadlineLogged('지도 표시 항목 읽기'));
  },
  'sync:filters_push': async () => {
    if (fixtureGuard.denyRemote('sync:filters_push IPC')) return { error: 'fixture 모드에서 지도 표시 항목 적용 금지' };
    const ready = await ensureHoyolabManagerReady();
    if (!ready.ok) return { error: ready.error };
    const startedAt = Date.now();
    log(db, 'info', 'sync', '지도 표시 항목 적용 요청 (HoYoLAB 관리 창 경유)');
    return withDeadline(70000, '지도 표시 항목 적용', async () => {
      // 앱의 종류 필터 권위값 전체를 보낸다. 저장되지 않은 종류는 기본 켜짐이다.
      const stored = persist.getLabelFilters();
      const names = persist.labelNames();
      if (!names.size) return { error: '앱에 마커 종류 정보가 없습니다. 게임 지도를 한 번 열었다가 다시 시도해 주세요.' };
      const filters: Array<{ label_id: number; visible: boolean }> = [];
      for (const [id] of names) filters.push({ label_id: id, visible: stored.get(id) ?? true });
      const r = await sync.writeLabelFilters(filters);
      if (!r) return { error: 'HoYoLAB 관리 창 응답이 없습니다. 관리 창 상태를 확인한 뒤 다시 시도해 주세요.' };
      if (!r.ok) return { error: r.error ?? '지도 표시 항목 적용 실패' };
      // 수동 적용도 기준에 즉시 반영해 다음 자동 동기화가 되돌리지 않게 한다.
      hoyolabFilterSyncState.setValues(filters);
      enqueueHoyolabFilterFlush('mapWindow');
      log(db, 'info', 'sync', `지도 표시 항목 적용 완료 map=${r.page_map_id ?? '?'} 대상=${r.considered ?? 0} 변경=${r.changed ?? 0} elapsed=${Date.now() - startedAt}ms`);
      return { ok: true, mapId: r.page_map_id ?? null, considered: r.considered ?? 0, changed: r.changed ?? 0 };
    }, deadlineLogged('지도 표시 항목 적용'));
  },
  'logs:recent': (payload) => {
    // 진단용: 설정 창에서 최근 로그를 볼 수 있게 한다. 문제 보고 시 그대로 복사해 붙여넣는다.
    const limitRaw = Number((payload as { limit?: unknown } | null)?.limit);
    const limit = Number.isSafeInteger(limitRaw) && limitRaw > 0 && limitRaw <= 2000 ? limitRaw : 300;
    const rows = db
      .prepare('SELECT t, level, scope, message, detail FROM app_log ORDER BY rowid DESC LIMIT ?')
      .all(limit) as Array<{ t: number; level: string; scope: string; message: string; detail: string | null }>;
    return { ok: true, rows: rows.reverse() };
  },
  'import:progress': async (payload) => {
    const p = payload as { json: string };
    try {
      return importProgress(JSON.parse(p.json));
    } catch {
      return { ok: false, reason: 'JSON 파싱 실패' };
    }
  },
  'export:progress': () => exportProgress(),
};

// ==================== 패널 press 경로(STEP02B) ====================

/** 필터 권위값을 두 창(overlay·control)에 즉시 반영한다 — 부모-자식 전파 후의 상태. */
function broadcastFiltersState(): void {
  const map: Record<string, boolean> = {};
  for (const [k, v] of persist.getLabelFilters()) map[String(k)] = v;
  broadcast('filters:set', map);
}

/**
 * 패널 액션 본체: press-route(panel:input)와 직접 IPC 채널이 같은 본체를 공유한다.
 * 필터/완료숨김/접힘/설정창 열기. 각 실행 후 권위값(필터/패널 상태)을 두 창에 즉시 반영한다.
 */
function panelPreferences(): {opacity:number;markerSize:number;hideCollected:boolean;regionFilters?:Record<string,boolean>;treeExpanded?:Record<string,boolean>} {
  return {opacity:.9,markerSize:1,hideCollected:false,...persist.getSetting('panel',{})};
}
function clearRegionOverrides(labelIds?:number[]):void {
  const cur=panelPreferences();
  const next={...cur,regionFilters:labelIds?Object.fromEntries(Object.entries(cur.regionFilters??{}).filter(([key])=>!labelIds.includes(Number(key.split(':')[2])))):{}};
  persist.setSetting('panel',next);broadcast('panel:settings',next);
}
const panelActionMap: Record<string, (payload: Record<string, unknown>) => unknown> = {
  'filters:set': (pay) => {
    const p = sanitizePanelActionPayload('filters:set', pay);
    if (!p.ok) return { error: p.reason };
    const labelId = Number(p.value.label_id);
    const enabled = p.value.enabled === true;
    const withChildren = p.value.with_children === undefined ? true : p.value.with_children !== false;
    const children = [...persist.labelNames().entries()].filter(([, m]) => m.parent_id === labelId).map(([id]) => id);
    persist.setLabelFilter(labelId, enabled);
    if (withChildren) for (const id of children) persist.setLabelFilter(id, enabled);
    clearRegionOverrides([labelId,...(withChildren?children:[])]);
    broadcastFiltersState();
    syncAppLabelFiltersToHoyolab([labelId, ...(withChildren ? children : [])]);
    pushMarkers();
    return { label_id: labelId, enabled, children: withChildren ? children.length : 0 };
  },
  'filters:set_all': (pay) => {
    const p = sanitizePanelActionPayload('filters:set_all', pay);
    if (!p.ok) return { error: p.reason };
    persist.setAllLabelFilters(p.value.value === true);
    clearRegionOverrides();
    broadcastFiltersState();
    syncAppLabelFiltersToHoyolab();
    pushMarkers();
    return true;
  },
  'filters:set_all_on': (pay) => {
    const p = sanitizePanelActionPayload('filters:set_all_on', pay);
    if (!p.ok) return { error: p.reason };
    persist.setAllLabelFilters(true);
    clearRegionOverrides();
    broadcastFiltersState();
    syncAppLabelFiltersToHoyolab();
    pushMarkers();
    return true;
  },
  'filters:set_all_off': (pay) => {
    const p = sanitizePanelActionPayload('filters:set_all_off', pay);
    if (!p.ok) return { error: p.reason };
    persist.setAllLabelFilters(false);
    clearRegionOverrides();
    broadcastFiltersState();
    syncAppLabelFiltersToHoyolab();
    pushMarkers();
    return false;
  },
  'filters:region': (pay) => {
    const p=sanitizePanelActionPayload('filters:region',pay);
    if(!p.ok)return {error:p.reason};
    const {map_id,area_id,label_ids,enabled}=p.value as {map_id:number;area_id:number;label_ids:number[];enabled:boolean};
    const valid=new Set((db.prepare('SELECT DISTINCT label_id FROM marker_cache WHERE map_id=? AND area_id=?').all(map_id,area_id) as Array<{label_id:number}>).map(r=>r.label_id));
    if(!label_ids.every(id=>valid.has(id)))return {error:'지역에 없는 마커 종류'};
    const cur=panelPreferences();
    const next={...cur,regionFilters:setRegionLabels(cur.regionFilters??{},map_id,area_id,label_ids,enabled)};
    persist.setSetting('panel',next);broadcast('panel:settings',next);pushMarkers();return true;
  },
  'panel:tree': (pay) => {
    const p=sanitizePanelActionPayload('panel:tree',pay);
    if(!p.ok)return {error:p.reason};
    const cur=panelPreferences();
    const next={...cur,treeExpanded:{...cur.treeExpanded,[String(p.value.key)]:p.value.value===true}};
    persist.setSetting('panel',next);broadcast('panel:settings',next);return true;
  },
  'panel:collapse': (pay) => {
    const p = sanitizePanelActionPayload('panel:collapse', pay);
    if (!p.ok) return { error: p.reason };
    persist.setSetting('panel.collapsed', p.value.value === true);
    broadcast('panel:collapse', p.value.value === true);
    return { collapsed: p.value.value === true };
  },
  'panel:hide_collected': (pay) => {
    const p = sanitizePanelActionPayload('panel:hide_collected', pay);
    if (!p.ok) return { error: p.reason };
    const value = p.value.value === true;
    const cur = persist.getSetting<{ opacity: number; markerSize: number; hideCollected?: boolean }>('panel', { opacity: 0.9, markerSize: 1.0 });
    persist.setSetting('panel', { ...cur, hideCollected: value });
    broadcast('panel:settings', { ...cur, hideCollected: value });
    pushMarkers();
    return { hideCollected: value };
  },
  'app:open_settings': () => {
    createMainWindow();
    if (mainWin && !mainWin.isDestroyed() && !mainWin.isVisible()) mainWin.show();
    return { open: true };
  },
  'panel:tab': (pay) => {
    const p = sanitizePanelActionPayload('panel:tab', pay);
    if (!p.ok) return { error: p.reason };
    // 활성 탭은 renderer store의 권위값으로 두 창에 반영한다(세션 한정, 저장 안 함).
    const tab = p.value.tab === 'settings' ? 'settings' : 'markers';
    broadcast('panel:tab', tab);
    return { tab };
  },
};

/**
 * 패널 press 경로: 마커 입력과 동등하게 press 상관 + chord 검증으로 action을 1회 실행한다.
 * - mac Control+좌클릭이 contextmenu로 도착해도 물리 좌 판정이면 실행한다.
 * - 물리 우 press(favorite 분류)는 패널 액션을 수행하지 않는다(버튼/체크박스는 좌클릭 결합).
 * - 적용/기록은 resolver(applyResolvedClaim) 단일 경로: 결합/해석 실패 시 fail closed.
 */
function routePanelInput(
  body: unknown,
  sender: Electron.WebContents | null,
): { ok: boolean; reason?: string; executed?: string } {
  const p = body as { action?: unknown; domEvent?: unknown; press?: { id?: unknown; downAt?: unknown } | null; payload?: Record<string, unknown> } | null;
  const reject = (reason: string): { ok: false; reason: string } => {
    inputRouteLog.push({ ok: false, gestureId: null, kind: null, reason, at: Date.now(), markerKey: `panel:${String(p?.action ?? '?')}`, domEvent: String(p?.domEvent ?? '?') });
    if (inputRouteLog.length > 128) inputRouteLog.shift();
    return { ok: false, reason };
  };
  if (!p || typeof p !== 'object' || typeof p.action !== 'string' || !(p.domEvent === 'click' || p.domEvent === 'contextmenu')) {
    return reject('panel payload 형식 오류');
  }
  if (!(panelActionMap[p.action])) return reject(`알 수 없는 패널 액션(${p.action})`);
  // payload를 claim 이전에 검증해 잘못된 요청이 press를 소비하지 않게 한다.
  const sanitized = sanitizePanelActionPayload(p.action, p.payload ?? null);
  if (!sanitized.ok) return reject(sanitized.reason);
  const sanitizedPayload = sanitized.value;
  if (!overlay || overlay.isDestroyed() || sender !== overlay.webContents) return reject('IPC sender가 overlay 아님');
  if (!overlayVisible) return reject('오버레이 비표시 중 이벤트');
  const monitorFresh = Date.now() - lastModifierAt < 350;
  if (!clickMode && !monitorFresh) return reject('helper 만료(heartbeat stale)');
  let press: { id: number; downAt: number } | null = null;
  if (p.press != null) {
    if (typeof p.press !== 'object' || !Number.isFinite(p.press.id) || !Number.isFinite(p.press.downAt)) return reject('press 형식 오류');
    if (Number(p.press.downAt) <= profileSwitchedAt) return reject('이전 프로필의 press');
    press = { id: Number(p.press.id), downAt: Number(p.press.downAt) };
  }
  // 클릭 모드 + 수식 키 모니터 부재: DOM 이벤트를 그대로 수용해 액션을 1회 실행한다.
  if (clickMode && !monitorFresh) {
    if (p.domEvent !== 'click') return reject('물리 우 press — 패널 액션 없음');
    if (press === null) return reject('press 연결 없음(DOM straight IPC)');
    if (directPressConsumed.has(press.id)) return reject('같은 press 중복(이미 처리됨)');
    directPressConsumed.add(press.id);
    if (directPressConsumed.size > 128) {
      const oldest = directPressConsumed.values().next().value as number;
      directPressConsumed.delete(oldest);
    }
    panelActionMap[p.action]!(sanitizedPayload);
    inputRouteLog.push({ ok: true, gestureId: 'DOM', kind: null, reason: `panel ${p.action} — 클릭 모드 DOM 직접 수용`, at: Date.now(), markerKey: `panel:${p.action}`, domEvent: p.domEvent });
    if (inputRouteLog.length > 128) inputRouteLog.shift();
    return { ok: true, executed: p.action };
  }
  const decision = gestureTracker.claimRequest({
    at: Date.now(),
    domEvent: p.domEvent as 'click' | 'contextmenu',
    state: modifierState,
    markerKey: `panel:${p.action}`,
    healthy: monitorFresh,
    press,
    target: 'panel',
    action: p.action,
    payload: sanitizedPayload,
  });
  if (!decision.ok) {
    inputRouteLog.push({ ...decision, at: Date.now(), markerKey: `panel:${p.action}`, domEvent: p.domEvent });
    if (inputRouteLog.length > 128) inputRouteLog.shift();
    return { ok: false, reason: decision.reason };
  }
  // resolver는 claim 시점에 실행되어 물리 좌(favorite이 아니라 collected 분류)일 때 액션을 적용하고
  // 실패하면 press를 차단한다. 여기서는 결정만 회신한다.
  return { ok: true, executed: p.action };
}

/**
 * pending 해석 resolver: 제스처 트래커가 후행 native sample로 press를 해석하면,
 * 해석 시점의 route 정책을 재검증한 뒤 mutation/액션을 적용한다(DOM-first 순서 역전 처리).
 * 실패 시 false → 트래커가 fail closed로 press를 차단한다(비슷한 mutation 재시도 없음).
 */
function applyResolvedClaim(rc: ResolvedClaim): boolean {
  const fail = (reason: string): false => {
    inputRouteLog.push({ ok: false, gestureId: rc.gestureId, kind: null, reason, at: Date.now(), markerKey: rc.markerKey, domEvent: rc.domEvent });
    if (inputRouteLog.length > 128) inputRouteLog.shift();
    return false;
  };
  if (!browserLikeWindow()) return fail('해석 시점 overlay 소실');
  if (!overlayVisible) return fail('해석 시점 오버레이 비표시');
  if (Date.now() - lastModifierAt >= 350) return fail('해석 시점 helper 심박 만료');
  // — 패널 target: 마커 route 재검증 대신 액션을 실행한다(지도 개방을 강제하지 않는다; 패널은 표시 중일 때만 들어온다).
  //   물리 우 press(favorite 분류)는 발화하지 않는다 — 버튼/체크박스는 좌클릭 결합.
  if (rc.target === 'panel') {
    const action = rc.action ?? '';
    if (!(panelActionMap[action])) return fail(`알 수 없는 패널 액션(${action})`);
    if (rc.kind !== 'collected') {
      inputRouteLog.push({ ok: false, gestureId: rc.gestureId, kind: null, reason: '물리 우 press — 패널 액션 없음', at: Date.now(), markerKey: rc.markerKey, domEvent: rc.domEvent });
      if (inputRouteLog.length > 128) inputRouteLog.shift();
      return false;
    }
    panelActionMap[action]!(rc.payload ?? {});
    const reason = rc.origin === 'pending' ? `panel ${action} 실행 — pending 해석(물리 sample 도착)` : `panel ${action} 실행 (${rc.domEvent})`;
    inputRouteLog.push({ ok: true, gestureId: rc.gestureId, kind: null, reason, at: Date.now(), markerKey: rc.markerKey, domEvent: rc.domEvent });
    if (inputRouteLog.length > 128) inputRouteLog.shift();
    return true;
  }
  if (mapOpen !== true && !minimapInputMode()) return fail('해석 시점 지도/미니맵 유효하지 않음');
  const [mapIdRaw, pointIdRaw] = rc.markerKey.split(':');
  const mapId = Number(mapIdRaw), pointId = Number(pointIdRaw);
  if (!Number.isFinite(pointId) || pointId < 0) return fail('synthetic marker · 수집 불가');
  const marker = currentMarkers.find((m) => m.map_id === mapId && m.point_id === pointId);
  if (!marker) return fail(`해석 시점 표시 마커 없음(${rc.markerKey})`);
  if (!markerHitRegistered(rc.markerKey)) return fail('해석 시점 히트타깃 등록 없음(가림/스크롤/화면밖/언마운트)');
  if (rc.kind === 'collected') {
    applyCollected(mapId, [{ point_id: pointId, collected: !marker.collected }]);
  } else {
    persist.atomic(() => {
      const uh = persist.applyFavorites(mapId, [{ point_id: pointId, favorite: !marker.favorite }]);
      persist.pushUndo({ kind: 'favorites', map_id: mapId, entries: uh.previous });
    });
    pushMarkers();
  }
  const reason = rc.origin === 'pending' ? `${rc.reason} — pending 해석(물리 sample 도착)` : rc.reason;
  inputRouteLog.push({ ok: true, gestureId: rc.gestureId, kind: rc.kind, reason, at: Date.now(), markerKey: rc.markerKey, domEvent: rc.domEvent });
  if (inputRouteLog.length > 128) inputRouteLog.shift();
  return true;
}

/**
 * 렌더러 DOM 이벤트(click/contextmenu) → 물리 제스처 라우팅.
 * - 분류는 native 물리 비트 기반(gesture.ts): mac ctrl+좌클릭 contextmenu도 좌클릭으로 처리한다.
 * - [검증 순서] (1) payload 형식 (2) IPC sender (3) overlay/map 표시·도우미 심박 (4) 표시 마커 정체
 *   (5) 현재 등록된 히트타깃(클리핑 통과분) (6) press 상관 + 시작 소유권 + chord(제스처 트래커).
 *     표시 배열에 남은 마커만 확인해서는 안 된다: 숨김·helper 만료·unmount 후 지연 이벤트를 거부한다.
 * - 한 press 한 mutation; 서로 다른 빠른 클릭은 각각 처리. chord가 아니면 게임으로 통과(변형 없음).
 */
function routeMarkerInput(
  p: unknown,
  sender: Electron.WebContents | null,
): { ok: boolean; reason?: string; mutated?: 'collected' | 'favorite' } {
  const reject = (reason: string, kind: string | null): { ok: false; reason?: string } => {
    inputRouteLog.push({ ok: false, gestureId: null, kind: null, reason, at: Date.now(), markerKey: markerKeyOf(p), domEvent: kind ?? String((p as { kind?: string } | null)?.kind ?? '?') });
    if (inputRouteLog.length > 128) inputRouteLog.shift();
    return { ok: false, reason };
  };
  const markerKeyOf = (q: unknown): string => {
    const r = q as { map_id?: unknown; point_id?: unknown };
    return `${r?.map_id}:${r?.point_id}`;
  };
  // 1) payload 형식
  if (!p || typeof p !== 'object') return reject('payload 형식 오류(객체 아님)', null);
  const q = p as { kind?: unknown; map_id?: unknown; point_id?: unknown; press?: { id?: unknown; downAt?: unknown } };
  if ((q.kind !== 'click' && q.kind !== 'contextmenu') || !Number.isFinite(q.map_id) || !Number.isFinite(q.point_id)) {
    return reject(`payload 형식 오류(kind=${String(q.kind)})`, null);
  }
  // 게임 아이콘에서 만든 synthetic 구조물 마커(point_id < 0)는 수집/즐겨찾기 대상이 아니다.
  if (Number(q.point_id) < 0) return reject('synthetic marker · 수집 불가', q.kind as string);
  let press: { id: number; downAt: number } | null = null;
  if (q.press !== undefined && q.press !== null) {
    if (typeof q.press !== 'object' || !Number.isFinite(q.press.id) || !Number.isFinite(q.press.downAt)) {
      return reject('press 형식 오류', q.kind as string);
    }
    if (Number(q.press.downAt) <= profileSwitchedAt) return reject('이전 프로필의 press', q.kind as string);
    press = { id: Number(q.press.id), downAt: Number(q.press.downAt) };
  }
  const markerKey = markerKeyOf(p);
  const domEvent = q.kind as string;
  // 2) sender: 오버레이 창의 IPC만 수용(control/기타 창 거부)
  if (!overlay || overlay.isDestroyed() || sender !== overlay.webContents) return reject('IPC sender가 overlay 아님', domEvent);
  // 3) 표시/심박: 숨김·지도 종료·helper 만료 후 지연 이벤트 거부
  //    클릭 모드에서는 수식 키 모니터가 필요 없다(아래 직접 수용 경로 참조).
  if (!overlayVisible) return reject('오버레이 비표시 중 이벤트', domEvent);
  const monitorFresh = Date.now() - lastModifierAt < 350;
  if (!clickMode && !monitorFresh) return reject('helper 만료(heartbeat stale)', domEvent);
  if (!mapOpen && !minimapInputMode()) return reject('지도/미니맵 미표시 이벤트', domEvent);
  // 4) 표시 마커 정체(현재 map 표시 배열에 존재 + 지도 일치)
  const marker = currentMarkers.find((m) => m.map_id === q.map_id && m.point_id === q.point_id);
  if (!marker) return reject(`표시 중 마커 없음(${markerKey})`, domEvent);
  // 5) 현재 등록된 히트타깃(화면밖· 패널 가림·스크롤 절단·unmount 요소 제외)
  //    미니맵은 로스터+shift로 클릭 시점의 표시 여부를 직접 재검증한다.
  if (!markerHitRegistered(markerKey)) return reject('히트타깃 등록 없음(가림/스크롤/화면밖/언마운트)', domEvent);
  // 6a) 클릭 모드 + 수식 키 모니터 부재: OS가 이 클릭을 오버레이 창에 전달했으므로
  //     Chromium DOM 이벤트를 그대로 수용한다. press 식별자로 중복 적용을 막는다.
  //     (원신 관리자 권한 포커스 중 GetAsyncKeyState가 0을 반환하는 환경의 폴백)
  if (clickMode && !monitorFresh) return applyDirectMarkerClaim(markerKey, domEvent as 'click' | 'contextmenu', press, domEvent);
  // 6b) gesture 트래커: press 상관·시작 소유권·claim 시점 chord·무효화·claim-once.
  //    mutation 적용과 ok 기록은 resolver(applyResolvedClaim) 단일 경로에서:
  //    direct 결합/pending 해석 모두 이 재검증을 거친다(이중 적용 방지).
  const decision = gestureTracker.claimRequest({
    at: Date.now(),
    domEvent: domEvent as 'click' | 'contextmenu',
    state: modifierState,
    markerKey,
    healthy: monitorFresh,
    press,
  });
  if (!decision.ok) {
    inputRouteLog.push({ ...decision, at: Date.now(), markerKey, domEvent });
    if (inputRouteLog.length > 128) inputRouteLog.shift();
    return { ok: false, reason: decision.reason };
  }
  return { ok: true, mutated: decision.kind ?? undefined };
}

/**
 * 클릭 모드에서 수식 키 모니터가 없을 때의 DOM 직접 수용 경로.
 * - OS 히트테스트가 이 클릭을 오버레이에 전달했으므로 DOM 이벤트를 신뢰한다.
 * - press.id로 한 press 한 mutation만 적용한다(트래커와 동일한 claim-once 규칙).
 * - 좌클릭=수집, contextmenu=즐겨찾기(Windows 우클릭과 동일한 분류).
 */
function applyDirectMarkerClaim(
  markerKey: string,
  domEvent: 'click' | 'contextmenu',
  press: { id: number; downAt: number } | null,
  domEventLabel: string,
): { ok: boolean; mutated?: 'collected' | 'favorite'; reason?: string } {
  const fail = (reason: string): { ok: false; reason?: string } => {
    inputRouteLog.push({ ok: false, gestureId: 'DOM', kind: null, reason, at: Date.now(), markerKey, domEvent: domEventLabel });
    if (inputRouteLog.length > 128) inputRouteLog.shift();
    return { ok: false, reason };
  };
  if (press === null) return fail('press 연결 없음(DOM straight IPC)');
  if (directPressConsumed.has(press.id)) return fail('같은 press 중복(이미 처리됨)');
  if (Number(press.downAt) <= profileSwitchedAt) return fail('이전 프로필의 press');
  const [mapIdRaw, pointIdRaw] = markerKey.split(':');
  const mapId = Number(mapIdRaw), pointId = Number(pointIdRaw);
  if (!Number.isFinite(pointId) || pointId < 0) return fail('synthetic marker · 수집 불가');
  const marker = currentMarkers.find((m) => m.map_id === mapId && m.point_id === pointId);
  if (!marker) return fail(`표시 중 마커 없음(${markerKey})`);
  if (!markerHitRegistered(markerKey)) return fail('히트타깃 등록 없음(가림/스크롤/화면밖/언마운트)');
  directPressConsumed.add(press.id);
  if (directPressConsumed.size > 128) {
    const oldest = directPressConsumed.values().next().value as number;
    directPressConsumed.delete(oldest);
  }
  const kind: 'collected' | 'favorite' = domEvent === 'contextmenu' ? 'favorite' : 'collected';
  if (kind === 'collected') {
    applyCollected(mapId, [{ point_id: pointId, collected: !marker.collected }]);
  } else {
    persist.atomic(() => {
      const uh = persist.applyFavorites(mapId, [{ point_id: pointId, favorite: !marker.favorite }]);
      persist.pushUndo({ kind: 'favorites', map_id: mapId, entries: uh.previous });
    });
    pushMarkers();
  }
  inputRouteLog.push({ ok: true, gestureId: 'DOM', kind, reason: `클릭 모드 DOM 직접 수용 (${domEvent})`, at: Date.now(), markerKey, domEvent: domEventLabel });
  if (inputRouteLog.length > 128) inputRouteLog.shift();
  return { ok: true, mutated: kind };
}

function startCapture(source: 'window' | 'fixture'): void {
  minimumLocationCapturedAt=0;
  markerZoomSizer.reset();markerZoomScale=1;
  clearCalibrationCaches();
  resetMinimapState();
  if (source !== 'fixture' && fixtureGuard.denyCapture(`startCapture(${source})`)) return;
  startRequested = true;
  // 관리자 권한 게임 포커스 중 조합키 감지 차단 여부를 진단에 반영한다.
  if (source === 'window' && selectedPid) checkGameElevation(selectedPid);
  engineHandleRef?.client.startCapture(source);
  engineStarted = true;
  syncHoyolabMapVisibility();
}

/** 로컬 변경을 큐에 넣을 때 사용하는 계정. 브라우저 계정 확인 전에도 보존하고, 전송은 확인 후에만 한다. */
function queueAccount(): string | null {
  const profile = persist.profile();
  return profile.kind === 'sync' && profile.account_id ? profile.account_id : null;
}

async function ensureWritableAccount(): Promise<string | null> {
  const profile = persist.profile();
  if (profile.kind !== 'sync' || !profile.account_id) return null;
  let status = sync.status;
  if (!status.account_known) {
    await sync.fetchAccount();
    status = sync.status;
  }
  return status.account_known && status.account === profile.account_id ? profile.account_id : null;
}

function syncTargetMapId(): number | null {
  // 게임 지도가 닫혀 있어도 HoYoLAB 탭이 보고 있는 지도를 대상으로 삼는다.
  return currentMapId ?? manualMapId ?? sync.pageMapId;
}

/** 현재 지도의 원격 marked 스냅샷만 읽는다(좌표 생략). 완전한 응답만 반환한다.
 *  reuse: 확인 대화상자에 보여준 직전 sync:diff 스냅샷 — 같은 것을 적용하기 위해
 *  두 번째 원격 읽기(최대 수십 초)를 건너뛴다. 검증은 parseReusableSnapshot이 한다. */
async function remoteCollectedSnapshot(reuse: RemoteSnapshotReuse | null = null): Promise<{ ok: true; mapId: number; account: string; collected: number[] } | { ok: false; error: string }> {
  if (reuse) {
    log(db, 'info', 'sync', `원격 상태 재사용 map=${reuse.mapId} collected=${reuse.collected.length} (${Math.round((Date.now() - reuse.at) / 1000)}초 전 스냅샷)`);
    return { ok: true, mapId: reuse.mapId, account: reuse.account, collected: reuse.collected };
  }
  // 게임/수동 지도가 없으면 HoYoLAB 관리 창의 현재 지도와 계정을 먼저 새로 확인한다.
  // 관리 창에서 지도를 바꾼 경우에도 이전 지도 ID로 조회하지 않는다.
  if (currentMapId == null && manualMapId == null) {
    await sync.fetchAccount();
  }
  const mapId = syncTargetMapId();
  if (mapId == null) {
    return { ok: false, error: 'HoYoLAB 관리 창에서 현재 지도를 확인하지 못했습니다. 관리 창의 지도 페이지가 열린 뒤 다시 시도해 주세요.' };
  }
  const startedAt = Date.now();
  log(db, 'info', 'sync', `원격 상태 읽기 요청 map=${mapId} (HoYoLAB 관리 창 경유)`);
  const r = await sync.refreshRemote(mapId, null, null, 'manual_refresh', false);
  if (!r) {
    // null은 '관리 창 미준비'와 '응답 시간 초과' 둘 다 될 수 있다. 상태로 구분해 안내한다.
    const disconnected = sync.status.state === 'disconnected';
    return { ok: false, error: disconnected
      ? 'HoYoLAB 관리 창이 준비되지 않았습니다. 설정 창에서 HoYoLAB 관리 창을 열고 로그인해 주세요.'
      : 'HoYoLAB 관리 창 응답이 없습니다. 관리 창 상태를 확인한 뒤 다시 시도해 주세요.' };
  }
  if (!r.ok) return { ok: false, error: r.error ?? 'HoYoLAB 조회 실패' };
  if (!r.account) return { ok: false, error: 'HoYoLAB 로그인 계정을 확인하지 못했습니다. 관리 창에서 로그인해 주세요.' };
  if (!r.complete) return { ok: false, error: '원격 수집 목록이 완전한 스냅샷으로 확인되지 않아 덮어쓰지 않았습니다.' };
  log(db, 'info', 'sync', `원격 상태 읽기 완료 map=${mapId} collected=${(r.collected ?? []).length} elapsed=${Date.now() - startedAt}ms`);
  return { ok: true, mapId, account: r.account, collected: r.collected ?? [] };
}

/** withDeadline 마감 초과를 앱 로그에 남긴다. log() 자체가 실패해도 콘솔로 떨어진다. */
function deadlineLogged(label: string): (ms: number) => void {
  return (ms) => {
    const message = `${label} 마감 초과(${Math.round(ms / 1000)}초) — 내부 대기가 끝나지 않아 중단했다`;
    try { log(db, 'warn', 'sync', message); } catch { console.warn(`[sync] ${message}`); }
  };
}

function backupCurrentProfile(reason: string): string {
  const dir = path.join(userDataDir, 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${reason}-${new Date().toISOString().replace(/[:.]/g, '-')}-${persist.profileId}.json`);
  fs.writeFileSync(file, JSON.stringify(persist.exportProfile(), null, 2), { mode: 0o600, flag: 'wx' });
  return file;
}

function remoteDiff(mapId: number, collected: number[]): { changed: number; mark: number; unmark: number } {
  const remote = new Set(collected);
  const local = persist.getCollected(mapId);
  let mark = 0;
  let unmark = 0;
  for (const id of local) if (!remote.has(id)) mark += 1;
  for (const id of remote) if (!local.has(id)) unmark += 1;
  return { changed: mark + unmark, mark, unmark };
}

function applyRemoteSnapshot(mapId: number, account: string, collected: number[]): number {
  let changed = 0;
  persist.atomic(() => {
    const result = persist.replaceCollectedFromRemote(mapId, account, collected);
    changed = result.changed;
    if (result.previous.length) persist.pushUndo({ kind: 'collected', map_id: mapId, entries: result.previous });
  });
  markerStateCache = null;
  countsSignature = '';
  pushMarkers();
  return changed;
}

function applyCollected(mapId: number, updates: Array<{ point_id: number; collected: boolean }>): { ok: boolean; applied: number } {
  if (!updates.length) return {ok:true,applied:0};
  // synthetic(음수) ID는 표시 전용이므로 어떤 경로에서도 수집 DB에 쓰지 않는다.
  const safeUpdates = updates.filter(u => Number.isFinite(u.point_id) && u.point_id >= 0);
  if (!safeUpdates.length) return {ok:false,applied:0};
  persist.atomic(() => {
    const uh = persist.applyCollected(mapId, safeUpdates.map(u => ({...u,source:'local'})));
    persist.pushUndo({kind:'collected',map_id:mapId,entries:uh.previous});
    persist.enqueue(queueAccount(),mapId,safeUpdates.map(u => ({point_id:u.point_id,action:u.collected?'mark':'unmark'})));
  });
  sync.scheduleFlush(); pushMarkers();
  return {ok:true,applied:safeUpdates.length};
}

function broadcastProfile(): void { broadcast('profile:changed', {...(ipcHandlerMap['state:get'](null) as object),markers:currentMarkers}); }
function switchProfile(id: string): void {
  const next = persist.activateProfile(id); // validates before invalidating existing state
  gestureTracker.invalidate('프로필 변경');
  profileEpoch++; profileSwitchedAt = Date.now();
  clearMinimapRoster();
  registeredMarkerKeys.clear(); currentMarkers = [];
  broadcast('markers:set', []);
  persist = next;
  sync.setProfile(next);
  hoyolabFilterSyncState.resetValues(persist.getLabelFilters());
  syncAppLabelFiltersToHoyolab(undefined, true);
  broadcastProfile();
  broadcastFiltersState();
  broadcast('panel:settings', persist.getSetting('panel',{opacity:0.9,markerSize:1,hideCollected:false}));
  broadcast('panel:collapse', persist.getSetting('panel.collapsed',false));
  pushMarkers();
}

function importProgress(parsed: unknown): {ok:boolean; profile_id?:string; reason?:string} {
  try {
    const target = importProfile(persist,parsed,currentMapId ?? manualMapId);
    broadcastProfile();
    return {ok:true,profile_id:target.profileId};
  } catch(error) { return {ok:false,reason:String(error)}; }
}
function exportProgress(): {ok:boolean;json:string} { return {ok:true,json:JSON.stringify(persist.exportProfile())}; }

for (const [ch, fn] of Object.entries(ipcHandlerMap)) {
  ipcMain.handle(ch, async (e, payload) => {
    try {
      // sender 검증: markers:input 등 일부 핸들러는 overlay 창의 IPC만 수용한다.
      if (payload && typeof payload === 'object' && '__genshinOverlayProfile' in payload) {
        const envelope = payload as {__genshinOverlayProfile:number;payload:unknown};
        if (envelope.__genshinOverlayProfile !== profileEpoch) return {ok:false,error:'프로필이 변경되었습니다. 다시 시도해 주세요.'};
        payload = envelope.payload;
      }
      return await fn(payload, e.sender);
    } catch (err) {
      log(db, 'error', 'ipc', `${ch} 실패: ${String(err)}`);
      return { error: String(err) };
    }
  });
}

// HoYoLAB 지도 페이지의 우클릭 마커 히트만 수용한다(전용 preload → main).
ipcMain.on('hoyolab_map:marker_input', (event, payload) => {
  try { handleHoyolabMapMarkerInput(payload, event.sender); } catch (error) { log(db, 'warn', 'hoyolab-map', `마커 입력 처리 실패: ${String(error)}`); }
});

// HoYoLAB 지도 창 페이지 위쪽 접기/펼치기 버튼(전용 preload → main).
ipcMain.on('hoyolab_map:collapse_toggle', (event) => {
  try {
    const wc = hoyolabWebContents();
    if (!wc || event.sender !== wc) return;
    if (hoyolabManagerMode) return;
    setHoyolabMapCollapsed(!hoyolabMapCollapsed);
  } catch (error) {
    log(db, 'warn', 'hoyolab-map', `지도 창 접기/펼치기 실패: ${String(error)}`);
  }
});

// HoYoLAB 관리 창/지도 창의 사이트 핀/언핀 변경(전용 preload → main).
ipcMain.on('hoyolab_map:pin_changed', (event, payload) => {
  try { handleHoyolabPinChanged(payload, event.sender); } catch (error) { log(db, 'warn', 'hoyolab-map', `핀 동기화 실패: ${String(error)}`); }
});

// HoYoLAB 관리 창/지도 창의 마커 표시 선택 변경 이벤트(전용 preload → main).
ipcMain.on('hoyolab_map:labels_changed', (event, payload) => {
  try {
    const wc = hoyolabWebContents();
    if (!wc || event.sender !== wc) return;
    const p = payload as { labels?: unknown; groups?: unknown; page_map_id?: unknown; baseline?: unknown } | null;
    if (!p || typeof p !== 'object') return;
    const rawMapId = Number(p.page_map_id);
    enqueueHoyolabFilterEvent(
      'mapWindow', p.labels, p.groups,
      Number.isSafeInteger(rawMapId) && rawMapId > 0 ? rawMapId : null,
      p.baseline === true,
    );
  } catch (error) {
    log(db, 'warn', 'hoyolab-map', `마커 표시 선택 이벤트 처리 실패: ${String(error)}`);
  }
});

// ==================== 표시 상태 ====================

/** Windows는 전체화면 전환 뒤 topmost 밴드를 잃을 수 있어 활성화 없이 다시 올린다. */
function raiseOverlay(): void {
  if (process.platform !== 'win32' || !overlay || overlay.isDestroyed()) return;
  overlay.setAlwaysOnTop(true, 'screen-saver');
  overlay.moveTop();
}

function showOverlay(): void {
  if (!startRequested) return;
  if (mapOpen) {
    if (!gameWindowReady) return;
  } else if (!minimapDataActive()) return;
  overlayVisible = true;
  raiseOverlay();
  if (overlay && !overlay.isDestroyed()) overlay.showInactive();
  updateInput();
  sendOverlayHoverMove(true);
}

function hideOverlay(): void {
  if (overlayTestUntil>Date.now() && !shuttingDown) return;
  overlayVisible = false;
  // 숨김 전환: 대기 중인 claim 요청을 모두 거부 가능하게 한다(숨김 후 지연 이벤트 방지).
  gestureTracker.invalidate('오버레이 숨김');
  lastHoverMove = null;
  if (overlay && !overlay.isDestroyed()) overlay.hide();
  updateInput();
}

function broadcast(channel: string, payload: unknown): void {
  if (shuttingDown) return;
  for (const win of [overlay,mainWin]) {
    if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(channel,payload);
  }
}

// ==================== 셀프테스트(--fixture --selftest) ====================
// 화면 이미지·실캡처 없이, 실제 overlay renderer store/DOM에서 증거를 수집한다:
//   마커 0 → 양수(located=true) → 지도 닫힘 시 0, 렌더러 콘솔 오류 없음.
// 결과는 GENSHIN_OVERLAY_SELFTEST_OUT 경로에 JSON으로 기록하고 exit code로 성공/실패를 알린다.

interface SelftestSample {
  t: number;
  /** store 기준 마커 수(브로드캐스트 수신값) */
  markerCount: number;
  /** DOM 히트 target(data-marker-hit) 중 화면 안쪽 좌표 개수 */
  screenMarkerCount: number;
  /** Pixi scene 자식 중 canvas CSSSize 안쪽 좌표 개수 */
  pixiVisible: number;
  canvasCss: { w: number; h: number } | null;
  canvasBacking: { w: number; h: number; resolution: number } | null;
  firstMapId: number | null;
  firstPointId: number | null;
  mapOpen: boolean;
  located: boolean;
  engineState: string;
  collapsed: boolean;
  /** probe 실패 유무 및 오류 메시지 */
  error: string | null;
}

const selftestSamples: SelftestSample[] = [];
const rendererConsoleErrors: string[] = [];

function startSelftest(): void {
  if (!overlay) return;
  const startedAt = Date.now();
  overlay.webContents.on('console-message', (_e: unknown, level: number | unknown, message: string) => {
    if (typeof level === 'number' && level >= 2) rendererConsoleErrors.push(message);
  });
  const sample = setInterval(() => {
    const t = Date.now() - startedAt;
    void overlay?.webContents
      .executeJavaScript('window.__genshinOverlayProbe ? window.__genshinOverlayProbe() : null', true)
      .then((p) => {
        const o = p as {
          markerCount?: number; screenMarkerCount?: number; pixiVisible?: number;
          mapOpen?: boolean; located?: boolean; engineState?: string; collapsed?: boolean;
          firstMarker?: { map_id: number; point_id: number } | null;
          firstDomMarker?: { x: number; y: number; w: number; h: number } | null;
          canvasCss?: { w: number; h: number } | null;
          canvasBacking?: { w: number; h: number; resolution: number } | null;
        } | null;
        if (o === null) {
          selftestSamples.push({ t, markerCount: -1, screenMarkerCount: -1, pixiVisible: -1, canvasCss: null, canvasBacking: null, firstMapId: null, firstPointId: null, mapOpen: false, located: false, engineState: 'probing', collapsed: false, error: 'probe 미설치' });
          rendererConsoleErrors.push('probe 미설치');
          return;
        }
        selftestSamples.push({
          t,
          markerCount: o.markerCount ?? -1,
          screenMarkerCount: o.screenMarkerCount ?? -1,
          pixiVisible: o.pixiVisible ?? -1,
          canvasCss: o.canvasCss ? { w: o.canvasCss.w, h: o.canvasCss.h } : null,
          canvasBacking: o.canvasBacking ? { w: o.canvasBacking.w, h: o.canvasBacking.h, resolution: o.canvasBacking.resolution } : null,
          firstMapId: o.firstMarker?.map_id ?? null,
          firstPointId: o.firstMarker?.point_id ?? null,
          mapOpen: Boolean(o?.mapOpen),
          located: Boolean(o?.located),
          engineState: String(o?.engineState ?? 'unknown'),
          collapsed: Boolean(o?.collapsed),
          error: null,
        });
        if (o.markerCount === undefined || o.screenMarkerCount === undefined || o.pixiVisible === undefined) {
          rendererConsoleErrors.push('probe 미완성(missing screen/pixi fields)');
        }
      })
      .catch((e) => selftestSamples.push({ t, markerCount: -1, screenMarkerCount: -1, pixiVisible: -1, canvasCss: null, canvasBacking: null, firstMapId: null, firstPointId: null, mapOpen: false, located: false, engineState: 'probing', collapsed: false, error: String(e) }));
  }, 400);
  setTimeout(() => { clearInterval(sample); finishSelftest(); }, 78000);
}

function zeroShown(s: SelftestSample): boolean {
  return s.markerCount === 0 && s.screenMarkerCount === 0 && s.pixiVisible === 0;
}

function finishSelftest(): void {
  // 객판 증거 기준: DOM 히트 target + Pixi renderer 쪽 모두 화면안 마커 > 0 이어야 한다.
  // canvas는 CSS 크기 > 0이고 backing(resolution 적용)이 CSS 크기 이상이어야 한다.
  const positives = selftestSamples.filter((s) =>
    s.markerCount > 0 && s.screenMarkerCount > 0 && s.pixiVisible > 0 && s.located && s.mapOpen &&
    s.canvasCss !== null && s.canvasCss.w > 0 && s.canvasCss.h > 0 &&
    s.canvasBacking !== null && s.canvasBacking.w >= s.canvasCss.w && s.canvasBacking.resolution >= 1,
  );
  const canvasOk = positives.length > 0 && positives.every(s=>s.canvasCss?.w===gameContent.width && s.canvasCss?.h===gameContent.height);
  // Pixi initializes asynchronously: -1 means no renderer observation yet,
  // not a nonzero marker count. The first initialized scene must still be empty.
  const first = selftestSamples.find(s => s.pixiVisible >= 0 && s.canvasCss !== null && s.canvasCss.w > 0 && s.canvasCss.h > 0) ?? null;
  const last = selftestSamples.length > 0 ? selftestSamples[selftestSamples.length - 1] : null;
  const firstZeroOk = first ? zeroShown(first) : false;
  const firstPositiveIdx = selftestSamples.findIndex((s) => positives.length > 0 && s === positives[0]);
  // 실험: 양수 이후 지도가 열린 채 추적 실패.Selenium 찾기(mapOpen && !located && 모든 개수 0)
  // fixture의 content=noise 장면이 명시적으로 만든 상태여야 한다(닫힘 hysteresis 중간 우연 통과 금지).
  const failureSamples = selftestSamples.filter((s) => s.mapOpen && !s.located && zeroShown(s));
  const explicitFailure = failureSamples.some((s) =>
    positives.some((p2) => p2.t < s.t) && positives.some((p3) => p3.t > s.t),
  );
  // 지도 닫힘 완료: 양수 이후 mapOpen=false 로 전환되어 모든 개수 0
  const closeReset = selftestSamples.some((s) => !s.mapOpen && zeroShown(s) && positives.some((p2) => p2.t < s.t));
  const openedWithoutLocation = failureSamples.length;
  const endZeroOk = last ? !last.mapOpen && zeroShown(last) : false;
  const fencedErrorSamples = selftestSamples.filter((s) => s.error !== null);
  const ok =
    firstZeroOk &&           // 초기 0
    canvasOk &&             // 투영에 쓰는 전체 DIP 영역과 canvas 크기가 일치
    positives.length > 0 &&  // 실제 표시(양수, 화면안 DOM+Pixi 동시에, canvas 사이즈 유효)
    explicitFailure &&       // 양수 → 위치실패(지도 유지) → 복구 양수
    closeReset &&            // 지도 닫힘 → 0(전 필드)
    endZeroOk &&
    fencedErrorSamples.length === 0 &&
    rendererConsoleErrors.length === 0;
  const result = {
    ok,
    samples: selftestSamples,
    rendererErrors: rendererConsoleErrors,
    evidence: {
      firstZero: firstZeroOk,
      positiveSampleCount: positives.length,
      positiveMarkerRange: positives.length ? [Math.min(...positives.map((p3) => p3.markerCount)), Math.max(...positives.map((p3) => p3.markerCount))] : null,
      firstPositiveIdx,
      canvasSized: canvasOk,
      expectedCanvasCss: {w:gameContent.width,h:gameContent.height},
      canvasCssSample: positives[0]?.canvasCss ?? null,
      canvasBackingSample: positives[0]?.canvasBacking ?? null,
      explicitFailureAfterPositive: explicitFailure,
      locationFailureSampleCount: failureSamples.length,
      openedWithoutLocationCount: openedWithoutLocation,
      closedResetAfterPositive: closeReset,
      endZero: endZeroOk,
      probeFailureCount: fencedErrorSamples.length,
    },
  };
  const out = process.env.GENSHIN_OVERLAY_SELFTEST_OUT;
  try {
    if (out) fs.writeFileSync(out, JSON.stringify(result, null, 2), { mode: 0o600 });
  } catch (e) {
    console.error('selftest 결과 기록 실패', e);
  }
  console.log(`SELFTEST_${ok ? 'OK' : 'FAIL'}. samples=${selftestSamples.length} posSamples=${positives.length} probeFail=${fencedErrorSamples.length} errors=${rendererConsoleErrors.length}`);
  exitApp(ok ? 0 : 3);
}

// ==================== 입력 selftest(--fixture --selftest-input) ====================
// 실제 OS 클릭/화면 읽기 없이:
//   1) 가짜 native sample(수식 키+좌/우 물리 비트)을 main에 직접 공급
//   2) 실제 renderer DOM 이벤트(첫 마커 DOM 히트요소에 MouseEvent dispatch)로 markers:input을 통과시킨다
//   그리고 router 결정(routeLog)과 실제 store 상태를 증거로 남긴다.
// 검증: ordinary/Alt/Meta/blank mutation 0, CtrlShift+좌 found collected 1,
//       동일 제스처(click+contextmenu 2회 dispatch) mutation 1,
//       물리 우(contextmenu) favorite 1, 빠른 독립 클릭 2회 각 1 mutation,
//       DOM contextmenu fallback contextmenu(button=2 상황)도 수집 토글, 게임 드래그 유지(chord 변화→수신 유지, 해제→수신 해제).

interface InputStepCheck { name: string; pass: boolean; detail: string }
const inputChecks: InputStepCheck[] = [];
const receivingTimeline: Array<{ at: number; note: string; receiving?: boolean; armed?: boolean }> = [];

async function startInputSelftest(): Promise<void> {
  // selftest의 물리 상태/이벤트는 Ctrl+Shift(3)로 고정되어 있다. 기본값 변경과 무관하게
  // 복합 조합 경로를 그대로 검증하도록 조합키를 명시한다(프로세스 종료 시 저장하지 않음).
  overlayChordMask = CHORD_CTRL | CHORD_SHIFT;
  broadcastInputState(true);
  updateInput();
  const started = Date.now();
  const waitMarkers = async (ms = 60000): Promise<boolean> => {
    while (Date.now() - started < ms) {
      const p = await readProbe();
      if (p && (p.screenMarkerCount ?? 0) > 0 && Boolean(p.located)) return true;
      await sleep(400);
    }
    return false;
  };
  const hasTargets = async (): Promise<boolean> => {
    // inputTargets가 메인에 등록되기 전까지(오버레이 publish ~1초) 기다린다.
    while (Date.now() - started < 60000) {
      if (inputTargets.length > 0) return true;
      await sleep(200);
    }
    return false;
  };
  const waitUntilMarkers = await waitMarkers();
  inputChecks.push({ name: 'markers_visible_before_input', pass: Boolean(waitUntilMarkers), detail: 'fixture 진행 후 첫 화면안 마커 확인' });
  const hasT = await hasTargets();
  inputChecks.push({ name: 'targets_registered', pass: Boolean(hasT), detail: `inputTargets=${inputTargets.length}` });
  if (!waitUntilMarkers || !hasT || inputTargets.length === 0) { finishInputSelftest(); return; }

  let iconEvidence:{icons:number;opacity:number}|null=null;
  const iconDeadline=Date.now()+5000;
  do {
    iconEvidence=await overlay!.webContents.executeJavaScript(`({icons:window.__pixi_state?.().iconSprites??0,opacity:Number(getComputedStyle(document.querySelector('[data-overlay-root]')).opacity)})`).catch(()=>null);
    if(iconEvidence && iconEvidence.icons>0)break;
    await sleep(100);
  }while(Date.now()<iconDeadline);
  inputChecks.push({name:'bundledIconsAndTranslucentOverlay',pass:!!iconEvidence && iconEvidence.icons>0 && iconEvidence.opacity===.88,detail:JSON.stringify(iconEvidence)});

  // Replay zoom poses through the real main → store → Pixi/DOM path. No game input.
  const originalPose=latestLocation;
  const zoomEvidence:Array<{factor:number;diameter:number|null;iconExtent:number|null;hit:number|null;pass:boolean}>=[];
  if(originalPose){
    const manual=persist.getSetting<{markerSize?:number}>('panel',{markerSize:1}).markerSize??1;
    try{
      for(const [factor,expectedScale] of [[.75,1],[1,4/3],[1.5,36/25],[.75,1]]){
        const a=originalPose.affine;
        const affine=[...a] as LocationMessage['affine'];
        const cx=gameContent.width*gameScale.x/2,cy=gameContent.height*gameScale.y/2;
        for(const i of [0,1,3,4])affine[i]/=factor;
        affine[2]+=(a[0]*cx+a[1]*cy)*(1-1/factor);
        affine[5]+=(a[3]*cx+a[4]*cy)*(1-1/factor);
        handleLocation({...originalPose,zoom:originalPose.zoom*factor,affine});
        const expected=markerMetrics(manual,expectedScale);
        let rendered:{diameter:number;iconExtent:number;hit:number}|null=null;
        const deadline=Date.now()+3000;
        do{
          rendered=await overlay!.webContents.executeJavaScript(`({diameter:window.__pixi_state?.().markerDiameter??0,iconExtent:window.__pixi_state?.().iconExtent??0,hit:document.querySelector('[data-marker-hit]')?.getBoundingClientRect().width??0})`).catch(()=>null);
          if(rendered && Math.abs(rendered.diameter-expected.radius*2)<.02 && Math.abs(rendered.iconExtent-expected.radius*1.65)<.02 && rendered.hit===expected.hitHalf*2)break;
          await sleep(50);
        }while(Date.now()<deadline);
        zoomEvidence.push({factor,diameter:rendered?.diameter??null,iconExtent:rendered?.iconExtent??null,hit:rendered?.hit??null,pass:!!rendered && Math.abs(rendered.diameter-expected.radius*2)<.02 && Math.abs(rendered.iconExtent-expected.radius*1.65)<.02 && rendered.hit===expected.hitHalf*2});
      }
    }finally{handleLocation(originalPose);await sleep(150);}
  }
  inputChecks.push({name:'zoomScalesIconsAndHitTargets',pass:zoomEvidence.length===4 && zoomEvidence.every(e=>e.pass),detail:JSON.stringify(zoomEvidence)});

  // Exercise the actual app activation listener, without activating an OS app.
  mainWin?.hide();
  app.emit('activate');
  await sleep(200);
  inputChecks.push({name:'incidentalActivationDoesNotRaiseSettings',pass:!!mainWin && !mainWin.isVisible(),detail:'합성 activate 이벤트 중 캡처 활성: 설정 창 비표시 유지'});

  // 패널이 확장되면 fixture 지도의 우측 절반이 패널 뒤로 가려져 claim 가능한 마커가 0일 수 있다.
  // 실제 panel:collapse IPC로 접어 가림을 최소화하고(26px 탭만 남음), 모든 시나리오 끝에 복원한다.
  // 이 접기/펼치기 자체가 가림 충돌 상황을 만드는 유일한 현실적 조작이며 입력 정책 검증 대상이다.
  const collapseChanged = async (to: boolean): Promise<boolean> =>
    Boolean(await overlay?.webContents.executeJavaScript(`window.genshinOverlay ? window.genshinOverlay.invoke('panel:collapse', ${to}) : null`, true).catch(() => false));
  await collapseChanged(true);
  let collapsedReady = false;
  for (let i = 0; i < 30 && !collapsedReady; i++) {
    const p = await readProbe();
    collapsedReady = (p?.publishedStats?.markerKeys ?? 0) > 0 && Boolean(p?.collapsed);
    if (!collapsedReady) await sleep(250);
  }
  inputChecks.push({ name: 'panelCollapsedForClaimableTargets', pass: collapsedReady, detail: collapsedReady ? 'panel:collapse IPC로 접음 — 뒤 가림 최소화(등록 마커>0)' : '패널 접힘 후에도 등록 마커 0' });
  if (!collapsedReady) { finishInputSelftest(); return; }

  // 히트 rect geometry 일치: DOM hit rect(point_id 식별)와 동일 마커의 store 좌표·표시 크기가 일치해야 한다.
  // fixture 추적 중 위치 갱신이 계속되므로, rect/store가 충분히 안정된 순간에 비교한다.
  let geoDom: NonNullable<Probe['firstDomMarker']> | null = null, geoM: Probe['markerAtFirstDom'] | null = null, geoSize = 1,geoZoom=1;
  let geoCounts: Probe | null = null;
  for (let i = 0; i < 40; i++) {
    const g = await readProbe();
    geoCounts = g;
    const d = g?.firstDomMarker ?? null, m = g?.markerAtFirstDom ?? null;
    const pv = (g as { markerSize?: number } | null)?.markerSize ?? 1;
    const sameKey = d && m && (d.w === (geoDom?.w ?? -1)) && (Math.abs(m.x - (geoM?.x ?? 1e9)) < 0.5) && (Math.abs(m.y - (geoM?.y ?? 1e9)) < 0.5);
    if (d && m && sameKey) { geoDom = d; geoM = m; geoSize = pv;geoZoom=g?.markerZoomScale??1; break; }
    geoDom = d; geoM = m; geoSize = pv;geoZoom=g?.markerZoomScale??1;
    await sleep(250);
  }
  const expectedHalf = markerMetrics(geoSize,geoZoom).hitHalf;
  const geoOk = Boolean(
    geoDom && geoM &&
    Math.abs((geoDom.x + geoDom.w / 2) - geoM.x) <= 2 &&
    Math.abs((geoDom.y + geoDom.h / 2) - geoM.y) <= 2 &&
    geoDom.w === expectedHalf * 2 && geoDom.h === expectedHalf * 2,
  );
  inputChecks.push({ name: 'hitRectMatchesMarkerGeometry', pass: geoOk, detail: `dom(${geoDom ? `${Math.round(geoDom.x)},${Math.round(geoDom.y)},${Math.round(geoDom.w)}×${Math.round(geoDom.h)}` : 'none'}) marker(${geoM ? Math.round(geoM.x) : 'n/a'},${geoM ? Math.round(geoM.y) : 'n/a'}) expectedSize=${expectedHalf * 2}` });
  inputChecks.push({ name: 'screenVisibleOnlyRegistered', pass: Boolean(geoCounts?.publishedStats && geoCounts.publishedStats.ok && (geoCounts?.publishedStats.markerKeys ?? -1) <= (geoCounts?.markerCount ?? -2) && (geoCounts?.publishedStats.markerKeys ?? -1) > 0), detail: `등록 마커=${geoCounts?.publishedStats?.markerKeys} store=${geoCounts?.markerCount} 가림=${geoCounts?.publishedStats?.occludedMarkers} 화면밖=${geoCounts?.publishedStats?.offscreenMarkers} 스크롤절단=${geoCounts?.publishedStats?.scrollClippedTargets}(클리핑 통과분만 등록)` });

  const firstRect = inputTargets[0];
  // fake cursor를 첫 조작 target rect 중앙으로 두고 이후 updateInput의 수신 전환을 검증한다.
  fakeCursor = { x: Math.round(firstRect.x + firstRect.width / 2), y: Math.round(firstRect.y + firstRect.height / 2) };

  const expectCollected = async (expected: boolean | null, expectedFavorite: boolean | null, name: string): Promise<boolean> => {
    const p = await readProbe();
    // 조작 대상(화면내 첫 마커)의 정체로 상태를 읽는다 — store 첫 요소와 DOM 첫 요소가 다른 fixture를 다룬다
    const m = p?.markerAtFirstDom ?? null;
    const ok =
      (expected === null || Boolean(m && m.collected === expected)) &&
      (expectedFavorite === null || Boolean(m && m.favorite === expectedFavorite));
    inputChecks.push({ name, pass: ok, detail: `markerAtFirstDom(${m ? `${m.point_id}` : 'n/a'}) collected=${m?.collected} favorite=${m?.favorite} expected(c=${expected}, f=${expectedFavorite})` });
    return ok;
  };

  /** 실제 mutation(성공 claim) 카운터 — 거부 기록도 routeLog에 남으므로 ok 항목만 센다.
   *  post-capture 측정(delta 0 전용: 호출 시점 이후 증가만 검사 — 거부/무기록 모두 0이어야 통과).
   *  +N 검사는 발행 전 okCount() 스냅샷으로 별도 계산한다. */
  const okCount = (): number => inputRouteLog.filter((e) => e.ok).length;
  const expectOkDelta = (delta: number, name: string): Promise<boolean> => {
    const before = okCount();
    return new Promise((resolve) => {
      setTimeout(() => {
        const grew = okCount() - before;
        inputChecks.push({ name, pass: grew === delta, detail: `mutation +${grew} (기대 +${delta})` });
        resolve(grew === delta);
      }, 120);
    });
  };

  const snapReceiving = (note: string): void => {
    receivingTimeline.push({ at: Date.now(), note, receiving, armed: overlayVisible && Date.now() - lastModifierAt < 350 && matchesClickChord(modifierState, overlayChordMask) });
  };

  // 1) A: 일반 클릭(무 chord) → mutation 0(루트는 정상 도착해도 chord 아니움으로 거부 기록)
  await onNativeNative(0);
  await sleep(60);
  await pressClick('click', { ctrlKey: false, shiftKey: false, button: 0, buttons: 1 });
  await expectOkDelta(0, 'ordinaryClickNoMutation');
  await expectCollected(false, false, 'ordinaryClickNoMutation.store');

  // 2) B: Alt-only 클릭 → mutation 0 (게임 통과)
  await onNativeNative(4);
  await sleep(60);
  await pressClick('click', { ctrlKey: false, shiftKey: false, button: 0, buttons: 1 });
  await expectOkDelta(0, 'altClickNoMutation');

  // 3) C: Meta-only 클릭 → mutation 0
  await onNativeNative(8);
  await sleep(60);
  await pressClick('click', { ctrlKey: false, shiftKey: false, button: 0, buttons: 1 });
  await expectOkDelta(0, 'metaClickNoMutation');
  await onNativeNative(0); await sleep(60);

  // Alt+Shift passes through without claiming a marker.
  await onNativeNative(6);await sleep(60);
  await pressClick('click',{ctrlKey:false,shiftKey:true,altKey:true,button:0,buttons:1});
  await expectOkDelta(0,'altShiftNoMutation');
  await onNativeNative(0);await sleep(60);

  // 4) D: chord 수신 전환: fake cursor를 첫 hit rect로 두고 chord(Ctrl+Shift)만으로 수신 true
  await onNativeNative(3);
  await sleep(200);
  snapReceiving('chord on over target');
  const receivingStateAfterChord = receiving;
  inputChecks.push({ name: 'chordAcquiresReceiving', pass: receivingStateAfterChord === true, detail: `receiving=${receiving}` });

  // 5) E: Ctrl+Shift + 물리 좌클릭(DOM contextmenu fallback) → collected 토글 1회
  const okBeforeE = okCount();
  await onNativeNative(19); // chord + 좌 버튼 down (native sample 16|3=19)
  await sleep(30);
  await pressClick('contextmenu', { ctrlKey: true, shiftKey: true, altKey: false, button: 2, buttons: 1 });
  await sleep(150);
  await expectCollected(true, false, 'leftContextmenuFallbackContextmenu→collected(mutated=1)');
  inputChecks.push({ name: 'leftContextmenuFallbackContextmutteRoute', pass: okCount() - okBeforeE === 1, detail: `mutation +${okCount() - okBeforeE}(expected +1)` });
  // F: 우클릭(contextmenu) → favorite 토글 1회
  const okBeforeF = okCount();
  await onNativeNative(35); // chord(3) + 우 버튼(32) down
  await sleep(30);
  await pressClick('contextmenu', { ctrlKey: true, shiftKey: true, altKey: false, button: 2, buttons: 2 });
  await sleep(150);
  await expectCollected(true, true, 'rightClickFavorite(mutated=1)');
  inputChecks.push({ name: 'rightClickFavorite', pass: okCount() - okBeforeF === 1, detail: `mutation +${okCount() - okBeforeF}(expected +1)` });
  await onNativeNative(3);         // 우 버튼 release — chord가 유지되는 동안 수신 유지
  await sleep(120); snapReceiving('right released (chord armed)');
  inputChecks.push({ name: 'rightReleaseKeepsArmedChordReceiving', pass: receiving === true, detail: `receiving=${receiving}` });

  // G: 빠른 독립 좌클릭 2회 → 2 mutations(collected true→false)
  const okBeforeG = okCount();
  await onNativeNative(19); await sleep(20); await pressClick('click', { ctrlKey: true, shiftKey: true, altKey: false, button: 0, buttons: 1 });
  await onNativeNative(3); await sleep(20);
  await onNativeNative(19); await sleep(20); await pressClick('click', { ctrlKey: true, shiftKey: true, altKey: false, button: 0, buttons: 1 });
  await onNativeNative(3); await sleep(150);
  inputChecks.push({ name: 'quickIndependentTwoClicks', pass: okCount() - okBeforeG === 2, detail: `mutation +${okCount() - okBeforeG}(expected +2, 서로 다른 press 각 1)` });
  // G 이전 상태: E에서 collected=true, F에서 favorite=true → G 두 토글(collected→false→true) 결과 true
  await expectCollected(true, true, 'quickIndependentClicks.collectedTwoToggles');

  // H: chord 유지 상태에서 blank(마커가 아닌 영역) 클릭은 실제 DOM 루트(#root)에 dispatch —
  //    히트 타깃이 아니므로 핸들러 없음 → routeLog ·mutation 0
  await onNativeNative(19); // chord + 좌버튼
  await sleep(80);
  const dispatched = await pressClick('click', { ctrlKey: true, shiftKey: true, altKey: false, button: 0, buttons: 1 }, '#root');
  await sleep(150);
  await expectOkDelta(0, 'blankRootClickNoRoute');
  inputChecks.push({ name: 'blankRootDispatched', pass: Boolean(dispatched), detail: `dispatched=${dispatched}(#root에 핸들러 없음)` });
  await onNativeNative(0);
  await sleep(80);

  // I: 게임/앱 제스처 보호: 수신이 성립된 상태에서 우버튼 down → chord가 끊겨도 수신 유지, release 시 해제(짝 맞게)
  await onNativeNative(3);  // chord armed, 커서는 target 위 → 수신 true
  await sleep(120); snapReceiving('armed before press');
  const armedBefore = receiving;
  await onNativeNative(35); await sleep(60); snapReceiving('right down/app gesture');
  const midReceiving = receiving;
  await onNativeNative(36); // chord 해제+우버튼 눌린 상태(앱 시작 press는 release까지 수신 유지)
  await sleep(60); snapReceiving('chord broken mid-drag');
  inputChecks.push({ name: 'appGestureKeepsReceivingWithBtn', pass: armedBefore === true && midReceiving === true && receiving === true, detail: `before=${armedBefore} mid=${midReceiving} after-chord-break=${receiving}` });
  await onNativeNative(0); // release
  await sleep(120); snapReceiving('release');
  inputChecks.push({ name: 'releasePairsReceivingOff', pass: receiving === false, detail: `receiving=${receiving}` });

  // ==================== STEP02A 검토 보완 시나리오 ====================

  // K: 일반(게임) 클릭으로 시작한 press에 중간 chord 추가 → 앱 조작으로 재사용 불가(review 1).
  //    상태 16(무 chord 좌 down) → mousedown → 19(chord 추가, 버튼 유지) → click(claim 시점 chord 존재).
  //    시작 시점 수신 소유권이 없으므로 거부되어야 하고, 게임 drag 동안 수신도 채택되지 않는다.
  await onNativeNative(0); await sleep(60);           // 수신 해제
  await onNativeNative(16);                           // 게임 좌 down
  await sleep(30);
  const dragReceiving = receiving;
  const pressK = await pressStart();                  // press 기록(DOM down)
  await onNativeNative(19);                           // press 중간에 chord 추가
  await sleep(60); snapReceiving('game drag with mid chord');
  const midChordReceiving = receiving;
  await pressEnd('click', { ctrlKey: true, shiftKey: true, altKey: false, button: 0, buttons: 1 });
  await sleep(150);
  const kReason = lastRouteReason();
  inputChecks.push({ name: 'plainDownMidChordNotClaimable', pass: Boolean(pressK) && inputRouteLog.length > 0 && !lastRouteOk() && (kReason?.includes('시작하지 않음') ?? false), detail: `press=${pressK} route=${lastRouteOk()} reason=${kReason}` });
  inputChecks.push({ name: 'gameDragDoesNotAdoptReceiving', pass: dragReceiving === false && midChordReceiving === false, detail: `drag 시작 수신=${dragReceiving} chord 추가 후 수신=${midChordReceiving}(게임 drag는 수신 채택 아님)` });
  await onNativeNative(0); await sleep(80);           // release

  // L: 마지막 gesture 중복 이벤트가 더 오래된 미청구 gesture를 소비하지 않는다(review 3).
  //    1) 무 chord press P1 → 클릭(chord 없음) 거부  2) chord를 먼저 arm한 뒤 press P2 → collected 1회
  //    3) P2의 중복 click(새 mousedown 없이) → '같은 press' 거부, mutation 증가 없음.
  await onNativeNative(16); await sleep(30);
  await pressStart();                                 // P1 (무 chord)
  await onNativeNative(0); await sleep(30);
  await pressEnd('click', { ctrlKey: false, shiftKey: false, button: 0, buttons: 1 }); // chord 없어 거부
  await sleep(120);
  const afterP1 = { count: inputRouteLog.length, ok: !lastRouteOk(), reason: lastRouteReason() };
  await onNativeNative(3); await sleep(100);          // chord arm(수신 성립) — L의 P2도 정상 앱 제스처
  const okBeforeP2 = okCount();
  const collectedBeforeP2 = (await readProbe())?.markerAtFirstDom?.collected;
  await onNativeNative(19); await sleep(30);
  await pressClick('click', { ctrlKey: true, shiftKey: true, altKey: false, button: 0, buttons: 1 }); // P2 → 정상 claim(토글)
  await sleep(150);
  const collectedAfterP2 = (await readProbe())?.markerAtFirstDom?.collected;
  const okP2 = inputRouteLog.length === afterP1.count + 1 && Boolean(lastRouteOk()) && collectedAfterP2 !== collectedBeforeP2 && collectedAfterP2 === false && okCount() - okBeforeP2 === 1;
  const dupClick = await pressEnd('click', { ctrlKey: true, shiftKey: true, altKey: false, button: 0, buttons: 1 }); // P2 중복(새 mousedown 없음)
  await sleep(150);
  const lOk =
    afterP1.ok && okP2 && Boolean(dupClick) &&
    !lastRouteOk() && (lastRouteReason()?.includes('같은 press') ?? false) &&
    inputRouteLog.length === afterP1.count + 2 && okCount() - okBeforeP2 === 1;
  inputChecks.push({ name: 'duplicateEventDoesNotConsumeOlderGesture', pass: lOk, detail: `P1거부(${afterP1.reason}) P2정상=${okP2} 중복거부=${lastRouteReason()} mutation=${okCount() - okBeforeP2}(기대 +1)` });
  await onNativeNative(0); await sleep(80);

  // M: helper stale while down(review 2): press 중 심박 공백이 생기면 route가 거부하고,
  //    이후 새 press는 정상 claim된다(무효화 후 회복).
  await onNativeNative(3); await sleep(120);          // arm(receiving on)
  await onNativeNative(19); await sleep(30);
  const pressM = await pressStart();                  // owned press 시작
  await sleep(430);                                    // 심박 공백(>350ms) — updateInput 무효화
  await pressEnd('click', { ctrlKey: true, shiftKey: true, altKey: false, button: 0, buttons: 1 });
  await sleep(150);
  const staleRejected = !lastRouteOk() && (lastRouteReason()?.includes('helper 만료') ?? false);
  inputChecks.push({ name: 'helperStaleWhileDownRejectsRoute', pass: Boolean(pressM) && staleRejected, detail: `press=${pressM} reason=${lastRouteReason()}` });
  await onNativeNative(3); await sleep(120);          // release + 심박 회복
  await onNativeNative(19); await sleep(30);
  await pressClick('click', { ctrlKey: true, shiftKey: true, altKey: false, button: 0, buttons: 1 }); // 새 press → 정상
  await sleep(150);
  const recovered = Boolean(lastRouteOk());
  inputChecks.push({ name: 'recoversAfterHelperStaleWithFreshPress', pass: recovered, detail: `route=${lastRouteOk()} reason=${lastRouteReason()}(새 press는 무효화 이전 제스처와 무관)` });
  await onNativeNative(0); await sleep(80);

  // ==================== 순서 역전(pending correlation) 시나리오: 실제 renderer IPC + fake native 스케줄 ====================
  // 실제 helper는 polling+pipe라 DOM mousedown/contextmenu IPC가 물리 down sample보다 먼저 도착할 수 있다.
  // 임의 sleep으로 DOM을 항상 native 뒤에 두면 이 경로를 검증할 수 없으므로, 여기서는 의도적으로
  // DOM press를 먼저 보내고 물리 sample을 뒤늦게(또는 안 보내고) 공급한다.

  // S1: DOM-first → pending 접수 → 물리 down sample 도착 시 해석 1 mutation.
  const okBeforeS1 = okCount();
  const collectedBeforeS1 = (await readProbe())?.markerAtFirstDom?.collected;
  await onNativeNative(3); await sleep(100);          // arm(수신 성립)
  const pressS1 = await pressStart();                 // DOM mousedown 먼저(물리 down sample 없음)
  await sleep(20);
  await pressEnd('click', { ctrlKey: true, shiftKey: true, altKey: false, button: 0, buttons: 1 }); // claim 접수 → pending
  await sleep(60);
  const pendingRegistered = gestureTracker.pendingCount > 0;
  await onNativeNative(19); await sleep(220);          // 물리 down sample이 뒤늦게 도착 → pending 해석
  const collectedAfterS1 = (await readProbe())?.markerAtFirstDom?.collected;
  const s1Ok = okCount() - okBeforeS1 === 1 && pressS1 !== null && pendingRegistered && collectedAfterS1 !== collectedBeforeS1;
  inputChecks.push({ name: 'domFirstPendingResolvesOnNativeEdge', pass: s1Ok, detail: `press=${pressS1} pending접수=${pendingRegistered} mutation=${okCount() - okBeforeS1}(기대+1) collected ${collectedBeforeS1}→${collectedAfterS1}` });
  await onNativeNative(3); await sleep(40);            // release

  // S2: 기한 만료 폐기: 물리 sample 없는 pending은 상한(150ms) 안에서 폐기되고,
  //     뒤늦은 sample(다른 물리 press)이 그 버튼을 살리지 못한다.
  await onNativeNative(3); await sleep(90);
  const okBeforeS2 = okCount();
  const collectedBeforeS2 = (await readProbe())?.markerAtFirstDom?.collected;
  const pressS2 = await pressStart();
  await sleep(20);
  await pressEnd('click', { ctrlKey: true, shiftKey: true, altKey: false, button: 0, buttons: 1 }); // pending 접수
  await sleep(430);                                    // 기한 경과 — updateInput sweep 폐기
  await onNativeNative(19); await sleep(90);           // 늦게 도착한 무관 sample(폐기된 press 재살리기 없음)
  const d2 = pressS2 === null ? null : gestureTracker.decisionFor(pressS2);
  const s2Ok = okCount() - okBeforeS2 === 0 && (d2?.reason?.includes('press 폐기') ?? false) && collectedBeforeS2 === (await readProbe())?.markerAtFirstDom?.collected;
  inputChecks.push({ name: 'domFirstPendingExpiresWithoutEdge', pass: s2Ok, detail: `press=${pressS2} mutation=${okCount() - okBeforeS2}(기대0) reason=${d2?.reason}` });
  await onNativeNative(0); await sleep(80);

  // S3: DOM-first 빠른 독립 2클릭 — 각 press가 개별 pending으로 접수되고 각자 물리 sample로 해석되어 2 mutation.
  const okBeforeS3 = okCount();
  await onNativeNative(3); await sleep(90);            // arm
  const pressA = await pressStart();                   // press1 DOM-first
  await sleep(20);
  await pressEnd('click', { ctrlKey: true, shiftKey: true, altKey: false, button: 0, buttons: 1 }); // pending1
  await onNativeNative(19); await sleep(70);            // 물리 down → 해석1
  await onNativeNative(3); await sleep(30);            // release
  const pressB = await pressStart();                   // press2 DOM-first
  await sleep(20);
  await pressEnd('click', { ctrlKey: true, shiftKey: true, altKey: false, button: 0, buttons: 1 }); // pending2
  await onNativeNative(19); await sleep(200);           // 물리 down → 해석2
  const s3Ok = okCount() - okBeforeS3 === 2 && pressA !== null && pressB !== null && (gestureTracker.decisionFor(pressB)?.ok ?? false);
  inputChecks.push({ name: 'domFirstQuickTwoIndependentPresses', pass: s3Ok, detail: `presses=${pressA},${pressB} mutation=${okCount() - okBeforeS3}(기대+2, 별도 press 각 1 해석)` });
  await onNativeNative(0); await sleep(80);

  // S4: DOM-first 중복 이벤트 — 이미 해석된 press의 재도착 click은 '같은 press 중복' 거부, mutation 없음.
  const okBeforeS4 = okCount();
  await onNativeNative(3); await sleep(90);            // chord arm(원래 press와 동일 조건 유지)
  const dupB = await pressEnd('click', { ctrlKey: true, shiftKey: true, altKey: false, button: 0, buttons: 1 });
  await sleep(120);
  await onNativeNative(0); await sleep(40);
  const s4Ok = Boolean(dupB) && !lastRouteOk() && (lastRouteReason()?.includes('같은 press 중복') ?? false) && okCount() - okBeforeS4 === 0;
  inputChecks.push({ name: 'domFirstDuplicatePressRejected', pass: s4Ok, detail: `dup=${dupB} reason=${lastRouteReason()} mutation=${okCount() - okBeforeS4}(기대0)` });
  await onNativeNative(0); await sleep(60);

  // S5: 양버튼 혼합(동시) — 하나의 물리 sample에 좌+우 edge가 같이 시작하면 coupling 애매 → fail closed
  //     (right를 left로 바꿔 절대 처리하지 않는다). 순차 다중버튼의 유일 결합은 단위 테스트에서 검증.
  const okBeforeS5 = okCount();
  const favBeforeS5 = (await readProbe())?.markerAtFirstDom?.favorite;
  await onNativeNative(3); await sleep(90);
  const pressS5 = await pressStart();                  // DOM mousedown(좌/우 식별은 물리 sample 담당)
  await sleep(20);
  await pressEnd('contextmenu', { ctrlKey: true, shiftKey: true, altKey: false, button: 2, buttons: 3 });
  await sleep(40);
  await onNativeNative(51); await sleep(200);          // chord+좌+우 동시 down(단일 sample, edge 2개)
  const favAfterS5 = (await readProbe())?.markerAtFirstDom?.favorite;
  const s5Ok = okCount() - okBeforeS5 === 0 && favAfterS5 === favBeforeS5;
  inputChecks.push({ name: 'simultaneousEdgesFailClosed', pass: s5Ok, detail: `press=${pressS5} mutation=${okCount() - okBeforeS5}(기대0, coupling 애매 fail closed) favorite ${favBeforeS5}→${favAfterS5}` });
  await onNativeNative(0); await sleep(80);


  // N: 오버레이 숨김 후 지연 이벤트 거부 + 다시 표시 후 회복(review 2).
  hideOverlay();
  await sleep(120);
  await onNativeNative(3); await sleep(60);           // chord arm 시도(비표시 — 실제 수신은 false)
  await pressClick('contextmenu', { ctrlKey: true, shiftKey: true, altKey: false, button: 2, buttons: 1 });
  await sleep(150);
  const hiddenRejected = !lastRouteOk() && (lastRouteReason()?.includes('오버레이 비표시') ?? false);
  showOverlay();
  await sleep(200);
  await onNativeNative(3); await sleep(80);           // 다시 표시: chord만으로 수신 재성립
  await onNativeNative(19); await sleep(30);          // 새 물리 press → 정상 claim
  await pressClick('contextmenu', { ctrlKey: true, shiftKey: true, altKey: false, button: 2, buttons: 1 });
  await sleep(150);
  const recoveredFavorite = (await readProbe())?.markerAtFirstDom?.favorite === true;
  const nOk = hiddenRejected && Boolean(lastRouteOk()) && recoveredFavorite;
  inputChecks.push({ name: 'overlayHiddenDelayEventRejected', pass: nOk, detail: `숨김 중 거부=${hiddenRejected} 재표시 후 정상=${Boolean(lastRouteOk())} favorite=${recoveredFavorite}` });
  await onNativeNative(0); await sleep(80);

  // O/P: 현재 히트타깃 등록 검증(review 2·4): (O) 등록되지 않은 마커(패널 가림/절단) 또는
  //      현재 표시 외 지도 정체의 직접 IPC → 진짜 경로가 아니므로 거부,
  //      (P) 등록된 마커라도 DOM press 없는 직접 IPC → press 상관 불가 거부.
  const unregistered = currentMarkers.find((m) => !registeredMarkerKeys.has(`${m.map_id}:${m.point_id}`));
  let oRejected = false, oDetail = '';
  if (unregistered) {
    const r = await invokeMarkersIpc({ kind: 'click', map_id: unregistered.map_id, point_id: unregistered.point_id });
    oRejected = r?.ok === false && (r?.reason?.includes('히트타깃 등록 없음') ?? false);
    oDetail = `대상=${unregistered.map_id}:${unregistered.point_id}(store에 있으나 publish 미등록) → ${r?.reason}`;
  } else {
    // fixture bbox에는 화면밖/가림 마커가 없는 순간일 수 있으므로, 현재 표시에 없는 지도 정체로 검증한다.
    const r = await invokeMarkersIpc({ kind: 'click', map_id: 999, point_id: 0 });
    oRejected = r?.ok === false && (r?.reason?.includes('표시 중 마커 없음') ?? false);
    oDetail = `대상=999:0(현재 표시 외 정체) → ${r?.reason}`;
  }
  inputChecks.push({ name: 'unregisteredMarkerRouteRejected', pass: oRejected, detail: oDetail });
  const regKey = [...registeredMarkerKeys][0];
  const pRejected = regKey ? !(await invokeMarkersIpc({ kind: 'click', map_id: Number(regKey.split(':')[0]), point_id: Number(regKey.split(':')[1]) }))?.ok : false;
  inputChecks.push({ name: 'directIpcWithoutPressRejected', pass: pRejected, detail: regKey ? `대상=${regKey}(등록됨) — press 없는 직접 IPC → 진짜 DOM 경로 아님 거부` : '등록 target 없음 — 건너뜀' });

  // Q: publish 클리핑 불변식 + renderer↔main 등록 일치(review 4).
  let qOk = false, qDetail = '';
  for (let i = 0; i < 30; i++) {
    const p = await readProbe();
    const st = p?.publishedStats ?? null;
    const agree = st !== null && st.markerKeys === registeredMarkerKeys.size && st.ok === true;
    const subset = [...registeredMarkerKeys].every((k) => currentMarkers.some((m) => `${m.map_id}:${m.point_id}` === k));
    if (agree && subset && registeredMarkerKeys.size > 0) { qOk = true; qDetail = `publish rect=${st?.rects} markerKeys=${st?.markerKeys} occluded=${st?.occludedMarkers} offscreen=${st?.offscreenMarkers} scrollClipped=${st?.scrollClippedTargets} main등록=${registeredMarkerKeys.size} invariants=${st?.ok}`; break; }
    await sleep(250);
  }
  inputChecks.push({ name: 'publishClipInvariantsAndAgreement', pass: qOk, detail: qDetail || '협상 실패(renderer publish ↔ main 등록 집합 불일치)' });

  // R: IPC sender 검증(review 2): control 창(같은 preload)에서 같은 채널 호출 → overlay 외 sender 거부.
  const controlRejected = (await invokeMarkersIpcFromControl({ kind: 'click', map_id: 2, point_id: 0 }))?.ok === false;
  const hasControl = Boolean(mainWin && !mainWin.isDestroyed());
  inputChecks.push({ name: 'ipcSenderMustBeOverlay', pass: !hasControl || controlRejected, detail: hasControl ? `control 창 sender 거부=${controlRejected}` : 'control 창 미생성 — 스킵' });

  // ==================== STEP02B 패널 press 경로 시나리오 ====================
  // panel:input은 마커 입력과 동등한 press 상관/chord 검증을 요구한다(fake native 스케줄로
  // 물리 down sample을 누른 뒤 dispatch, 후에 release — 실제 클릭 순서와 동일).
  // 필터는 화면 표시 필터일 뿐 collected/favorite 카운트를 바꾸지 않는다.
  const countsBefore = ((await overlay?.webContents.executeJavaScript(`window.genshinOverlay.invoke('state:get')`, true)) as { counts?: { total: number; collected: number } | null } | null)?.counts ?? null;

  // P0: 접힌 탭을 press route로 펼친다(코드 arm → 커서 정조준 → 좌 down → click → release).
  await onNativeNative(3); await sleep(90);
  const panelExpanded = await panelPress('click', '[data-panel-root="1"]');
  await sleep(350);
  const probeP0 = await readProbe();
  inputChecks.push({ name: 'panelExpandByPressRoute', pass: Boolean(panelExpanded) && probeP0?.collapsed === false, detail: `tabClick=${panelExpanded} storeCollapsed=${probeP0?.collapsed}` });

  // P1: 전체 끄기(press route) → 화면 마커 0, 카운트 불변(collected/favorite 기록 무변경).
  const okP1 = await panelPress('click', '[data-press-action="filters:set_all_off"]');
  await sleep(500);
  const probeP1 = await readProbe();
  const stP1 = (await overlay?.webContents.executeJavaScript(`window.genshinOverlay.invoke('state:get')`, true)) as { filters?: Record<string, boolean>; counts?: { total: number; collected: number } | null } | null;
  const allOff = Boolean(stP1?.filters && Object.keys(stP1.filters).length > 0 && Object.values(stP1.filters).every((v) => v === false));
  const countsUnchanged = JSON.stringify(countsBefore) === JSON.stringify(stP1?.counts ?? null);
  inputChecks.push({ name: 'panelFilterAllOffByPressRoute', pass: Boolean(okP1) && allOff && (probeP1?.screenMarkerCount === 0) && countsUnchanged, detail: `clicked=${okP1} filtersAllOff=${allOff} screenMarkers=${probeP1?.screenMarkerCount} counts불변=${countsUnchanged}(${JSON.stringify(countsBefore)}→${JSON.stringify(stP1?.counts)})` });

  // P2: 지역 체크·접기/펼치기를 실제 DOM press route로 검사한다.
  await panelPress('click','[data-press-action="filters:set_all_on"]');await sleep(250);
  const regionSelector='[data-press-action="filters:region"][data-role="region"]';
  const regionKey=await overlay?.webContents.executeJavaScript(`document.querySelector('${regionSelector}')?.dataset.region`,true) as string;
  const regionalState=()=>persist.getSetting<{regionFilters?:Record<string,boolean>}>('panel',{}).regionFilters??{};
  const ctxOff=await panelPress('contextmenu',regionSelector);await sleep(250);
  const offEntries=Object.entries(regionalState());
  const offOk=offEntries.length>0&&offEntries.every(([k,v])=>k.startsWith(regionKey+':')&&!v);
  const rightDispatch=await panelPress('contextmenu',regionSelector,35);await sleep(150);
  const rightIgnored=JSON.stringify(Object.entries(regionalState()))===JSON.stringify(offEntries);
  const clickOn=await panelPress('click',regionSelector);await sleep(250);
  const onOk=Object.values(regionalState()).length>0&&Object.values(regionalState()).every(Boolean);
  inputChecks.push({name:'panelRegionFilterByPressRoute',pass:Boolean(ctxOff&&rightDispatch&&clickOn)&&offOk&&rightIgnored&&onOk,detail:`region=${regionKey} off=${offOk} rightIgnored=${rightIgnored} on=${onOk}`});
  const treeSelector=`[data-tree-key="${regionKey}"]`;
  const folded=await panelPress('click',treeSelector);await sleep(150);
  const foldedOk=await overlay?.webContents.executeJavaScript(`document.querySelector('${treeSelector}')?.getAttribute('aria-expanded')==='false'`,true);
  const unfolded=await panelPress('click',treeSelector);await sleep(150);
  const unfoldedOk=await overlay?.webContents.executeJavaScript(`document.querySelector('${treeSelector}')?.getAttribute('aria-expanded')==='true'`,true);
  const categoryKey=await overlay?.webContents.executeJavaScript(`document.querySelector('[data-region-group="${regionKey}"] [data-tree-key]:not([data-tree-key="${regionKey}"])')?.dataset.treeKey`,true) as string;
  await overlay?.webContents.executeJavaScript(`document.querySelector('[data-tree-key="${categoryKey}"]')?.scrollIntoView({block:'nearest'})`,true);await sleep(150);
  const categoryClick=await panelPress('click',`[data-tree-key="${categoryKey}"]`);await sleep(150);
  const childShown=await overlay?.webContents.executeJavaScript(`!!document.querySelector('[data-region-group="${regionKey}"] [data-role="child"]')`,true);
  inputChecks.push({name:'panelRegionCategoryCollapseByPressRoute',pass:Boolean(folded&&foldedOk&&unfolded&&unfoldedOk&&categoryClick&&childShown),detail:`fold=${foldedOk} unfold=${unfoldedOk} category=${categoryKey} clicked=${categoryClick} categoryChildren=${childShown}`});

  // wheel 자체도 현재 조합키와 native armed를 재검사한다(관성/지연 도착 포함).
  await aimCursorAt('[data-panel-scroll="1"]');
  const wheelSample=async(state:number,mods:{ctrlKey:boolean;shiftKey:boolean;altKey:boolean;metaKey:boolean},horizontal=false)=>{
    await onNativeNative(state);await sleep(80);
    return overlay?.webContents.executeJavaScript(`(()=>{const el=document.querySelector('[data-panel-scroll="1"]');el.scrollTop=0;const event=new WheelEvent('wheel',{bubbles:true,cancelable:true,deltaY:${horizontal?0:80},deltaX:${horizontal?80:0},...${JSON.stringify(mods)}});el.dispatchEvent(event);return {top:el.scrollTop,prevented:event.defaultPrevented};})()`,true) as Promise<{top:number;prevented:boolean}>;
  };
  const noWheel=await wheelSample(0,{ctrlKey:false,shiftKey:false,altKey:false,metaKey:false});
  const altWheel=await wheelSample(4,{ctrlKey:false,shiftKey:false,altKey:true,metaKey:false});
  const chordWheel=await wheelSample(3,{ctrlKey:true,shiftKey:true,altKey:false,metaKey:false});
  const horizontalWheel=await wheelSample(3,{ctrlKey:true,shiftKey:true,altKey:false,metaKey:false},true);
  const releasedWheel=await wheelSample(0,{ctrlKey:true,shiftKey:true,altKey:false,metaKey:false});
  const staleWheel=await wheelSample(3,{ctrlKey:false,shiftKey:false,altKey:false,metaKey:false});
  inputChecks.push({name:'panelWheelRequiresCurrentChord',pass:noWheel.top===0&&altWheel.top===0&&chordWheel.top>0&&horizontalWheel.top===chordWheel.top&&releasedWheel.top===0&&staleWheel.top===0&&chordWheel.prevented,detail:JSON.stringify({noWheel,altWheel,chordWheel,horizontalWheel,releasedWheel,staleWheel})});
  await overlay?.webContents.executeJavaScript(`document.querySelector('[data-panel-scroll="1"]').scrollTop=0`,true);

  // P3: 수집 완료 숨기기 — 카운트(collected) 불변, 화면에서 수집 마커만 사라졌다 돌아온다.
  // (P1이 전체 끄기를 남겼을 수 있으므로 먼저 전체 켜기로 화면 마커를 살린다)
  const allOnPreP3 = await panelPress('click', '[data-press-action="filters:set_all_on"]');
  await sleep(400);
  const probeP3pre = await readProbe();
  const domM = probeP3pre?.markerAtFirstDom ?? null;
  const markCollected = domM ? Boolean(await overlay?.webContents.executeJavaScript(`window.genshinOverlay.invoke('collected:set', { map_id: ${domM.map_id}, point_id: ${domM.point_id}, collected: true })`, true)) : false;
  await sleep(400);
  const probeHide = await readProbe();
  const okHide = await panelPress('click', '[data-press-action="panel:hide_collected"]');
  await sleep(500);
  const probeHidden = await readProbe();
  const stHidden = (await overlay?.webContents.executeJavaScript(`window.genshinOverlay.invoke('state:get')`, true)) as { panel?: { hideCollected?: boolean }; counts?: { collected: number } | null } | null;
  const hiddenFewer = (probeHidden?.screenMarkerCount ?? 0) < (probeHide?.screenMarkerCount ?? 0);
  const countsStill = countsBefore ? (stHidden?.counts?.collected === countsBefore.collected) : true;
  const okShow = await panelPress('click', '[data-press-action="panel:hide_collected"]');
  await sleep(500);
  const probeShown = await readProbe();
  const restored = (probeShown?.screenMarkerCount ?? 0) === (probeHide?.screenMarkerCount ?? 0);
  inputChecks.push({ name: 'panelHideCollectedByPressRoute', pass: markCollected && Boolean(allOnPreP3) && Boolean(okHide) && hiddenFewer && countsStill && Boolean(okShow) && restored, detail: `collect(${markCollected}) visible ${probeP3pre?.screenMarkerCount}→(${probeHide?.screenMarkerCount})→숨김(${probeHidden?.screenMarkerCount})→해제(${probeShown?.screenMarkerCount}) hideCollected저장=${stHidden?.panel?.hideCollected} collectedCount불변=${countsStill}` });

  // P4: 접기/펼치기도 press route — 저장값 panel.collapsed가 스토어와 즉시 일치.
  const okFold = await panelPress('click', '[data-press-action="panel:collapse"]');
  await sleep(300);
  const probeFolded = await readProbe();
  const stFold = (await overlay?.webContents.executeJavaScript(`window.genshinOverlay.invoke('state:get')`, true)) as { collapsed?: boolean } | null;
  const okUnfold = await panelPress('click', '[data-panel-root="1"]');
  await sleep(350);
  const probeUnfolded = await readProbe();
  const stUnfold = (await overlay?.webContents.executeJavaScript(`window.genshinOverlay.invoke('state:get')`, true)) as { collapsed?: boolean } | null;
  inputChecks.push({ name: 'panelCollapseByPressRoute', pass: Boolean(okFold) && probeFolded?.collapsed === true && stFold?.collapsed === true && Boolean(okUnfold) && probeUnfolded?.collapsed === false && stUnfold?.collapsed === false, detail: `fold=${okFold}(store=${probeFolded?.collapsed}/persist=${stFold?.collapsed}) unfold=${okUnfold}(store=${probeUnfolded?.collapsed}/persist=${stUnfold?.collapsed})` });

  // P5: 설정 창 열기(press route) — 먼저 설정 탭(panel:tab 액션)으로 전환한 뒤, control 창을 숨기고 열어 표시를 확인한다.
  //     long gap(이전 native sample >350ms) 직후의 첫 sample은 무소유로 시작하므로 panelPress의 chord 워밍업(3→19)을 쓴다.
  const tabSelSettings = '[data-press-action="panel:tab"][data-tab="settings"]';
  const tabSelMarkers = '[data-press-action="panel:tab"][data-tab="markers"]';
  const tabOpen = await panelPress('click', tabSelSettings);
  await sleep(350);
  const probeTab = await readProbe();
  mainWin?.hide();
  await sleep(150);
  const okOpen = await panelPress('click', '[data-press-action="app:open_settings"]');
  await sleep(300);
  const shown = Boolean(mainWin && !mainWin.isDestroyed() && mainWin.isVisible());
  inputChecks.push({ name: 'panelOpenSettingsByPressRoute', pass: Boolean(tabOpen) && probeTab?.panelTab === 'settings' && Boolean(okOpen) && shown, detail: `tabClick=${tabOpen} storeTab=${probeTab?.panelTab} click=${okOpen} mainWinVisible=${shown}` });

  // P5b: 무 chord ordinary 클릭은 탭을 바꾸지 않는다(눌러도 chord 거부 — press route 정책).
  //      native 스트림 ground truth가 state=0이므로 route는 즉시 기록하고 ok mutation은 없어야 한다.
  const routeOkBefore = inputRouteLog.filter((e) => e.ok).length;
  const bareTabClick = await panelPress('click', tabSelMarkers, 0);
  await sleep(400);
  const routeOkAfter = inputRouteLog.filter((e) => e.ok).length;
  const bareTabAfter = (await readProbe())?.panelTab;
  const bareRouteNotOk = (inputRouteLog[inputRouteLog.length - 1]?.ok ?? true) === false;
  inputChecks.push({ name: 'panelTabOrdinaryClickRejected', pass: (routeOkAfter - routeOkBefore === 0) && bareTabAfter === 'settings' && bareRouteNotOk, detail: `bareClick=${bareTabClick} okDelta=${routeOkAfter - routeOkBefore} storeTab=${bareTabAfter}(settings 유지) routeOk=${lastRouteOk()} routeReason=${lastRouteReason()}` });

  // P5c: Alt-only 클릭(state=4)과 물리 우 press(state=35=chord+우버튼)도 탭을 바꾸지 않는다.
  //      물리 우 press는 resolver에서 차단되므로 ok mutation +0이고 storeTab은 settings에 유지된다.
  const altTabPress = await panelPress('contextmenu', tabSelMarkers, 4);
  const rightTabPress = await panelPress('contextmenu', tabSelMarkers, 35);
  await sleep(400);
  const altRightOkDelta = inputRouteLog.filter((e) => e.ok).length - routeOkBefore;
  const altRightTabAfter = (await readProbe())?.panelTab;
  inputChecks.push({ name: 'panelTabAltAndRightPressNoAction', pass: Boolean(altTabPress) && Boolean(rightTabPress) && altRightOkDelta === 0 && altRightTabAfter === 'settings', detail: `altClick=${altTabPress} rightClick=${rightTabPress} okDelta=${altRightOkDelta} storeTab=${altRightTabAfter}(settings 유지) routeReason=${lastRouteReason()}` });

  // P6: 슬라이더 실제 조작 경로(renderer [data-panel-slider] input 이벤트 → store → panel:settings 저장)로
  //     검증하고, 이어서 직접 채널 payload 가드(NaN/형식/범위 위반 → 전체 거부, 저장 무변경)를 확인한다.
  //     설정 탭이 열려 있어야 슬라이더가 마운트된다(P5에서 전환됨 — P5b ordinary 클릭은 탭을 바꾸지 않는다).
  const sliderSet = async (attr: string, value: string): Promise<string | null> => {
    const r = await overlay?.webContents.executeJavaScript(`(() => {
      const el = document.querySelector('[data-panel-slider="${attr}"]');
      if (!el || !(el instanceof HTMLInputElement)) return null;
      // React 제어 인풋: 네이티브 value 세터로 실제 조작한 뒤 input 이벤트(체인지 아님)로 전달해야 onChange가 발화한다.
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return el.value;
    })()`, true) as string | null;
    return typeof r === 'string' ? r : null;
  };
  const sizeSet = await sliderSet('markerSize', '1.4');
  await sleep(250);
  const opSet = await sliderSet('opacity', '0.7');
  await sleep(400);
  const probeP6 = await readProbe();
  const stP6 = (await overlay?.webContents.executeJavaScript(`window.genshinOverlay.invoke('state:get')`, true)) as { panel?: { opacity: number; markerSize: number; hideCollected: boolean } } | null;
  const guardNan = (await overlay?.webContents.executeJavaScript(`window.genshinOverlay.invoke('panel:settings', { opacity: NaN })`, true)) as { error?: string } | null;
  const guardType = (await overlay?.webContents.executeJavaScript(`window.genshinOverlay.invoke('panel:settings', { opacity: '0.9', markerSize: 1.4 })`, true)) as { error?: string } | null;
  const guardRange = (await overlay?.webContents.executeJavaScript(`window.genshinOverlay.invoke('panel:settings', { opacity: 1.2, markerSize: 3 })`, true)) as { error?: string } | null;
  const stP6guard = (await overlay?.webContents.executeJavaScript(`window.genshinOverlay.invoke('state:get')`, true)) as { panel?: { opacity: number; markerSize: number; hideCollected: boolean } } | null;
  const sliderOk = sizeSet === '1.4' && opSet === '0.7';
  const savedOk = stP6?.panel?.markerSize === 1.4 && stP6?.panel?.opacity === 0.7 && stP6?.panel?.hideCollected === false;
  const guardsReject = Boolean(guardNan?.error) && Boolean(guardType?.error) && Boolean(guardRange?.error);
  const guardUnchanged = stP6guard?.panel?.markerSize === 1.4 && stP6guard?.panel?.opacity === 0.7 && stP6guard?.panel?.hideCollected === false;
  inputChecks.push({
    name: 'panelSliderRealPathAndPayloadGuard',
    pass: sliderOk && probeP6?.markerSize === 1.4 && probeP6?.panelOpacity === 0.7 && savedOk && guardsReject && guardUnchanged,
    detail: `slider(${sizeSet}/${opSet}→이벤트) store=${probeP6?.markerSize}/${probeP6?.panelOpacity} saved=${JSON.stringify(stP6?.panel)} guard rejects(nan=${JSON.stringify(guardNan)}, type=${JSON.stringify(guardType)}, range=${JSON.stringify(guardRange)}) 저장 무변경=${guardUnchanged}`,
  });

  // 최종: 전체 켜기(press route) + 복구 기대값 기록(재실행 복구 검증이 같은 userData로 판독).
  // P5에서 설정 탭이 열려 있으므로 먼저 마커 탭으로 돌아간다(P5b 무 chord 클릭은 바꾸지 않았다).
  const tabBack = await panelPress('click', tabSelMarkers);
  await sleep(350);
  const probeTabBack = await readProbe();
  const okAllOn = await panelPress('click', '[data-press-action="filters:set_all_on"]');
  await sleep(500);
  const finalProbe = await readProbe();
  inputChecks.push({ name: 'panelFilterAllOnRestored', pass: Boolean(tabBack) && probeTabBack?.panelTab === 'markers' && Boolean(okAllOn) && (finalProbe?.screenMarkerCount ?? 0) > 0, detail: `tabBack=${tabBack} storeTab=${probeTabBack?.panelTab} clicked=${okAllOn} screenMarkers=${finalProbe?.screenMarkerCount}` });
  try {
    const stFinal = (await overlay?.webContents.executeJavaScript(`window.genshinOverlay.invoke('state:get')`, true)) as { counts?: { total: number; collected: number } | null } | null;
    const expected = {
      panel: persist.getSetting('panel', { opacity: 0.7, markerSize: 1.4, hideCollected: false }),
      collapsed: persist.getSetting('panel.collapsed', false),
      filters: Object.fromEntries(persist.getLabelFilters()),
      counts: stFinal?.counts ?? { total: 0, collected: 0 },
    };
    fs.writeFileSync(path.join(userDataDir, 'restore-expected.json'), JSON.stringify(expected, null, 2), { mode: 0o600 });
  } catch (e) {
    console.error('restore-expected 기록 실패', e);
  }
  inputChecks.push({ name: 'restoreExpectedRecorded', pass: fs.existsSync(path.join(userDataDir, 'restore-expected.json')), detail: `path=${path.join(userDataDir, 'restore-expected.json')}` });


  // J: 나머지 stale helper 안전: native sample 0 에서 healthy true; 실제 helper가 없는 상태에서 chord 반복
  await onNativeNative(3); await sleep(80);
  await onNativeNative(0); await sleep(80);

  finishInputSelftest();
}

/** 마지막 route 결정(거부 사유 disambiguation용). */
function lastRouteOk(): boolean { return inputRouteLog[inputRouteLog.length - 1]?.ok ?? false; }
function lastRouteReason(): string | null { return inputRouteLog[inputRouteLog.length - 1]?.reason ?? null; }

interface Probe {
  markerCount?: number; screenMarkerCount?: number; pixiVisible?: number;
  mapOpen?: boolean; located?: boolean; engineState?: string; collapsed?: boolean;
  panelTab?: 'markers' | 'settings';
  firstMarker?: { map_id: number; point_id: number; collected: boolean; favorite: boolean; x: number; y: number } | null;
  firstDomMarker?: { x: number; y: number; w: number; h: number; pointId: number; mapId: number } | null;
  markerAtFirstDom?: { x: number; y: number; collected: boolean; favorite: boolean; point_id: number; map_id: number } | null;
  canvasCss?: { w: number; h: number } | null;
  canvasBacking?: { w: number; h: number; resolution: number } | null;
  armed?: boolean; receiving?: boolean;
  markerSize?: number; panelOpacity?: number;markerZoomScale?:number;
  publishedStats?: { rects: number; markerKeys: number; occludedMarkers: number; offscreenMarkers: number; scrollClippedTargets: number; viewportClippedTargets: number; ok: boolean } | null;
  registeredCount?: number | null;
}

async function readProbe(): Promise<Probe | null> {
  try {
    return await overlay?.webContents.executeJavaScript('window.__genshinOverlayProbe ? window.__genshinOverlayProbe() : null', true) as Probe ?? null;
  } catch { return null; }
}

/** selftest: native 수식 키/버튼 비트를 가짜 스트림으로 공급. */
async function onNativeNative(state: number): Promise<void> {
  onNativeState(state, Date.now());
}

/** 패널 press 한 번 물리 스케줄: aim → chord arm(심박 유지) → 좌/우 down → dispatch → release. */
async function panelPress(kind: 'click' | 'contextmenu', selector: string, nativeState = 19): Promise<boolean> {
  await aimCursorAt(selector);
  await onNativeNative(3); await sleep(40);
  await onNativeNative(nativeState); await sleep(25);
  const r = await pressClick(kind, { ctrlKey: true, shiftKey: true, altKey: false, button: kind === 'contextmenu' ? 2 : 0, buttons: nativeState === 35 ? 2 : 1 }, selector);
  await onNativeNative(3); await sleep(40);
  await sleep(250);
  return r;
}

/** 패널 press 시나리오: 커서를 대상 요소 중앙으로 이동시켜 overTarget/수신을 성립시킨다. */
async function aimCursorAt(selector: string): Promise<boolean> {
  try {
    const r = await overlay?.webContents.executeJavaScript(
      `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`,
      true,
    ) as { x: number; y: number } | null;
    if (!r) return false;
    fakeCursor = { x: r.x, y: r.y };
    await sleep(40);
    return true;
  } catch { return false; }
}

const DOM_TARGET_SNIPPET = (sel: string): string =>
  `const els = Array.from(document.querySelectorAll(${JSON.stringify(sel)}));
   const target = els.find(el => { const r = el.getBoundingClientRect(); return r.x >= 0 && r.y >= 0 && r.x < window.innerWidth && r.y < window.innerHeight; }) || els[0];
   if (!target) return false;`;

async function execDom(script: string): Promise<boolean> {
  try {
    const r = await overlay?.webContents.executeJavaScript(script, true);
    return Boolean(r);
  } catch { return false; }
}

/**
 * press 상관 헬퍼: (mousedown → up 이벤트)를 한 번에 실행한다.
 * 실제 브라우저 입력과 동일한 down→up 시퀀스로 renderer의 press 기록을 만들고
 * markers:input IPC를 실제 bridge 경로로 통과시킨다.
 */
async function pressClick(kind: 'click' | 'contextmenu', init: { ctrlKey: boolean; shiftKey: boolean; altKey?:boolean; button: number; buttons: number }, selector = '[data-marker-hit="1"]'): Promise<boolean> {
  const ev = (k: string, i: { ctrlKey: boolean; shiftKey: boolean; altKey?:boolean; button: number; buttons: number }): string =>
    `new MouseEvent(${JSON.stringify(k)}, { bubbles: true, cancelable: true, view: window, ctrlKey: ${i.ctrlKey}, shiftKey: ${i.shiftKey}, altKey: ${i.altKey??false}, button: ${i.button}, buttons: ${i.buttons} })`;
  return execDom(
    `(() => { ${DOM_TARGET_SNIPPET(selector)}
      target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window, button: 0, buttons: 1 }));
      target.dispatchEvent(${ev(kind, init)});
      return true;
    })()`,
  );
}

/** press 시작만(mousedown). renderer가 data-press-id를 기록하고, 식별자를 반환한다. */
async function pressStart(selector = '[data-marker-hit="1"]'): Promise<number | null> {
  try {
    const r = await overlay?.webContents.executeJavaScript(
      `(() => { ${DOM_TARGET_SNIPPET(selector)}
        target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window, button: 0, buttons: 1 }));
        const v = Number(target.getAttribute('data-press-id') ?? '0');
        return Number.isFinite(v) && v > 0 ? v : null;
      })()`,
      true,
    );
    return typeof r === 'number' && r > 0 ? r : null;
  } catch { return null; }
}

/** press 종료(click/contextmenu). press 기록이 남은(mousedown된) 화면안 마커 요소에 발행한다. */
async function pressEnd(kind: 'click' | 'contextmenu', init: { ctrlKey: boolean; shiftKey: boolean; altKey?:boolean; button: number; buttons: number }): Promise<boolean> {
  const ev = `new MouseEvent(${JSON.stringify(kind)}, { bubbles: true, cancelable: true, view: window, ctrlKey: ${init.ctrlKey}, shiftKey: ${init.shiftKey}, altKey: ${init.altKey??false}, button: ${init.button}, buttons: ${init.buttons} })`;
  return execDom(
    `(() => {
      const els = Array.from(document.querySelectorAll('[data-marker-hit="1"][data-press-id]'));
      const target = els.find(el => { const r = el.getBoundingClientRect(); return r.x >= 0 && r.y >= 0 && r.x < window.innerWidth && r.y < window.innerHeight; }) || els[0];
      if (!target) return false;
      target.dispatchEvent(${ev});
      return true;
    })()`,
  );
}

/** renderer에서 직접 markers:input IPC를 호출한다(DOM press 없는 지연/직접 경로 검증용). */
async function invokeMarkersIpc(payload: Record<string, unknown>): Promise<{ ok: boolean; reason?: string; mutated?: string } | null> {
  try {
    const r = await overlay?.webContents.executeJavaScript(
      `window.genshinOverlay ? window.genshinOverlay.invoke('markers:input', ${JSON.stringify(payload)}) : null`,
      true,
    );
    return r as { ok: boolean; reason?: string; mutated?: string } | null;
  } catch { return null; }
}

/** control 창의 webContents에서 같은 채널을 호출해 sender 검증을 통과시키지 못하게 한다. */
async function invokeMarkersIpcFromControl(payload: Record<string, unknown>): Promise<{ ok: boolean; reason?: string } | null> {
  if (!mainWin || mainWin.isDestroyed()) return null;
  try {
    const r = await mainWin.webContents.executeJavaScript(
      `window.genshinOverlay ? window.genshinOverlay.invoke('markers:input', ${JSON.stringify(payload)}) : null`,
      true,
    );
    return r as { ok: boolean; reason?: string } | null;
  } catch { return null; }
}

function finishInputSelftest(): void {
  const ok = inputChecks.every((c) => c.pass);
  const result = {
    ok,
    checks: inputChecks,
    routeLog: inputRouteLog,
    receivingTimeline,
    /** 무효화 기록(helper 공백/숨김/지도 종료 시 claim 불가로 만든 제스처 수) */
    invalidations: gestureTracker.invalidations,
    /** 등록된 실제 히트타깃(클리핑 통과 마커)과 rect 수 */
    registeredMarkerCount: registeredMarkerKeys.size,
    inputTargets: inputTargets.length,
  };
  const out = process.env.GENSHIN_OVERLAY_SELFTEST_OUT;
  try {
    if (out) fs.writeFileSync(out, JSON.stringify(result, null, 2), { mode: 0o600 });
  } catch (e) { console.error('input selftest 결과 기록 실패', e); }
  const fails = inputChecks.filter((c) => !c.pass).map((c) => `${c.name}(${c.detail})`).join(', ');
  console.log(`INPUT_SELFTEST_${ok ? 'OK' : 'FAIL'}. checks=${inputChecks.length} fails=${fails || 'none'}`);
  exitApp(ok ? 0 : 5);
}

function sleep(ms: number): Promise<void> { return new Promise((r) => setTimeout(r, ms)); }

/**
 * 재실행 복구 검증(--fixture --selftest-restore):
 * 이전 실행(--selftest-input)이 userData에 남긴 restore-expected.json과 같은 userData로
 * 완전 재시작한 뒤(앱 재실행 복구) state:get의 저장값·st preset를 비교한다.
 */
async function startRestoreCheck(): Promise<void> {
  const checks: InputStepCheck[] = [];
  const started = Date.now();
  let expected: { panel?: { opacity: number; markerSize: number; hideCollected: boolean }; collapsed?: boolean; filters?: Record<string, boolean>; counts?: { total?: number; collected?: number } } | null = null;
  try {
    const raw = await fs.promises.readFile(path.join(userDataDir, 'restore-expected.json'), 'utf8');
    expected = JSON.parse(raw);
    checks.push({ name: 'restoreExpectedLoaded', pass: true, detail: `path=${path.join(userDataDir, 'restore-expected.json')}` });
  } catch (e) {
    checks.push({ name: 'restoreExpectedLoaded', pass: false, detail: `없거나 파싱 실패: ${String(e)}` });
  }
  void started;
  // renderer 준비 대기(스토어 snapshot이 persist에서 복구된 값으로 채워지는 지점).
  let probe: Probe | null = null;
  for (let i = 0; i < 60; i++) {
    probe = await readProbe();
    if (probe && expected?.panel && probe.markerSize === expected.panel.markerSize && (probe.screenMarkerCount ?? 0) > 0) break;
    await sleep(500);
  }
  checks.push({ name: 'restoreRendererReady', pass: Boolean(probe) && Boolean(expected && probe?.markerSize === expected.panel?.markerSize), detail: `probe=${Boolean(probe)} storePanel=${JSON.stringify({ markerSize: probe?.markerSize, opacity: probe?.panelOpacity })} expected=${JSON.stringify(expected?.panel)}` });
  const st = (await overlay?.webContents.executeJavaScript(`window.genshinOverlay.invoke('state:get')`, true)) as {
    panel?: { opacity: number; markerSize: number; hideCollected: boolean };
    collapsed?: boolean;
    filters?: Record<string, boolean>;
    counts?: { total: number; collected: number } | null;
  } | null;
  checks.push({ name: 'restoreStateReadable', pass: Boolean(st?.panel), detail: `panel=${JSON.stringify(st?.panel)}` });
  if (expected && st) {
    const panelOk = st.panel != null && expected.panel != null &&
      st.panel.markerSize === expected.panel.markerSize &&
      st.panel.opacity === expected.panel.opacity &&
      st.panel.hideCollected === expected.panel.hideCollected;
    checks.push({ name: 'restorePanelValues', pass: panelOk, detail: `persist=${JSON.stringify(st.panel)} expected=${JSON.stringify(expected.panel)}` });
    const collapsedOk = st.collapsed === expected.collapsed;
    checks.push({ name: 'restoreCollapsed', pass: collapsedOk, detail: `collapsed=${st.collapsed} expected=${expected.collapsed}` });
    const filterKeys = Object.keys(expected.filters ?? {});
    const filtersOk = filterKeys.every((k) => (st.filters?.[k] ?? null) === expected.filters?.[k]);
    checks.push({ name: 'restoreTouchedFilters', pass: filtersOk && filterKeys.length > 0, detail: `touched=${filterKeys.join(',')} values=${filterKeys.map((k) => st.filters?.[k])} expected=${filterKeys.map((k) => expected.filters?.[k])}` });
    const countsOk = expected.counts != null && st.counts != null && st.counts.collected === expected.counts.collected && st.counts.total === expected.counts.total;
    checks.push({ name: 'restoreCountsPersisted', pass: countsOk, detail: `counts=${JSON.stringify(st.counts)} expected=${JSON.stringify(expected.counts)}` });
    const storeAgree = probe?.panelOpacity !== undefined && probe?.markerSize !== undefined &&
      Math.abs((probe.markerSize ?? 0) - (st.panel?.markerSize ?? -1)) < 0.001 &&
      Math.abs((probe.panelOpacity ?? 0) - (st.panel?.opacity ?? -1)) < 0.001;
    checks.push({ name: 'restoreStoreRendererAgreement', pass: storeAgree, detail: `store markerSize=${probe?.markerSize}/opacity=${probe?.panelOpacity} vs persist ${JSON.stringify(st.panel)}` });
  }
  const ok = checks.every((c) => c.pass);
  const out = process.env.GENSHIN_OVERLAY_SELFTEST_OUT;
  try { if (out) await fs.promises.writeFile(out, JSON.stringify({ ok, checks }, null, 2), { mode: 0o600 }); } catch { /* noop */ }
  const fails = checks.filter((c) => !c.pass).map((c) => `${c.name}(${c.detail})`).join(', ');
  console.log(`RESTORE_CHECK_${ok ? 'OK' : 'FAIL'}. checks=${checks.length} fails=${fails || 'none'}`);
  exitApp(ok ? 0 : 5);
}

/** 현재 등록된 단축키(설정 창의 지정 저장으로 갱신). */
const shortcutDefaults = { toggle: 'CommandOrControl+Alt+O', quit: 'CommandOrControl+Alt+Shift+O' };
/** 실제 등록에 성공해 확정된 active 매핑. 바인딩 전(초기 실패 등)은 null — 성공 전까진 active로 기록하지 않는다. */
let registeredShortcuts: { toggle: string; quit: string } | null = null;

/** accelerator → 현재 역할. 등록된 트램폴린 콜백이 눌리는 시점에 이 맵을 참조하므로
 *  역할 교체(swap)·한쪽 변경에도 OS 재등록이 필요 없다. */
const roleByAccelerator = new Map<string, 'toggle' | 'quit'>();

/** accelerator별 stable 트램폴린: 등록은 한 번, 동작은 현재 역할맵이 결정한다. */
const shortcutPressFor = (accelerator: string): (() => void) => (): void => {
  const role = roleByAccelerator.get(accelerator);
  if (role === 'quit') {
    app.quit();
    return;
  }
  if (role === 'toggle') {
    if (overlayVisible) hideOverlay();
    else showOverlay();
    publishCaptureDiagnostics();
  }
};

/**
 * 단축키 교체(원자적): 새로 필요한 accelerator만 먼저 등록해 모두 성공해야 확정·저장한다.
 * 이전에 등록된 키는 절대 재등록하지 않고(unregisterAll·probe 등록 금지), 역할만 바뀌는
 * swap/한쪽 변경은 트램폴린 역할맵 갱신으로 처리한다. 실패/throw 시 이전 등록과 저장값을
 * 그대로 유지한다(이번 호출에 새로 등록한 잔여키만 plan이 되돌린다).
 */
function applyShortcuts(next?: { toggle?: string; quit?: string; clickChord?: string }): { ok: boolean; shortcuts?: { toggle: string; quit: string }; clickChord?: string; reason?: string; released?: string[] } {
  // 조합키를 먼저 검증한다. 잘못된 값이면 단축키 등록도 건드리지 않는다(부분 적용 금지).
  const requestedChord = typeof next?.clickChord === 'string' && next.clickChord.trim() ? parseClickChord(next.clickChord) : null;
  if (requestedChord && !requestedChord.ok) {
    return { ok: false, ...(registeredShortcuts ? { shortcuts: { ...registeredShortcuts } } : {}), clickChord: clickChordLabel(overlayChordMask), reason: requestedChord.reason };
  }
  const nextChordMask = requestedChord ? requestedChord.mask : overlayChordMask;
  const previous = registeredShortcuts;
  const saved = persist.getSetting<{ toggle?: string; quit?: string }>('shortcuts.global', {});
  const wanted = {
    toggle: typeof next?.toggle === 'string' && next.toggle.trim() ? next.toggle.trim() : (previous?.toggle ?? saved.toggle ?? shortcutDefaults.toggle),
    quit: typeof next?.quit === 'string' && next.quit.trim() ? next.quit.trim() : (previous?.quit ?? saved.quit ?? shortcutDefaults.quit),
  };
  const deps = {
    registerOne: (accelerator: string): boolean => {
      try {
        if (fixtureMode) return true;
        return globalShortcut.register(accelerator, shortcutPressFor(accelerator)) === true;
      } catch {
        return false;
      }
    },
    unregisterOne: (accelerator: string): void => {
      try { if (!fixtureMode) globalShortcut.unregister(accelerator); } catch { /* noop */ }
      roleByAccelerator.delete(accelerator);
    },
  };
  const plan = applyShortcutPlan(deps, wanted, previous);
  if (!plan.ok) {
    // 실패: 기존 등록/저장값 유지(plan이 이번 호출의 잔여 신규키만 되돌렸다). active도 그대로.
    log(db, 'warn', 'shortcut', `단축키 교체 실패: ${plan.reason ?? ''} — 기존 ${previous ? `${previous.toggle}/${previous.quit}` : '활성 바인딩 없음'} 유지`);
    return { ok: false, ...(previous ? { shortcuts: { ...previous } } : {}), reason: plan.reason };
  }
  const applied = plan.applied!;
  // obsolete(역할에서 완전히 빠진) 키만 해제한다 — 유지/역할 전환 키는 그대로 둔다.
  for (const accelerator of plan.released) {
    try { if (!fixtureMode) globalShortcut.unregister(accelerator); } catch { /* noop */ }
    roleByAccelerator.delete(accelerator);
  }
  // 역할맵 교체(트램폴린이 이 맵을 참조 — swap/한쪽 변경은 여기서만 일어난다).
  roleByAccelerator.clear();
  roleByAccelerator.set(applied.toggle, 'toggle');
  roleByAccelerator.set(applied.quit, 'quit');
  const isNoOp = previous !== null && previous.toggle === applied.toggle && previous.quit === applied.quit;
  registeredShortcuts = { ...applied };
  if (!isNoOp) {
    persist.setSetting('shortcuts.global', { ...applied });
    broadcast('shortcuts:update', { ...applied });
  }
  if (nextChordMask !== overlayChordMask) {
    overlayChordMask = nextChordMask;
    persist.setSetting('input.click_chord', clickChordLabel(overlayChordMask));
    gestureTracker.invalidate('클릭 조합키 변경');
    updateInput();
    broadcastInputState(true);
    log(db, 'info', 'input', `클릭 조합키 변경: ${clickChordLabel(overlayChordMask)}`);
  }
  return { ok: true, shortcuts: { ...applied }, clickChord: clickChordLabel(overlayChordMask), released: plan.released };
}

/** 앱 시작 시 저장된 단축키(또는 기본값)를 등록한다.(previous=null — 전부 신규 등록 경로) */
function registerShortcuts(): void {
  const saved = persist.getSetting<{ toggle?: string; quit?: string }>('shortcuts.global', {});
  const res = applyShortcuts({
    toggle: saved?.toggle ?? shortcutDefaults.toggle,
    quit: saved?.quit ?? shortcutDefaults.quit,
  });
  if (!res.ok) log(db, 'warn', 'shortcut', `단축키 초기 등록 문제: ${res.reason ?? ''}`);
}
