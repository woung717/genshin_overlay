// Genshin Overlay(원신) 메인 프로세스 엔트리.
// 실제 구현은 electron/main/ 하위 기능 모듈(runtime·ipc·overlay·hoyolab 등)에 분리되어 있다.
import fs from 'node:fs';
import { app, ipcMain } from 'electron';
import { windowsOverlayChromiumFlags } from './capture/overlay-window';
import { isMinimapClickChord, matchesClickChord } from './input/click-chord';
import { FixtureGuard } from './input/guard';
import { log } from './data/db';
import { logFailure, logIpcFailure, reportError } from './support/errorhandler';
import { createHoyolabManagerTransport } from './hoyolab/hoyolab-manager';
import { applyResolvedClaim } from './main/panel/panel-input-routing';
import { isMinimapInputMode } from './main/minimap/minimap-runtime-state';
import { cleanup, exitApp } from './main/runtime/app-lifecycle';
import { main } from './main/runtime/app-entry';
import { hoyolabWebContents } from './main/hoyolab/hoyolab-page-bridge';
import { buildIpcHandlerMap } from './main/ipc/ipc-handlers';
import { buildPanelFilterActionHandlers } from './main/panel/panel-filter-actions';
import { buildPanelViewActionHandlers } from './main/panel/panel-view-actions';
import { handleHoyolabMapMarkerInput, handleHoyolabPinChanged } from './main/hoyolab/window/hoyolab-marked-input';
import { setHoyolabMapCollapsed } from './main/hoyolab/window/hoyolab-collapse';
import { enqueueHoyolabFilterEvent } from './main/hoyolab/hoyolab-filter-events';
import { isProfileScopedChannel } from './ipc-profile-scope';
import { S } from './main-state';

export const gameWindowsService = S.gameWindowsService;

fs.mkdirSync(S.userDataDir,{recursive:true});

app.setPath('userData',S.userDataDir);

// app 준비 전에 Chromium 스위치를 넣어야 한다. Windows 전체 화면 게임 위에서도
// 공유 HoYoLAB WebContentsView가 가림 계산으로 렌더링을 멈추지 않게 한다.
for (const flag of windowsOverlayChromiumFlags()) app.commandLine.appendSwitch(flag.name, flag.value);

S.primaryInstance = app.requestSingleInstanceLock();

if (!S.primaryInstance) app.quit();

/** pending 해석(DOM-first 순서 역전)이 route 정책대로 적용될 수 있게 확인 후 mutation을 실제로 적용한다. */
S.gestureTracker.resolver = applyResolvedClaim;

/** 미니맵·큰 지도·패널 모두 설정된 조합키(기본 Shift)를 claim 시점에 적용한다.
 *  미니맵 모드에서는 게임 마우스 커서용 Alt 단독과 macOS/Wine 기존 조작인
 *  Command/Windows 단독도 조합키로 인정한다.
 *  클릭 모드에서는 조합키 검사를 건너뛴다(관리자 권한 게임 포커스 중 수식 키 감지가
 *  UIPI로 차단되는 환경의 폴백). */
S.gestureTracker.chordCheck = (state) => S.clickMode ? true
  : isMinimapInputMode() ? isMinimapClickChord(state, S.overlayChordMask)
  : matchesClickChord(state, S.overlayChordMask);

S.fixtureGuard = new FixtureGuard(process.argv.includes('--fixture'), (what) => {
  try { log(S.db, 'error', 'guard', `fixture 모드 위반: ${what} — 즉시 종료`); } catch { /* db 미준비 */ }
  exitApp(4);
});

app.whenReady().then(() => S.primaryInstance ? main().catch((e) => { reportError('main failed', e); exitApp(1); return; }) : undefined);

app.on('before-quit', cleanup);

app.on('will-quit', cleanup);

if (S.fixtureMode) {
  const fail = (error: unknown): void => { reportError('FIXTURE_UNCAUGHT',error); exitApp(9); return; };
  process.on('uncaughtException',fail);
  process.on('unhandledRejection',fail);
}

// app.exit() used by bounded fixture checks skips will-quit. Never orphan the
// engine (especially a future live capture process) on this path.
process.on('exit', () => { try { S.engineHandleRef?.child.kill(); } catch { /* already gone */ } });

S.hoyolabManagerTransport = createHoyolabManagerTransport({
  // webContents.isLoading()은 지도 타일/하위 프레임 로딩에도 true가 될 수 있어
  // 실제 어댑터 준비 플래그(로드 시작 시 false, 주입 완료 시 true)만 본다.
  isReady: () => Boolean(hoyolabWebContents() && S.hoyolabManagerReady),
  execute: async (script: string): Promise<unknown> => {
    const wc = hoyolabWebContents();
    if (!wc) throw new Error('HoYoLAB 지도 창이 열려 있지 않습니다.');
    return wc.executeJavaScript(script, true);
  },
  onError: (context, error) => logFailure(S.db, 'warn', 'hoyolab-manager', context, error),
});

S.ipcHandlerMap = buildIpcHandlerMap();

S.panelActionMap = { ...buildPanelFilterActionHandlers(), ...buildPanelViewActionHandlers() };

for (const [ch, fn] of Object.entries(S.ipcHandlerMap)) {
  ipcMain.handle(ch, async (e, payload) => {
    try {
      // sender 검증: markers:input 등 일부 핸들러는 overlay 창의 IPC만 수용한다.
      if (payload && typeof payload === 'object' && '__genshinOverlayProfile' in payload) {
        const envelope = payload as {__genshinOverlayProfile:number;payload:unknown};
        if (envelope.__genshinOverlayProfile !== S.profileEpoch) return {ok:false,error:'프로필이 변경되었습니다. 다시 시도해야 합니다.'};
        payload = envelope.payload;
      } else if (isProfileScopedChannel(ch)) {
        return { ok: false, error: '프로필 범위 요청에 프로필 epoch가 없습니다. 다시 시도해야 합니다.' };
      }
      return await fn(payload, e.sender);
    } catch (err) {
      logIpcFailure(S.db, 'ipc', ch, err);
      return { error: String(err) };
    }
  });
}

// HoYoLAB 지도 페이지의 우클릭 마커 히트만 수용한다(전용 preload → main).
ipcMain.on('hoyolab_map:marker_input', (event, payload) => {
  try { handleHoyolabMapMarkerInput(payload, event.sender); } catch (error) { logIpcFailure(S.db, 'hoyolab-map', 'hoyolab_map:marker_input', error); }
});

// HoYoLAB 지도 창 페이지 위쪽 접기/펼치기 버튼(전용 preload → main).
ipcMain.on('hoyolab_map:collapse_toggle', (event) => {
  try {
    const wc = hoyolabWebContents();
    if (!wc || event.sender !== wc) return;
    if (S.hoyolabManagerMode) return;
    setHoyolabMapCollapsed(!S.hoyolabMapCollapsed);
  } catch (error) {
    logIpcFailure(S.db, 'hoyolab-map', 'hoyolab_map:collapse_toggle', error);
  }
});

// HoYoLAB 관리 창/지도 창의 사이트 핀/언핀 변경(전용 preload → main).
ipcMain.on('hoyolab_map:pin_changed', (event, payload) => {
  try { handleHoyolabPinChanged(payload, event.sender); } catch (error) { logIpcFailure(S.db, 'hoyolab-map', 'hoyolab_map:pin_changed', error); }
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
    logIpcFailure(S.db, 'hoyolab-map', 'hoyolab_map:labels_changed', error);
  }
});
