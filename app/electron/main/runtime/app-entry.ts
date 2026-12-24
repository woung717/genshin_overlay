// 앱 메인 엔트리 초기화/서비스 기동/셀프테스트 실행.
import { app } from 'electron';
import { openDb, log, setDiagnosticLoggingEnabled } from '../../data/db';
import { Persist } from '../../data/persist/persist';
import { clickChordFromSetting, DEFAULT_CLICK_CHORD_TEXT, clickChordLabel } from '../../input/click-chord';
import { HoYoSync } from '../../hoyolab/hoyolab';
import { runCaptureFeedbackSelftest } from '../../capture/capture-feedback-selftest';
import { runProfileSelftest } from '../../support/profile-selftest';
import { shouldRaiseSettingsOnActivation } from '../../capture/overlay-window';
import { ensureCalibrationStamps } from './calibration/calibration-apply';
import { clearHoyolabMapAccountState } from '../hoyolab/hoyolab-manager-state';
import { loadAssetsIntoDb } from '../../data/assets-load';
import { broadcastFiltersState } from './profiles-progress';
import { startInputPolicy } from '../input/input-start';
import { broadcastHoyolabMapState } from '../hoyolab/window/hoyolab-map-state';
import { createOverlay } from '../overlay/overlay-create';
import { createHoyolabMapWindow } from '../hoyolab/window/hoyolab-map-window';
import { createMainWindow } from './app-windows';
import { createTray } from './tray/tray';
import { exitApp } from './app-lifecycle';
import { registerShortcuts } from './shortcuts';
import { startRestoreCheck } from './restore-check';
import { startCapture } from '../overlay/capture-start';
import { startDevRendererWatch } from './dev-reload';
import { onEngineMessage } from './engine/engine-messages';
import { startSelftest } from '../selftest/hoyolab-selftest';
import { startInputSelftest } from '../selftest/start-input-selftest';
import { allocateEnginePort, launchEngineProcess } from './engine/engine-process';
import { isBooleanSetting } from '../../data/persist/persist-base';
import { SAVE_LOGS_SETTING } from '../../support/debug-settings';
import { applyDockIcon } from './app-icon';
import { logFailure } from '../../support/errorhandler';
import { S } from '../../main-state';

function initializePersistedState(): void {
  S.fixtureMode = process.argv.includes('--fixture');
  S.currentSource = S.fixtureMode ? 'fixture' : 'window';
  S.gameWindowReady = S.fixtureMode;
  S.db = openDb(S.userDataDir, S.APP_ROOT);
  S.persist = new Persist(S.db);
  // 릴리즈에서는 오류 로그만 저장한다. 고급·문제 해결의 '로그 남기기'를 켜면 info/warn도 저장.
  setDiagnosticLoggingEnabled(S.persist.getSettingValidated<boolean>(SAVE_LOGS_SETTING, !app.isPackaged, isBooleanSetting));
  S.hoyolabFilterSyncState.resetValues(S.persist.getLabelFilters());
  const savedChord = clickChordFromSetting(S.persist.getSettingValidated<string>('input.click_chord', DEFAULT_CLICK_CHORD_TEXT, (value): value is string => typeof value === 'string'));
  S.overlayChordMask = savedChord.mask;
  if (savedChord.repaired) {
    S.persist.setSetting('input.click_chord', clickChordLabel(S.overlayChordMask));
    log(S.db, 'warn', 'input', `저장된 클릭 조합키가 올바르지 않아 기본값(${DEFAULT_CLICK_CHORD_TEXT})으로 복구했습니다.`);
  }
  S.clickMode = S.persist.getSettingValidated<boolean>('input.click_mode', false, isBooleanSetting);
  S.sync = new HoYoSync(S.persist, S.db);
  S.sync.onStatusChange = (status) => {
    if (status.account_known && status.account) {
      S.hoyolabMapAccount = status.account;
      S.hoyolabMapAccountName = status.account_name ?? null;
      S.hoyolabMapSessionSource = 'manager';
    } else if (!status.account_known) {
      clearHoyolabMapAccountState();
    }
    broadcastHoyolabMapState();
  };
}

function logGpuFeatureStatus(): void {
  // 오버레이 GPU 가속 진단: WebGL/Canvas2D 폴백 여부와 가속 기능을 시작 로그에 남긴다.
  try {
    log(S.db, 'info', 'gpu', `GPU feature status: ${JSON.stringify(app.getGPUFeatureStatus())}`);
  } catch (error) {
    logFailure(S.db, 'warn', 'gpu', 'GPU feature status 조회 실패', error);
  }
}

function loadHoyolabMapOnStartup(): void {
  // HoYoLAB 지도 창은 설정 여부와 관계없이 시작 시 숨김 상태로 미리 로딩한다.
  // 사용자가 '지도창 열기'를 누르면 새로 불러오지 않고 바로 보여 준다.
  S.hoyolabMapExplicitlyOpen = false;
  if (S.fixtureMode) return;
  try {
    createHoyolabMapWindow();
    log(S.db, 'info', 'hoyolab-map', '시작 시 지도 창 숨김 상태로 미리 로딩');
  } catch (error) {
    logFailure(S.db, 'warn', 'hoyolab-map', '시작 시 지도 창 숨김 로딩 실패', error);
  }
}

async function initializeRuntimeServices(): Promise<void> {
  await allocateEnginePort();
  if (!S.feedbackSelftest) launchEngineProcess();
  createOverlay();
  createMainWindow();
  createTray();
  await loadAssetsIntoDb();
  if (S.persist.ensureInitialLabelFilters()) {
    S.hoyolabFilterSyncState.resetValues(S.persist.getLabelFilters());
    broadcastFiltersState();
    log(S.db, 'info', 'filters', '초기 마커 표시 필터 적용');
  }
  ensureCalibrationStamps();
  startInputPolicy();
  registerShortcuts();
  loadHoyolabMapOnStartup();
  startDevRendererWatch();
  // 시작 시 in-flight 멈춤 정리
  S.persist.requeueStaleInflight(60000);
}

function runFixtureSelftests(): void {
  if (S.fixtureMode) {
    // fixture/dry-run 통합 모드: 화면 접근 없이 합성 프레임으로 전 경로 검증.
    S.currentSource = 'fixture';
    startCapture('fixture');
  }
  if (S.feedbackSelftest && S.mainWin && S.overlay) {
    void runCaptureFeedbackSelftest({ control: S.mainWin, overlay: S.overlay, inject: onEngineMessage, exit: exitApp });
  }
}

function runProfileSelftestMode(): void {
  const profileArgs = ['--selftest-profiles', '--selftest-profiles-restore'];
  if (!process.argv.some((arg) => profileArgs.includes(arg))) return;
  if (!S.mainWin || !S.overlay) return;
  const restore = process.argv.includes('--selftest-profiles-restore');
  void runProfileSelftest({
    control: S.mainWin,
    overlay: S.overlay,
    owner: () => S.persist,
    lookup: (id) => new Persist(S.db, id),
    dir: S.userDataDir,
    restore,
    finish: (code) => exitApp(code),
  });
}

function runSelftestModes(): void {
  runFixtureSelftests();
  if (!S.fixtureMode) return;
  if (process.argv.includes('--selftest')) startSelftest();
  if (process.argv.includes('--selftest-input')) startInputSelftest();
  if (process.argv.includes('--selftest-restore')) startRestoreCheck();
  runProfileSelftestMode();
}

function onAppSecondInstance(): void {
  createMainWindow();
}

function onAppActivate(): void {
  if (shouldRaiseSettingsOnActivation(S.startRequested, S.overlayVisible)) createMainWindow();
}

function registerAppLifecycleEvents(): void {
  if (process.platform === 'darwin') {
    app.dock?.hide();
    applyDockIcon();
  }
  app.on('second-instance', onAppSecondInstance);
  app.on('activate', onAppActivate);
}

export async function main(): Promise<void> {
  initializePersistedState();
  app.setAppUserModelId('app.genshinoverlay.overlay');
  await app.whenReady();
  logGpuFeatureStatus();
  await initializeRuntimeServices();
  runSelftestModes();
  registerAppLifecycleEvents();
}
