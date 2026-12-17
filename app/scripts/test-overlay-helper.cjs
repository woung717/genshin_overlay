// 실제 Windows 창에 오버레이 활성화/클릭 통과 헬퍼를 적용해 본다.
// 1) async 헬퍼가 제한 시간 안에 끝나는지
// 2) setIgnoreMouseEvents가 WS_EX_TRANSPARENT를 실제로 켜고 끄는지
// 3) transparent 창의 빈 픽셀도 WindowFromPoint 히트테스트에 잡히는지(alpha 1 배경)
const { app, BrowserWindow, screen } = require('electron');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { protectOverlayActivation, overlayWindowOptions } = require('../dist/main/capture/overlay-window.js');
const { windowsHwnd } = require('../dist/main/capture/overlay-windows.js');

const root = path.resolve(__dirname, '..');
const helper = path.join(root, 'native', 'overlay-windows.exe');
const limitMs = 30000;
const WS_EX_TRANSPARENT = 0x20;
const WS_EX_TOOLWINDOW = 0x80;
const WS_EX_NOACTIVATE = 0x08000000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const timer = setTimeout(() => {
  console.error(`overlay helper test: TIMEOUT after ${limitMs}ms`);
  app.exit(2);
}, limitMs);

function queryStyle(hwnd) {
  return Number(execFileSync(helper, ['-Hwnd', hwnd.toString(), '-QueryStyle'], { encoding: 'utf8', windowsHide: true }).trim());
}

function hitTest(x, y) {
  const text = execFileSync(helper, ['-HitTest', String(x), String(y)], { encoding: 'utf8', windowsHide: true }).trim();
  const values = Object.fromEntries(text.split(';').map((part) => {
    const [key, value] = part.split('=');
    return [key, Number(value)];
  }));
  return {hit: values.hit ?? 0, root: values.root ?? 0, pid: values.pid ?? 0, raw: text};
}

function assert(ok, message, details) {
  if (!ok) throw new Error(`${message} ${JSON.stringify(details)}`);
}

app.whenReady().then(async () => {
  if (process.platform !== 'win32') {
    clearTimeout(timer);
    console.log('overlay helper test: Windows가 아니므로 건너뜁니다.');
    app.exit(0);
    return;
  }

  const bounds = { x: 80, y: 80, width: 360, height: 240 };
  const window = new BrowserWindow(overlayWindowOptions(bounds, path.join(root, 'dist', 'main', 'preload.js')));
  window.setAlwaysOnTop(true, 'screen-saver');
  await window.loadURL('data:text/html,' + encodeURIComponent(
    '<html><head><style>html,body{margin:0;background:transparent}</style></head><body>' +
    // Windows DWM은 alpha 0 픽셀을 클릭 통과시킨다. 실제 오버레이도 receiving 동안
    // 이와 같은 1/255 근투명 바탕을 깔아 OS 히트테스트 대상이 되게 한다.
    '<div id="backdrop" style="position:fixed;inset:0;background:rgba(0,0,0,0.004);pointer-events:none"></div>' +
    '<div id="marker" style="position:absolute;left:40px;top:40px;width:80px;height:60px;background:#e5efeb"></div>' +
    '<script>window.__clicks=0;document.addEventListener("mousedown",function(){window.__clicks++})</script>' +
    '</body></html>',
  ));
  window.showInactive();
  await sleep(350);

  const hwnd = windowsHwnd(window.getNativeWindowHandle());
  assert(hwnd !== null, 'HWND를 읽지 못했습니다.', {});
  const hwndNumber = Number(hwnd);

  const dipCenter = { x: bounds.x + Math.round(bounds.width / 2), y: bounds.y + Math.round(bounds.height / 2) };
  const dipMarker = { x: bounds.x + 80, y: bounds.y + 70 };
  const center = screen.dipToScreenPoint(dipCenter);
  const marker = screen.dipToScreenPoint(dipMarker);

  // 헬퍼 적용 전: Electron의 focusable:false(WS_EX_NOACTIVATE)만으로
  // 클릭이 DOM에 도달하고 창이 활성화되지 않는지 확인한다(fail-open 근거).
  const bareStyle = queryStyle(hwndNumber);
  assert((bareStyle & WS_EX_NOACTIVATE) !== 0, '헬퍼 없이 WS_EX_NOACTIVATE가 없습니다.', { bareStyle });
  window.setIgnoreMouseEvents(false, { forward: false });
  await sleep(80);
  execFileSync(helper, ['-Click', String(marker.x), String(marker.y)], { encoding: 'utf8', windowsHide: true });
  await sleep(250);
  const bareClicks = Number(await window.webContents.executeJavaScript('window.__clicks || 0'));
  assert(bareClicks === 1, '헬퍼 없이 OS 클릭이 오버레이 DOM에 도달하지 않았습니다.', { bareClicks });
  assert(!window.isFocused(), '헬퍼 없이도 오버레이 클릭이 창을 활성화했습니다.', { focused: window.isFocused() });
  await window.webContents.executeJavaScript('window.__clicks = 0');

  const startedAt = Date.now();
  const result = await protectOverlayActivation(window, path.join(root, 'native'));
  const elapsedMs = Date.now() - startedAt;

  const protectedStyle = queryStyle(hwndNumber);
  assert((protectedStyle & WS_EX_NOACTIVATE) !== 0, 'WS_EX_NOACTIVATE가 없습니다.', { protectedStyle });
  assert((protectedStyle & WS_EX_TOOLWINDOW) !== 0, 'WS_EX_TOOLWINDOW가 없습니다.', { protectedStyle });

  window.setIgnoreMouseEvents(true, { forward: false });
  await sleep(80);
  const ignoredStyle = queryStyle(hwndNumber);
  const ignoredHit = hitTest(center.x, center.y);
  assert((ignoredStyle & WS_EX_TRANSPARENT) !== 0, '클릭 통과 비트가 켜지지 않았습니다.', { ignoredStyle });
  assert(ignoredHit.root !== hwndNumber && ignoredHit.pid !== process.pid,
    '클릭 통과 중인데 같은 프로세스 창이 히트테스트에 잡힙니다.', { ignoredHit: ignoredHit.raw, hwnd: hwndNumber, pid: process.pid });

  window.setIgnoreMouseEvents(false, { forward: false });
  await sleep(80);
  const armedStyle = queryStyle(hwndNumber);
  const armedCenterHit = hitTest(center.x, center.y);
  const armedMarkerHit = hitTest(marker.x, marker.y);
  assert((armedStyle & WS_EX_TRANSPARENT) === 0, '클릭 수신으로 전환해도 통과 비트가 남아 있습니다.', { armedStyle });
  assert(armedCenterHit.root === hwndNumber, '빈 픽셀의 OS 히트테스트 root가 오버레이 창이 아닙니다.', { armedCenterHit: armedCenterHit.raw, hwnd: hwndNumber });
  assert(armedMarkerHit.root === hwndNumber, '마커 픽셀의 OS 히트테스트 root가 오버레이 창이 아닙니다.', { armedMarkerHit: armedMarkerHit.raw, hwnd: hwndNumber });

  // 실제 OS 클릭이 오버레이 DOM까지 도달하고, 창을 활성화하지 않는지 확인한다.
  execFileSync(helper, ['-Click', String(marker.x), String(marker.y)], { encoding: 'utf8', windowsHide: true });
  await sleep(250);
  const clicks = Number(await window.webContents.executeJavaScript('window.__clicks || 0'));
  assert(clicks === 1, 'OS 클릭이 오버레이 DOM에 도달하지 않았습니다.', { clicks });
  assert(!window.isFocused(), '오버레이 클릭이 창을 활성화했습니다.', { focused: window.isFocused() });

  clearTimeout(timer);
  console.log(`overlay helper test: ${JSON.stringify({
    ...result,
    elapsedMs,
    style: {bareStyle, protectedStyle, ignoredStyle, armedStyle},
    hit: {ignored: ignoredHit.raw, center: armedCenterHit.raw, marker: armedMarkerHit.raw},
    clicks: {bare: bareClicks, protected: clicks},
    focused: window.isFocused(),
  })}`);
  window.destroy();
  app.exit(result.ok ? 0 : 1);
}).catch((err) => {
  clearTimeout(timer);
  console.error('overlay helper test failed:', err);
  app.exit(1);
});
