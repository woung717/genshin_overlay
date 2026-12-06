// 브라우저 확장 Native Host 실행 사슬을 실제 Windows에서 검증한다.
// Chrome이 하는 것과 같은 방식으로 launcher.cmd를 실행해
//   cmd → 앱 exe(ELECTRON_RUN_AS_NODE) → host.mjs → 앱 WebSocket 인증
// 까지 도달하는지 확인한다. 이때 앱 exe에 '관리자 권한으로 실행' 호환성 플래그
// (RUNASADMIN)를 미리 설정해도 사슬이 깨지지 않는지 함께 검증한다.
// 일반 사용자 PC에서 이 플래그가 있으면 런처의 __COMPAT_LAYER=RunAsInvoker가
// UAC 확인창 없이 일반 권한으로 실행하게 한다(플래그가 없으면 어차피 UAC가 없다).
const { app } = require('electron');
const { spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { WebSocketServer } = require('ws');
const { installNativeHost } = require('../dist/main/portable-extension.js');

const root = path.resolve(__dirname, '..');
const hostScript = path.join(root, 'electron', 'native-host', 'host.mjs');
const extensionDir = path.join(root, 'extension');
const limitMs = 45000;
const LAYERS_KEY = 'HKCU\\Software\\Microsoft\\Windows NT\\CurrentVersion\\AppCompatFlags\\Layers';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const timer = setTimeout(() => {
  console.error(`nmh launcher test: TIMEOUT after ${limitMs}ms`);
  app.exit(2);
}, limitMs);

function extensionIdFromKey(publicKey) {
  const digest = crypto.createHash('sha256').update(Buffer.from(publicKey, 'base64')).digest('hex').slice(0, 32);
  return [...digest].map((digit) => String.fromCharCode(97 + Number.parseInt(digit, 16))).join('');
}

app.whenReady().then(async () => {
  if (process.platform !== 'win32') {
    clearTimeout(timer);
    console.log('nmh launcher test: Windows가 아니므로 건너뜁니다.');
    app.exit(0);
    return;
  }

  const startedAt = Date.now();
  let layersSet = false;
  let cfgPath = '';
  let launcherPath = '';
  let host = null;
  let wss = null;
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(extensionDir, 'manifest.json'), 'utf8'));
    const extensionId = extensionIdFromKey(manifest.key);

    // 앱 스텁: NMH host가 연결하면 auth 프레임을 받는다.
    const received = [];
    wss = await new Promise((resolve, reject) => {
      const server = new WebSocketServer({ host: '127.0.0.1', port: 0 }, () => {
        server.on('connection', (socket) => {
          socket.on('message', (raw) => {
            let msg;
            try { msg = JSON.parse(String(raw)); } catch { return; }
            received.push(msg);
          });
          socket.send(JSON.stringify({ auth_ok: true }));
        });
        resolve(server);
      });
      server.on('error', reject);
    });
    const port = wss.address().port;

    // 실제 설치 경로와 같은 방식으로 launcher.cmd + manifest를 만든다.
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nmh-launcher-'));
    const result = installNativeHost({
      platform: 'win32',
      appRoot: root,
      userDataDir,
      execPath: process.execPath,
      hostScript,
      extensionDir,
    });
    if (!result.ok) throw new Error(`installNativeHost 실패: ${result.error ?? result.failures}`);
    launcherPath = result.launcherPath;

    // 런처가 UAC 회피 계층을 강제하는지 먼저 확인한다(내용 검증).
    const launcherText = fs.readFileSync(launcherPath, 'utf8');
    if (!launcherText.includes('__COMPAT_LAYER=RunAsInvoker')) {
      throw new Error('launcher.cmd에 __COMPAT_LAYER=RunAsInvoker가 없습니다.');
    }

    // 앱 exe에 관리자 권한 실행 플래그를 강제로 설정해도 사슬이 유지되는지 본다.
    const regAdd = spawnSync('reg.exe', ['add', LAYERS_KEY, '/v', process.execPath, '/t', 'REG_SZ', '/d', 'RUNASADMIN', '/f'], { encoding: 'utf8', windowsHide: true });
    layersSet = regAdd.status === 0;
    if (!layersSet) throw new Error(`RUNASADMIN 플래그 등록 실패: ${regAdd.stderr ?? regAdd.status}`);

    // host.mjs가 읽을 접속 설정(앱이 실행 중이라면 실제로 쓰는 파일과 같은 형식).
    cfgPath = path.join(userDataDir, 'native-host-config.json');
    const token = 'launcher-test-token';
    fs.writeFileSync(cfgPath, JSON.stringify({ token, ws_url: `ws://127.0.0.1:${port}`, allowed_extension_ids: [extensionId] }));

    // Chrome처럼 origin 인자를 붙여 launcher.cmd를 실행한다.
    host = spawn('cmd.exe', ['/d', '/c', launcherPath, `chrome-extension://${extensionId}/window.html`], {
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
      env: { ...process.env, GENSHIN_OVERLAY_NM_CONFIG: cfgPath },
    });
    let stderr = '';
    host.stderr.on('data', (data) => { stderr = (stderr + String(data)).slice(-600); });

    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      const authed = received.find((m) => m && m.auth === token && m.host === true && m.extension_id === extensionId);
      if (authed) {
        console.log(`nmh launcher test: ${JSON.stringify({ ok: true, elapsedMs: Date.now() - startedAt, layersSet, auth: true })}`);
        break;
      }
      if (host.exitCode !== null) throw new Error(`호스트가 인증 전에 종료됨 (code=${host.exitCode}) ${stderr}`);
      await sleep(150);
    }
    const authedFinal = received.find((m) => m && m.auth === token && m.host === true);
    if (!authedFinal) throw new Error(`auth 프레임을 받지 못함 ${stderr}`);

    clearTimeout(timer);
    app.exit(0);
  } catch (error) {
    console.error(`nmh launcher test: FAIL ${String(error)}`);
    clearTimeout(timer);
    app.exit(1);
  } finally {
    try { host?.kill(); } catch { /* noop */ }
    try { wss?.close(); } catch { /* noop */ }
    if (layersSet) {
      try { spawnSync('reg.exe', ['delete', LAYERS_KEY, '/v', process.execPath, '/f'], { windowsHide: true }); } catch { /* noop */ }
    }
  }
}).catch((error) => {
  console.error(`nmh launcher test: FAIL ${String(error)}`);
  clearTimeout(timer);
  app.exit(1);
});
