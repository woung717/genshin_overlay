// 실제 Windows 창에 오버레이 활성화 헬퍼를 적용해 본다.
// spawnSync로 메인 스레드를 막으면 SetWindowLongPtr의 WM_STYLECHANGING 처리와
// 교착이 생기므로, 이 테스트는 비동기 경로가 제한 시간 안에 끝나는지 확인한다.
const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const { protectOverlayActivation, overlayWindowOptions } = require('../dist/main/overlay-window.js');

const root = path.resolve(__dirname, '..');
const limitMs = 20000;
const timer = setTimeout(() => {
  console.error(`overlay helper test: TIMEOUT after ${limitMs}ms`);
  app.exit(2);
}, limitMs);

app.whenReady().then(async () => {
  if (process.platform !== 'win32') {
    clearTimeout(timer);
    console.log('overlay helper test: Windows가 아니므로 건너뜁니다.');
    app.exit(0);
    return;
  }

  const window = new BrowserWindow(overlayWindowOptions(
    { x: 0, y: 0, width: 200, height: 100 },
    path.join(root, 'dist', 'main', 'preload.js'),
  ));
  const startedAt = Date.now();
  const result = await protectOverlayActivation(window, path.join(root, 'native'));
  const elapsedMs = Date.now() - startedAt;
  clearTimeout(timer);
  console.log(`overlay helper test: ${JSON.stringify({ ...result, elapsedMs })}`);
  window.destroy();
  app.exit(result.ok ? 0 : 1);
}).catch((err) => {
  clearTimeout(timer);
  console.error('overlay helper test failed:', err);
  app.exit(1);
});
