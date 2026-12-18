// 트레이 아이콘 생성/메뉴/클릭 모드 전환.
import path from 'node:path';
import { app, nativeImage, Tray, Menu } from 'electron';
import { log } from '../../../data/db';
import { showControlWindow } from '../app-windows';
import { openHoyolabManagerWindow, setHoyolabMapEnabled } from '../../hoyolab/window/hoyolab-map-window';
import { hoyolabMapVisible } from '../../hoyolab/window/hoyolab-map-flags';
import { broadcastInputState, updateInput } from '../../overlay/overlay-input';
import { setTrayMenuRefreshHandler } from './tray-refresh';
import { logFailure } from '../../../support/errorhandler';
import { S } from '../../../main-state';

function createTrayImage(): Electron.NativeImage {
  const iconPath = path.join(S.APP_ROOT, 'assets', 'tray.png');
  const img = nativeImage.createFromPath(iconPath);
  if (img.isEmpty()) throw new Error(`트레이 아이콘을 읽지 못했습니다: ${iconPath}`);
  // macOS 메뉴 막대에서는 템플릿 이미지로 표시해야 다크/라이트 모드에서 모두 보인다.
  if (process.platform === 'darwin') img.setTemplateImage(true);
  return img;
}

function openSettingsFromTray(): void {
  log(S.db, 'info', 'tray', '트레이 클릭 → 설정 창 열기');
  showControlWindow();
}

function bindTrayEvents(tray: Tray): void {
  if (process.platform === 'darwin') {
    // macOS에서 setContextMenu를 지정하면 왼쪽 클릭도 메뉴를 열어 버린다.
    // 왼쪽 클릭은 창 열기, 오른쪽 클릭은 메뉴로 분리한다.
    tray.on('click', openSettingsFromTray);
    tray.on('right-click', () => { tray.popUpContextMenu(Menu.buildFromTemplate(buildTrayMenuTemplate())); });
    return;
  }
  tray.setContextMenu(Menu.buildFromTemplate(S.trayMenuTemplate));
  tray.on('click', openSettingsFromTray);
}

export function createTray(): void {
  try {
    const img = createTrayImage();
    S.tray = new Tray(img);
    S.tray.setToolTip('Genshin Overlay — 클릭하여 설정 열기');
    S.trayMenuTemplate = buildTrayMenuTemplate();
    setTrayMenuRefreshHandler(refreshTrayMenu);
    bindTrayEvents(S.tray);
  } catch (error) {
    logFailure(S.db, 'warn', 'tray', '트레이 생성 실패', error);
  }
}

function trayOpenSettings(): void {
  log(S.db, 'info', 'tray', '메뉴에서 설정 창 열기');
  showControlWindow();
}

function trayToggleClickMode(): void {
  setClickMode(!S.clickMode, '트레이 메뉴');
}

function trayToggleHoyolabMap(): void {
  setHoyolabMapEnabled(!hoyolabMapVisible(), '트레이 메뉴');
}

function trayOpenHoyolabManager(): void {
  openHoyolabManagerWindow(true);
}

function trayPingEngine(): void {
  S.engineHandleRef?.client.ping();
}

function trayQuitApp(): void {
  app.quit();
}

/** 클릭 모드 표시를 포함한 트레이 메뉴 템플릿(전환 시 갱신해 재설정한다). */
export function buildTrayMenuTemplate(): Electron.MenuItemConstructorOptions[] {
  return [
    { label: '설정 창 열기', click: trayOpenSettings },
    { label: `클릭 모드 (${S.clickMode ? '켜짐' : '꺼짐'})`, click: trayToggleClickMode },
    { label: `HoYoLAB 지도 창 ${hoyolabMapVisible() ? '숨기기' : '열기'}`, click: trayToggleHoyolabMap },
    { label: 'HoYoLAB 관리 창 열기…', click: trayOpenHoyolabManager },
    { type: 'separator' },
    { label: '엔진 핑 테스트', click: trayPingEngine },
    { type: 'separator' },
    { label: '종료', click: trayQuitApp },
  ];
}

/** 클릭 모드 전환 후 트레이 메뉴 라벨을 갱신한다. */
export function refreshTrayMenu(): void {
  if (!S.tray || process.platform === 'darwin') return;
  try { S.tray.setContextMenu(Menu.buildFromTemplate(buildTrayMenuTemplate())); } catch { /* noop */ }
}

/** 클릭 모드 전환(설정 창 버튼·트레이 메뉴). 조합키 감지가 안 되는 환경의 대체 입력 경로. */
export function setClickMode(enabled: boolean, source: string): { ok: boolean; clickMode: boolean } {
  const next = enabled === true;
  if (next !== S.clickMode) {
    S.clickMode = next;
    S.persist.setSetting('input.click_mode', next);
    S.gestureTracker.invalidate('클릭 모드 변경');
    log(S.db, 'info', 'input', `클릭 모드 ${next ? '켜짐' : '꺼짐'} (${source})${next ? ' — 조합키 없이 마커·패널 위에서 클릭이 동작합니다' : ''}`);
    refreshTrayMenu();
  }
  updateInput();
  broadcastInputState(true);
  return { ok: true, clickMode: next };
}


