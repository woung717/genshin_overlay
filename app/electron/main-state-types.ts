// main 프로세스 런타임 상태 타입 정의.
import type { HoyolabDetailResponse, HoYoSync } from './hoyolab/hoyolab';
import type { GameWindowService } from './capture/game-window';
import type { Db } from './data/db';
import type { Persist } from './data/persist/persist';
import type { ReleaseInfo } from './support/updater';
import type { BrowserWindow, Tray, WebContentsView, BaseWindow } from 'electron';
import type { WindowBounds, HoyolabMapFocusPoint, HoyolabArea } from './hoyolab/hoyolab-map';
import type { HoyolabFilterSyncState, HoyolabFilterSource } from './hoyolab/hoyolab-filter-sync';
import type { CaptureDiagnostics } from './capture/capture-status';
import type { Exclusion, FloorRect } from './map/marker-visibility';
import type { LocationMessage, MinimapPlaceStats } from './data/protocol/protocol';
import type { MinimapAnchor, MinimapTrack, MinimapCircle } from './map/minimap/types';
import type { LastFocusPoint } from './hoyolab/browser-focus';
import type { GestureTracker, ClaimKind } from './input/gesture';
import type { FixtureGuard } from './input/guard';
import type { CalibrationField } from './map/map-calibration';
import type { MarkerZoomSizer } from './map/marker-sizing';
import type { SpatialCache } from './map/spatial-cache';
import type { HoverMoveState } from './input/hover-move';
import type { WindowThumbnails } from './capture/window-thumbnails';
import type { MarkerDetail, MarkerDetailResult } from './map/marker-detail';
import type { CalibrationSnap, CalibrationSynthetic, EngineProcessHandle, HoyolabPendingMarked, InputStepCheck, MarkerRow, MinimapAutoStatus, MinimapRoster, MinimapSettingsState, SelftestSample, UpdateDownloadState } from './main-types';



interface RuntimeHelpers {
SCALE_ROUND_FACTOR: 1000;
roundScale: (value: number) => number;
collapseFailure: (error: unknown) => { ok: boolean; collapsed: boolean; error: string; };
enableFailure: (error: string) => { ok: boolean; enabled: boolean; error: string; };
detailFailure: (pointId: number, error: string) => HoyolabDetailResponse;
}

interface TimingConstantsA {
MINIMAP_ANCHOR_SYNC_MIN_MS: 5000;
PID_ALIVE_CACHE_MS: 2000;
RESYNC_STALE_MS: 2500;
PLACE_STALE_MS: 2000;
BROWSER_QUERY_COORD_LIMIT: 40000;
MINIMAP_LOG_MIN_INTERVAL_MS: 2000;
MARKER_LOG_THROTTLE_MS: 60000;
HOYOLAB_TARGET_FRESH_MS: 3000;
MS_PER_SECOND: 1000;
MAX_MARKED_CHANGES: 5000;
HOYOLAB_AREA_RETRY_MS: 1500;
HOYOLAB_CENTER_RETRY_MS: 1000;
MODIFIER_HEARTBEAT_LOG_MS: 2000;
MODIFIER_HEARTBEAT_WARN_MS: 5000;
}

interface TimingConstantsB {
OFFSCREEN_CURSOR_COORD: 100000;
MARKER_DETAIL_LOG_INTERVAL_MS: 5000;
MAX_PROGRESS_IMPORT_BYTES: 20971520;
OVERLAY_TEST_MS: 5000;
RECENT_PERF_WINDOW_MS: 10000;
MAX_RECENT_LOG_LIMIT: 2000;
SELFTEST_TIMEOUT_MS: 60000;
ICON_CHECK_TIMEOUT_MS: 5000;
MARKER_SIZE_TIMEOUT_MS: 3000;
}

interface CoreRuntime {
APP_ROOT: string;
REPO_ROOT: string;
userDataDir: string;
primaryInstance: boolean;
gameWindowsService: GameWindowService;
db: Db;
persist: Persist;
profileEpoch: number;
profileSwitchedAt: number;
sync: HoYoSync;
engineHandleRef: EngineProcessHandle | null;
wsPort: number;
}

interface UpdateRuntime {
updateCache: { at: number; info: ReleaseInfo } | null;
updateDownload: UpdateDownloadState;
updateAbort: AbortController | null;
downloadedUpdate: { info: ReleaseInfo; path: string } | null;
UPDATE_CHECK_TTL_MS: 3600000;
wsToken: string;
}

interface WindowRuntime {
overlay: BrowserWindow | undefined;
mainWin: BrowserWindow | undefined;
tray: Tray | undefined;
trayMenuTemplate: Electron.MenuItemConstructorOptions[];
}

interface HoyolabViewRuntime {
hoyolabView: WebContentsView | undefined;
hoyolabViewShell: BaseWindow | undefined;
hoyolabMapWin: BaseWindow | undefined;
hoyolabManagerShell: BaseWindow | undefined;
hoyolabManagerMode: boolean;
hoyolabManagerReady: boolean;
hoyolabManagerLoading: boolean;
hoyolabManagerLastError: string | null;
hoyolabManagerAdapterScript: string | null;
hoyolabManagerNavigationSeq: number;
hoyolabManagerReadyWaiters: Set<{ resolve: (ok: boolean) => void; timer?: NodeJS.Timeout; }>;
}

interface HoyolabMapRuntimeA {
hoyolabMapTimer: NodeJS.Timeout | undefined;
hoyolabMapTickSoonTimer: NodeJS.Timeout | undefined;
hoyolabMapBoundsTimer: NodeJS.Timeout | undefined;
hoyolabMapInteractionTimer: NodeJS.Timeout | undefined;
hoyolabMapSizePreviewTimer: NodeJS.Timeout | undefined;
hoyolabMapSizePreviewUntil: number;
hoyolabMapTickBusy: boolean;
hoyolabMapDestroying: boolean;
hoyolabMapInteraction: boolean;
hoyolabMapCollapsed: boolean;
hoyolabMapExpandedBounds: WindowBounds | null;
hoyolabMapBridgeReady: boolean;
hoyolabMapPageReady: boolean;
hoyolabMapMarkerHidden: boolean;
}

interface HoyolabMapRuntimeB {
hoyolabMapRetryAt: number;
hoyolabMapLastSent: HoyolabMapFocusPoint | null;
hoyolabMapLastTargetAt: number;
hoyolabMapLastCenterAt: number;
hoyolabMapLastError: string | null;
hoyolabMapLastMapId: number | null;
hoyolabMapLastFloor: number | null;
hoyolabMapStateSignature: string;
hoyolabMapExplicitlyOpen: boolean;
}

interface HoyolabMarkedRuntime {
hoyolabMapPendingMarked: Map<number, Map<number, HoyolabPendingMarked>>;
hoyolabMapPendingMarkedTimer: NodeJS.Timeout | undefined;
hoyolabMapPendingMarkedVersion: number;
hoyolabMapPendingMarkedRetries: number;
hoyolabMapMarkedApplyBusy: boolean;
}

interface HoyolabAreaRuntime {
hoyolabMapAreas: HoyolabArea[] | null;
hoyolabMapAreasAt: number;
hoyolabMapAreasRetryAt: number;
hoyolabMapAreaBusy: boolean;
hoyolabMapPageAreaId: number | null;
hoyolabMapPageAreaMapId: number | null;
hoyolabMapLastAreaId: number | null;
hoyolabMapLastAreaName: string | null;
hoyolabMapLastAreaMapId: number | null;
hoyolabMapAreaErrorAt: number;
}

interface HoyolabAccountRuntime {
hoyolabMapAccount: string | null;
hoyolabMapAccountName: string | null;
hoyolabMapSessionSource: 'manager' | null;
HOYOLAB_VIEW_BACKGROUND: "#0f1216";
}

interface HoyolabFilterRuntime {
hoyolabFilterSyncState: HoyolabFilterSyncState;
hoyolabFilterSyncChain: Promise<void>;
hoyolabFilterSyncRetryTimers: Record<HoyolabFilterSource, NodeJS.Timeout | undefined>;
hoyolabFilterSyncRetryAttempts: Record<HoyolabFilterSource, number>;
hoyolabFilterSyncErrorLogAt: number;
}

interface OverlayCaptureRuntime {
overlayVisible: boolean;
selectedPid: number | null;
selectedWindow: CaptureDiagnostics['selected'];
selectedPidAliveCache: { pid: number; at: number; alive: boolean; };
selectionState: CaptureDiagnostics['selection'];
captureTelemetry: CaptureDiagnostics;
overlayTestUntil: number;
overlayTestTimer: NodeJS.Timeout | undefined;
captureEvents: Array<{at:number;text:string}>;
lastCaptureSummary: string;
captureRevision: number;
selectionTimer: NodeJS.Timeout | undefined;
}

interface GameViewportRuntime {
gameContent: { x: number; y: number; width: number; height: number; };
gameScale: { x: number; y: number; };
lastCaptureRaster: { width: number; height: number; };
gameWindowReady: boolean;
gameWindowVisible: boolean;
gameWindowActive: boolean;
gameWindowMinimized: boolean;
gameWindowSuspended: boolean;
restoreGeometryWaitLogged: boolean;
restoreGeometryPending: boolean;
}

interface MapLocationRuntime {
mapOpen: boolean;
mapResumeGraceUntil: number;
mapResumeGraceTimer: NodeJS.Timeout | undefined;
mapResumeMaskLogged: boolean;
MAP_RESUME_GRACE_MS: 3000;
mapLocated: boolean;
gamePanelRect: Exclusion | null;
latestLocation: LocationMessage | null;
}

interface MinimapTrackingRuntime {
minimapAnchor: MinimapAnchor | null;
minimapAnchorSource: 'player' | 'center' | 'manual' | 'auto' | 'place' | null;
minimapAnchorPending: boolean;
minimapPendingLogged: boolean;
minimapAutoStatus: MinimapAutoStatus;
minimapTrack: MinimapTrack | null;
minimapCircleCapture: MinimapCircle | null;
minimapCircleDip: MinimapCircle | null;
minimapHeadingVector: { x: number; y: number } | null;
minimapHeadingDeg: number;
}

interface MinimapStatusRuntime {
minimapVisible: boolean;
minimapLost: boolean;
minimapPlaceStats: MinimapPlaceStats | null;
minimapPlaceStatsSignature: string;
minimapSession: number;
minimapRebasePending: MinimapTrack | null;
minimapHoldUntil: number;
}

interface MinimapCloseRuntime {
MINIMAP_HOLD_MS: 600000;
minimapMapClosedAt: number;
MINIMAP_CLOSE_GRACE_MS: 2000;
minimapCloseVerifyPending: boolean;
minimapCloseAnchor: MinimapAnchor | null;
minimapCloseTrack: MinimapTrack | null;
minimapCloseScale: number;
minimapCloseVerifyTimer: NodeJS.Timeout | undefined;
MINIMAP_CLOSE_VERIFY_TIMEOUT_MS: 7500;
minimapCapturedAt: number;
}

interface MinimapScaleRuntime {
minimapSettingsCache: MinimapSettingsState | null;
minimapAnchorSyncAt: number;
minimapAnchorSyncSignature: string;
minimapCorrectionSession: number;
minimapCorrectionId: number;
minimapPlaceGraceUntil: number;
MINIMAP_PLACE_ACK_GRACE_MS: 500;
}

interface MapSelectionRuntime {
lastFloor: number | null;
manualFloor: number | null;
manualMapId: number | null;
currentMapId: number | null;
}

interface EngineStatusRuntime {
engineState: string;
engineDetail: string;
engineStarted: boolean;
currentSource: 'window' | 'fixture';
windowTitleHint: string;
fixtureMode: boolean;
feedbackSelftest: boolean;
startRequested: boolean;
}

interface MarkerRosterRuntime {
currentMarkers: MarkerRow[];
minimapMarkerCount: number;
minimapRoster: MinimapRoster | null;
minimapRosterShift: { x: number; y: number; };
MINIMAP_ROSTER_RECENTER_DIP: 48;
MINIMAP_ROSTER_SLACK_DIP: 8;
lastMinimapDiagnostic: string;
lastMinimapMarkerLog: string;
lastMinimapMarkerLogAt: number;
lastBrowserFocus: { mapId: number; x: number; y: number; at: number } | null;
lastFocusPoint: LastFocusPoint | null;
}

interface FixtureInputRuntime {
gestureTracker: GestureTracker;
inputRouteLog: Array<{ ok: boolean; gestureId: string | null; kind: ClaimKind | null; reason: string; at: number; markerKey: string; domEvent: string }>;
fakeCursor: { x: number; y: number } | null;
fixtureGuard: FixtureGuard;
}

interface CalibrationConfig {
CALIBRATION_ENABLED_KEY: "map.calibration.enabled";
CALIBRATION_VERSION: "1";
CALIBRATION_SNAP_GRACE_MS: 1500;
CALIBRATION_PERSIST_MIN_MS: 1000;
CALIBRATION_LOG_MIN_MS: 1000;
CALIBRATION_MAX_SYNTHETIC: 64;
}

interface CalibrationTrackingRuntime {
snapByPointId: Map<number, CalibrationSnap>;
syntheticByKey: Map<number, CalibrationSynthetic>;
calibrationField: CalibrationField | null;
calibrationFieldKey: string;
calibrationFieldStats: { pairs: number; mode: 'affine' | 'idw' | null; coverage: number } | null;
lastCalibrationIcons: { at: number; count: number; kinds: Record<string, number> } | null;
lastCalibrationReject: string | null;
lastCalibrationPersistAt: number;
lastCalibrationDetectLogAt: number;
lastCalibrationPairLogAt: number;
calibrationStampsReady: boolean;
calibrationStamps: { atlas: string; points: string } | null;
calibrationErrorLogged: Set<string>;
}

interface InputTargetsRuntime {
overlayOcclusions: import('./data/protocol/protocol').RectF[];
occlusionSignature: string;
inputTargets: Array<{ x: number; y: number; width: number; height: number }>;
registeredMarkerKeys: Set<string>;
modifierState: number;
lastModifierAt: number;
}

interface InputReceivingRuntime {
overlayChordMask: number;
receiving: boolean;
lastInputBroadcast: string;
lastHeartbeatWarningAt: number;
clickMode: boolean;
directPressConsumed: Set<number>;
inputElevation: { self: boolean; game: boolean | null } | null;
elevationCheckedPid: number | null;
}

interface InputGestureRuntime {
minimumLocationCapturedAt: number;
markerZoomSizer: MarkerZoomSizer;
markerZoomScale: number;
overlayActivationProtection: {ok:boolean;error?:string};
inputTimer: NodeJS.Timeout | undefined;
stopModifiers: () => void;
shuttingDown: boolean;
}

interface DiagnosticsRuntime {
browserQueryTimer: NodeJS.Timeout | undefined;
markerTotals: Map<number, number>;
countsSignature: string;
candidateCache: SpatialCache<{ point_id: number; label_id: number; area_id: number; x: number; y: number; floor_id: number | null; }>;
markerStateCache: { filters: Map<number,boolean>; hideDone: boolean; collected: Set<number>; favorites: Set<number> } | null;
floorRectsById: Map<number, FloorRect> | null;
rosterSignature: string;
trackingPerformance: Record<string,unknown>;
lastMarkerLogAt: number;
}

interface ResourceRuntime {
hoyolabManagerTransport: import("./hoyolab/hoyolab-types").HoYoSyncTransport;
lastCursorLocal: { x: number; y: number } | null;
lastHoverMove: HoverMoveState | null;
lastThumbnailError: string;
previewsEnabled: boolean;
previewMonitor: NodeJS.Timeout|undefined;
windowThumbnails: WindowThumbnails;
markerDetailCache: Map<number, { at: number; value: MarkerDetail; }>;
markerDetailInflight: Map<number, Promise<MarkerDetailResult>>;
markerDetailErrorLogAt: number;
}

interface IpcHandlersRuntime {
ipcHandlerMap: Record<string, (payload: unknown, sender?: Electron.WebContents) => Promise<unknown> | unknown>;
panelActionMap: Record<string, (payload: Record<string, unknown>) => unknown>;
}

interface SelftestRuntime {
selftestSamples: SelftestSample[];
rendererConsoleErrors: string[];
inputChecks: InputStepCheck[];
receivingTimeline: Array<{ at: number; note: string; receiving?: boolean; armed?: boolean }>;
DOM_TARGET_SNIPPET: (sel: string) => string;
}

interface ShortcutRuntime {
shortcutDefaults: { toggle: string; quit: string; };
registeredShortcuts: { toggle: string; quit: string } | null;
roleByAccelerator: Map<string, "toggle" | "quit">;
}

export type MainState = RuntimeHelpers & TimingConstantsA & TimingConstantsB & CoreRuntime & UpdateRuntime & WindowRuntime & HoyolabViewRuntime & HoyolabMapRuntimeA & HoyolabMapRuntimeB & HoyolabMarkedRuntime & HoyolabAreaRuntime & HoyolabAccountRuntime & HoyolabFilterRuntime & OverlayCaptureRuntime & GameViewportRuntime & MapLocationRuntime & MinimapTrackingRuntime & MinimapStatusRuntime & MinimapCloseRuntime & MinimapScaleRuntime & MapSelectionRuntime & EngineStatusRuntime & MarkerRosterRuntime & FixtureInputRuntime & CalibrationConfig & CalibrationTrackingRuntime & InputTargetsRuntime & InputReceivingRuntime & InputGestureRuntime & DiagnosticsRuntime & ResourceRuntime & IpcHandlersRuntime & SelftestRuntime & ShortcutRuntime;
