// 관리 창/오버레이 지도/공유 HoYoLAB 페이지 배선 회귀 검사.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT, readTree } from '../electron-source-tree';

describe('관리 창 전환 회귀 검사', () => {
  const main = readTree(path.join(ROOT, 'electron'));
  const preload = readFileSync(path.join(ROOT, 'electron', 'preload.ts'), 'utf8');

  it('관리 창과 오버레이 지도 창은 하나의 HoYoLAB 페이지를 공유하되 셸 모양은 각각 일반 창/프레임 없는 패널로 연다', () => {
    expect(main).toContain("title: 'HoYoLAB 지도'");
    expect(main).toContain("title: 'HoYoLAB 관리'");
    expect(main).not.toContain('hoyolabManagerWin');
    expect(main).not.toContain('createHoyolabManagerWindow');
    expect(main).toContain('new WebContentsView');
    expect(main).toContain('new BaseWindow');
    expect(main).toContain('hoyolabManagerShell');
    expect(main).toContain('attachHoyolabViewToShell');
    expect(main).toContain('hoyolabManagerMode');
    expect(main).toContain('hoyolab_manager:open');
    expect(main).toContain('partition: HOYOLAB_MAP_PARTITION');
    expect(main).not.toContain('Native Host');
    expect(main).not.toContain('extension:install');
    expect(main).not.toContain('nmhSocket');
  });

  it('preload IPC allowlist에 관리 창 채널만 추가되고 확장 채널은 없다', () => {
    expect(preload).toContain("'hoyolab_manager:open'");
    expect(preload).not.toContain('extension:install');
    expect(preload).not.toContain('hoyolab_map:extension_account');
  });

  it('마커 표시 필터는 페이지 변경과 앱 필터 변경을 실시간으로 서로 반영한다', () => {
    const mapPreload = readFileSync(path.join(ROOT, 'electron', 'hoyolab-map-preload.ts'), 'utf8');
    expect(main).toContain('collectHoyolabLabelFilterChanges');
    expect(main).toContain('persistHoyolabPageFilterChanges');
    expect(main).toContain('syncAppLabelFiltersToHoyolab');
    expect(main).toContain('hoyolabFilterSyncState.resetValues');
    expect(mapPreload).toContain('groups');
  });

  it('관리 창 호출 준비 판정은 하위 리소스 로딩에 흔들리지 않고, 상세 말풍선은 열린 HoYoLAB 페이지 상태에 맞게 안내한다', () => {
    expect(main).not.toContain('!hoyolabManagerWin.webContents.isLoading()');
    expect(main).toContain("on('did-start-navigation'");
    expect(main).not.toContain("on('did-start-loading'");
    expect(main).toContain('hoyolabManagerNavigationSeq');
    expect(main).toContain('hoyolabManagerDetailUnavailableMessage');
    expect(main).toContain('관리 창이 이미 열려 있는데');
    expect(main).toContain('waitForHoyolabManagerReady(win, 4000)');
    expect(main).toContain('마커 상세 조회 실패');
  });

  it('Windows 전체 화면 게임 위에서 공유 HoYoLAB 뷰가 그려지도록 가림 계산을 끄고 흰 기본 배경을 없앤다', () => {
    const mainEntry = readFileSync(path.join(ROOT, 'electron', 'main.ts'), 'utf8');
    const switchIndex = mainEntry.indexOf('windowsOverlayChromiumFlags()');
    expect(switchIndex).toBeGreaterThanOrEqual(0);
    expect(switchIndex).toBeLessThan(mainEntry.indexOf('app.whenReady()'));
    expect(main).toContain('app.commandLine.appendSwitch(flag.name, flag.value)');
    expect(main).toContain('view.setBackgroundColor(S.HOYOLAB_VIEW_BACKGROUND)');
    expect(main).toContain("HOYOLAB_VIEW_BACKGROUND = '#0f1216'");
  });

  it('관리 창을 열지 않아도 숨김 로딩된 지도 창 페이지에서 마커 상세를 읽는다', () => {
    const mapBridge = readFileSync(path.join(ROOT, 'electron', 'hoyolab', 'hoyolab-map.ts'), 'utf8')
      + '\n' + readTree(path.join(ROOT, 'electron', 'hoyolab', 'map', 'bridge'));
    expect(main).toContain('fetchHoyolabDetailFromMapWindow');
    expect(main).toContain('hoyolabMapDetailPreparing');
    expect(main).toContain('validateManagerDetailResponse');
    expect(mapBridge).toContain('version: 21');
    expect(mapBridge).toContain(['const', 'detail', '=', 'async'].join(' '));
    expect(mapBridge).toContain("'/v1/map/point/info?app_sn='");
  });

  it('오버레이 지도 창 위쪽 접기 버튼이 메인 IPC와 셸 높이/저장/추적을 조율한다', () => {
    const mapBridge = readFileSync(path.join(ROOT, 'electron', 'hoyolab', 'hoyolab-map.ts'), 'utf8')
      + '\n' + readTree(path.join(ROOT, 'electron', 'hoyolab', 'map', 'bridge'));
    const mapPreload = readFileSync(path.join(ROOT, 'electron', 'hoyolab-map-preload.ts'), 'utf8');
    expect(mapBridge).toContain('HOYOLAB_MAP_COLLAPSED_BUTTON_HEIGHT = 44');
    expect(mapBridge).toContain('HOYOLAB_MAP_COLLAPSED_MARGIN = 14');
    expect(mapBridge).toContain('HOYOLAB_MAP_COLLAPSED_HEIGHT = HOYOLAB_MAP_COLLAPSED_BUTTON_HEIGHT + HOYOLAB_MAP_COLLAPSED_MARGIN * 2');
    expect(mapBridge).toContain('HOYOLAB_MAP_COLLAPSED_WIDTH = 18');
    expect(mapBridge).toContain('genshin-overlay-map-collapse');
    expect(mapBridge).toContain('top:50%;left:0;transform:translateY(-50%)');
    expect(mapBridge).toContain('width:18px;height:44px;padding:0');
    expect(mapBridge).toContain('collapsed ? \'▶\' : \'◀\'');
    expect(mapBridge).toContain('top:14px!important;transform:none!important;');
    expect(mapBridge).toContain('border-left:0!important;border-right:1px solid rgba(125,238,192,.45)!important;border-radius:0 7px 7px 0!important;');
    expect(mapBridge).toContain("type: 'collapse_toggle'");
    expect(mapBridge).toContain("data.type === 'collapse_state'");
    expect(mapBridge).toContain('const collapsed = collapseState.collapsed && !collapseState.hidden');
    expect(mapBridge).toContain('collapsed ? \'▶\' : \'◀\'');
    expect(mapBridge).toContain('html.genshin-overlay-map-collapsed body>*:not(#genshin-overlay-map-collapse){visibility:hidden!important;opacity:0!important');
    expect(mapBridge).toContain('html.genshin-overlay-map-collapsed body{visibility:hidden!important;}');
    expect(mapBridge).toContain('html.genshin-overlay-map-collapsed>body>#genshin-overlay-map-collapse');
    expect(mapBridge).toContain("root.classList.add('genshin-overlay-map-collapsed')");
    expect(mapPreload).toContain("ipcRenderer.send('hoyolab_map:collapse_toggle')");
    expect(mapPreload).toContain("ipcRenderer.on('hoyolab_map:collapse_state'");
    expect(main).toContain("ipcMain.on('hoyolab_map:collapse_toggle'");
    expect(main).toContain('setHoyolabMapCollapsed');
    expect(main).toContain('hoyolabMapCollapsed');
    expect(main).toContain('hoyolabMapExpandedBounds');
    expect(main).toContain('HOYOLAB_MAP_COLLAPSED_HEIGHT');
    expect(main).toContain('HOYOLAB_MAP_COLLAPSED_WIDTH');
    expect(main).toContain('win.setMinimumSize(HOYOLAB_MAP_COLLAPSED_WIDTH, HOYOLAB_MAP_COLLAPSED_HEIGHT)');
    expect(main).toContain('win.setMinimumSize(320, 240)');
    expect(main).toContain('shell === S.hoyolabMapWin && S.hoyolabMapCollapsed && S.hoyolabMapExpandedBounds');
    expect(main).toContain("wc.send('hoyolab_map:collapse_state'");
    expect(main).toContain('hidden: S.hoyolabManagerMode');
    expect(main).toContain('transparent: true');
    expect(main).toContain('applyHoyolabCollapseVisuals');
    expect(main).toContain("view.setBackgroundColor(hidePage ? '#00000000' : S.HOYOLAB_VIEW_BACKGROUND)");
    expect(main).toContain("win.setBackgroundColor(hidePage ? '#00000000' : S.HOYOLAB_VIEW_BACKGROUND)");
    expect(main).toContain('if (S.hoyolabMapCollapsed) return;');
    expect(main).toContain('expandedFromState ?? context.current');
    expect(main).toContain('height: HOYOLAB_MAP_COLLAPSED_HEIGHT');
    expect(main).toContain('width: HOYOLAB_MAP_COLLAPSED_WIDTH');
    expect(main).toContain('collapsedShellBounds');
    expect(main).toContain('collapsedShellOffset');
    expect(main).toContain('const expanded = setHoyolabMapCollapsed(false, false)');
    expect(main).toContain('restoreCollapsedBoundsAfterFailure');
    expect(main).toContain("version === 21");
  });

  it('같은 페이지의 지도 브리지와 관리 어댑터가 핀/필터 이벤트 훅을 중복 설치하지 않는다', () => {
    const mapBridge = readFileSync(path.join(ROOT, 'electron', 'hoyolab', 'hoyolab-map.ts'), 'utf8')
      + '\n' + readTree(path.join(ROOT, 'electron', 'hoyolab', 'map', 'bridge'));
    const adapter = readFileSync(path.join(ROOT, 'hoyolab-page', 'manager-adapter.ts'), 'utf8');
    expect(mapBridge).toContain('__genshinOverlaySuppressPinWatch');
    expect(adapter).toContain('mapBridgePresent');
    expect(adapter).toContain('__genshinOverlayHoyolabManager');
  });

  it('지원 지도 목록을 좌표 오프셋에서 읽어 마커 번들과 지도 선택 카탈로그에 반영한다', () => {
    const focus = readFileSync(path.join(ROOT, 'electron', 'hoyolab', 'browser-focus.ts'), 'utf8');
    for (const line of ['36: [19788, 7567.5]', '37: [21749.5, 7363.5]', '40: [19996, 2077]']) expect(focus).toContain(line);
    expect(focus).toContain('HOYOLAB_MAP_IDS');
    const assetsLoad = readFileSync(path.join(ROOT, 'electron', 'data', 'assets-load.ts'), 'utf8');
    expect(assetsLoad).toContain('HOYOLAB_MAP_IDS');
    expect(assetsLoad).toMatch(/for\s*\(const mid of HOYOLAB_MAP_IDS\)/);
    expect(assetsLoad).not.toMatch(/\[2,\s*7,\s*9,\s*34\]/);
    const calibration = readFileSync(path.join(ROOT, 'electron', 'main', 'runtime', 'calibration', 'calibration-apply.ts'), 'utf8');
    expect(calibration).toContain('HOYOLAB_MAP_IDS');
    expect(calibration).toMatch(/for\s*\(const mid of HOYOLAB_MAP_IDS\)/);
    expect(calibration).not.toMatch(/\[2,\s*7,\s*9,\s*34\]/);
    const capture = readFileSync(path.join(ROOT, 'electron', 'main', 'ipc', 'ipc-handlers-capture.ts'), 'utf8');
    for (const line of ["{ id: 2, name: '티바트' }", "{ id: 36, name: '태고의 신성한 산' }", "{ id: 37, name: '공간의 신전' }", "{ id: 40, name: '서리달' }"]) {
      expect(capture).toContain(line);
    }
  });

  it('앱 마커 핀/언핀 변경은 같은 지도 창에 실시간으로 반영된다', () => {
    const mapPreload = readFileSync(path.join(ROOT, 'electron', 'hoyolab-map-preload.ts'), 'utf8');
    expect(main).toContain('applyMarkedChanges');
    expect(main).toContain('handleHoyolabPinChanged');
    expect(mapPreload).toContain('record_id');
    expect(readFileSync(path.join(ROOT, 'hoyolab-page', 'manager-adapter.ts'), 'utf8')).toContain('applyMarkedChanges');
  });

  it('지도 페이지에서 직접 핀/언핀하면 앱 즐겨찾기가 아니라 수집 상태를 즉시 갱신한다', () => {
    const pinSource = readFileSync(path.join(ROOT, 'electron', 'main', 'hoyolab', 'window', 'hoyolab-marked-input.ts'), 'utf8');
    const start = pinSource.indexOf('export function handleHoyolabPinChanged');
    const end = pinSource.indexOf('\nexport function ', start + 1);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const handler = pinSource.slice(start, end);
    expect(handler).toContain('persist.getCollected(mapId).has(pointId) === marked');
    expect(handler).toContain('persist.applyCollected(');
    expect(handler).not.toContain('pushUndo');
    expect(handler).toContain('persist.supersedePendingOps');
    expect(handler).not.toContain('applyFavorites');
    expect(handler).not.toContain('getFavorites');
    expect(handler).toContain('pushMarkers()');
  });

  it('HoYoLAB 지도 창은 시작 시 숨김 로딩하고 표시 방식 선택/캡처 시작으로 보여 준다', () => {
    expect(main).toContain('시작 시 지도 창 숨김 상태로 미리 로딩');
    expect(main).toContain('hoyolabMapExplicitlyOpen = false');
    expect(main).toContain('shouldShowHoyolabMapWindow');
    const control = readTree(path.join(ROOT, 'src', 'control'));
    expect(control).toContain('HoYoLAB 지도 창');
    expect(control).toContain("hoyolab_map:toggle");
    expect(control).not.toContain('>지도창 열기</button>');
  });

  it('게임 창이 최소화되면 HoYoLAB 오버레이 지도도 즉시 숨기고 복귀 시 표시 규칙을 다시 적용한다', () => {
    expect(main).toContain('S.gameWindowMinimized = false');
    expect(main).toContain('nextGameWindowMinimized(msg, {');
    expect(main).toContain("if (S.gameWindowMinimized !== wasGameMinimized)");
    expect(main).toContain('syncHoyolabMapVisibility();');
    // 표시 규칙을 계산하는 두 경로 모두 최소화 상태를 넘긴다.
    const guardedCalls = main.match(/shouldShowHoyolabMapWindow\(\{[\s\S]*?gameMinimized: S.gameWindowMinimized,[\s\S]*?\}\)/g) ?? [];
    expect(guardedCalls.length).toBeGreaterThanOrEqual(2);
  });

  it('로그인 확인은 지도/관리 창을 표시하지 않고 숨김 페이지에서 계정만 확인한다', () => {
    const handlers = readFileSync(path.join(ROOT, 'electron', 'main', 'ipc', 'ipc-handlers-hoyolab-map.ts'), 'utf8');
    const managerWindow = readFileSync(path.join(ROOT, 'electron', 'main', 'hoyolab', 'window', 'hoyolab-manager-window.ts'), 'utf8');
    expect(handlers).toContain('ensureHoyolabManagerReadyBackground()');
    expect(handlers).not.toContain('ensureHoyolabManagerReady()');
    expect(managerWindow).toContain('export async function ensureHoyolabManagerReadyBackground');
    expect(managerWindow).toContain('createHoyolabMapWindow(false)');
  });

  it('앱 시작 시 로그인되어 있지 않으면 오른쪽 아래 토스트로 안내하고 관리 창 열기 버튼을 제공한다', () => {
    const control = readTree(path.join(ROOT, 'src', 'control'));
    expect(control).toContain('data-login-toast');
    expect(control).toContain('HoYoLAB과 연동하려면 로그인이 필요합니다.');
    expect(control).toContain("'hoyolab_manager:open'");
    expect(control).toContain('HoYoLAB 지도창 열기');
    expect(control).toContain('더 이상 표시하지 않기');
    expect(control).toContain('right: 20');
    expect(control).toContain('bottom: 20');
  });
});
