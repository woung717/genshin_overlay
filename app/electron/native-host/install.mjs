// Chrome/Edge Native Messaging Host 등록.
// - 고정 확장 key(extension/manifest.json)에서 Chrome과 동일한 확장 ID를 계산한다.
// - 브라우저가 직접 실행할 수 있는 절대경로 launcher를 만든다(Node 실행 인자를 넣을 수 없기 때문).
// - macOS/Linux는 NativeMessagingHosts 디렉터리에 manifest를 쓰고, Windows는 HKCU 레지스트리에 등록한다.
import { mkdirSync, writeFileSync, existsSync, readFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';

const APP_ROOT = join(import.meta.dirname, '..', '..');
const HOST_SCRIPT = join(APP_ROOT, 'electron', 'native-host', 'host.mjs');
const HOST_NAME = 'app.genshinoverlay.overlay';
const USER_DIR = process.env.GENSHIN_OVERLAY_USER_DATA || join(homedir(), '.genshin-overlay');
const NMH_DIR = join(USER_DIR, 'nmh');
const MANIFEST = join(NMH_DIR, `${HOST_NAME}.json`);

function extensionIdFromKey(key) {
  const digest = crypto.createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32);
  return [...digest].map((digit) => String.fromCharCode(97 + parseInt(digit, 16))).join('');
}

function main() {
  if (!existsSync(HOST_SCRIPT)) throw new Error(`host.mjs 없음: ${HOST_SCRIPT}`);
  const extensionManifestPath = join(APP_ROOT, 'extension', 'manifest.json');
  const extensionManifest = JSON.parse(readFileSync(extensionManifestPath, 'utf8'));
  const envIds = process.env.GENSHIN_OVERLAY_EXT_IDS?.split(',').map((id) => id.trim()).filter(Boolean) ?? [];
  const extensionId = envIds[0] || (extensionManifest.key ? extensionIdFromKey(extensionManifest.key) : '');
  if (!extensionId) throw new Error('확장 key가 없습니다. extension/manifest.json에 key를 넣거나 GENSHIN_OVERLAY_EXT_IDS를 지정해 주세요.');
  const allowedOrigins = (envIds.length ? envIds : [extensionId]).map((id) => `chrome-extension://${id}/`);

  mkdirSync(NMH_DIR, { recursive: true });
  let launcher;
  if (process.platform === 'win32') {
    launcher = join(NMH_DIR, 'launcher.cmd');
    writeFileSync(launcher, `@echo off\r\n"${process.execPath}" "${HOST_SCRIPT}" %*\r\n`, { mode: 0o700 });
  } else {
    launcher = join(NMH_DIR, 'launcher.sh');
    writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${HOST_SCRIPT}" "$@"\n`, { mode: 0o700 });
    chmodSync(launcher, 0o700);
  }

  const manifest = {
    name: HOST_NAME,
    description: 'Genshin Overlay native host',
    path: launcher,
    type: 'stdio',
    allowed_origins: allowedOrigins,
  };
  const json = JSON.stringify(manifest, null, 2);
  writeFileSync(MANIFEST, json, { mode: 0o600 });
  chmodSync(MANIFEST, 0o600);

  const written = [];
  if (process.platform === 'darwin') {
    const bases = [
      'Google/Chrome/NativeMessagingHosts',
      'Microsoft Edge/NativeMessagingHosts',
      'Chromium/NativeMessagingHosts',
      'BraveSoftware/Brave-Browser/NativeMessagingHosts',
    ];
    for (const rel of bases) {
      const dir = join(homedir(), 'Library', 'Application Support', rel);
      mkdirSync(dir, { recursive: true });
      const target = join(dir, `${HOST_NAME}.json`);
      writeFileSync(target, json, { mode: 0o600 });
      written.push(target);
    }
  } else if (process.platform === 'linux') {
    for (const rel of ['google-chrome/NativeMessagingHosts', 'microsoft-edge/NativeMessagingHosts', 'chromium/NativeMessagingHosts']) {
      const dir = join(homedir(), '.config', rel);
      mkdirSync(dir, { recursive: true });
      const target = join(dir, `${HOST_NAME}.json`);
      writeFileSync(target, json, { mode: 0o600 });
      written.push(target);
    }
  } else if (process.platform === 'win32') {
    for (const key of [
      `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${HOST_NAME}`,
      `HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\${HOST_NAME}`,
    ]) {
      const result = spawnSync('reg.exe', ['add', key, '/ve', '/t', 'REG_SZ', '/d', MANIFEST, '/f'], { encoding: 'utf8' });
      if (result.status === 0) written.push(key);
      else process.stderr.write(`[ext:install] 레지스트리 등록 실패 ${key}: ${result.stderr ?? ''}\n`);
    }
  }

  console.log(`extension ID: ${extensionId}`);
  console.log(`native host manifest: ${MANIFEST}`);
  console.log(`launcher: ${launcher}`);
  for (const target of written) console.log(`registered: ${target}`);
  console.log('Chrome/Edge에서 dist-extension을 unpacked 확장으로 로드한 뒤 지도 탭을 새로고침하세요.');
}

try {
  main();
} catch (error) {
  console.error(`[ext:install] ${error?.stack ?? error}`);
  process.exit(1);
}
