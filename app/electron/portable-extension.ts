// 브라우저 확장 Native Messaging Host 등록 (Chrome / Edge / Chromium / Brave).
// - 패키징 Windows: zip에 포함된 unpacked extension 폴더(extension/)와 앱 exe를 사용한다.
// - 개발 실행: app/dist-extension 과 Electron 실행 파일을 사용한다.
// - macOS: ~/Library/Application Support/<브라우저>/NativeMessagingHosts 에 manifest를 쓴다.
// - Windows: HKCU\Software\<브라우저>\NativeMessagingHosts 레지스트리에 등록한다.
// 확장 자체는 브라우저 보안 정책상 자동 설치할 수 없으므로, 이 모듈은 Native Host만
// 등록하고 사용자가 chrome://extensions / edge://extensions에서 폴더를 직접 로드한다.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { extensionIdFromPublicKey } from './extension-id';

export const NATIVE_HOST_NAME = 'app.genshinoverlay.overlay';

/** HKCU paths for Chromium-based browsers that support Chrome native messaging. */
export const WINDOWS_NATIVE_HOST_KEYS = [
  `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${NATIVE_HOST_NAME}`,
  `HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\${NATIVE_HOST_NAME}`,
  `HKCU\\Software\\Chromium\\NativeMessagingHosts\\${NATIVE_HOST_NAME}`,
  `HKCU\\Software\\BraveSoftware\\Brave-Browser\\NativeMessagingHosts\\${NATIVE_HOST_NAME}`,
];

/** Browser profile-relative manifest folders, matching electron/native-host/install.mjs. */
export const MAC_NATIVE_HOST_DIRS: string[][] = [
  ['Google', 'Chrome', 'NativeMessagingHosts'],
  ['Microsoft Edge', 'NativeMessagingHosts'],
  ['Chromium', 'NativeMessagingHosts'],
  ['BraveSoftware', 'Brave-Browser', 'NativeMessagingHosts'],
];

export const LINUX_NATIVE_HOST_DIRS: string[][] = [
  ['google-chrome', 'NativeMessagingHosts'],
  ['microsoft-edge', 'NativeMessagingHosts'],
  ['chromium', 'NativeMessagingHosts'],
];

export interface NativeHostOptions {
  platform: NodeJS.Platform;
  /** Folder containing the app executable and the unpacked `extension/` folder. */
  appRoot: string;
  /** ~/.genshin-overlay (same path the app uses for native-host-config.json). */
  userDataDir: string;
  /** App executable. The launcher sets ELECTRON_RUN_AS_NODE=1 before running host.mjs. */
  execPath: string;
  /** app/electron/native-host/host.mjs */
  hostScript: string;
  /** Defaults to appRoot/extension. Dev passes app/dist-extension. */
  extensionDir?: string;
  /** Defaults to os.homedir(); injectable for tests. */
  homeDir?: string;
  /** Optional extra extension IDs from GENSHIN_OVERLAY_EXT_IDS. */
  extraExtensionIds?: string[];
}

export interface NativeHostDeps {
  exists?(file: string): boolean;
  readFile?(file: string): string;
  mkdir?(dir: string): void;
  writeFile?(file: string, data: string, options?: { mode?: number }): void;
  run?(file: string, args: string[]): { status: number | null; error?: { message?: string }; stderr?: unknown };
}

export interface NativeHostResult {
  ok: boolean;
  platform?: NodeJS.Platform;
  extensionId?: string;
  extensionDir?: string;
  launcherPath?: string;
  manifestPath?: string;
  registered?: string[];
  failures?: string[];
  error?: string;
}

/** Chrome/Edge spawn the launcher; Electron must run as Node for host.mjs. */
export function nativeHostLauncher(execPath: string, hostScript: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') {
    return [
      '@echo off',
      'set "ELECTRON_RUN_AS_NODE=1"',
      // 앱 exe에 '관리자 권한으로 실행' 호환성 플래그가 있으면 Chrome이 호스트를 띄울 때
      // UAC 확인이 떠 연결이 반복 실패한다. 호스트는 확장(일반 권한)이 실행하므로
      // RunAsInvoker 계층을 강제해 exe 플래그와 무관하게 일반 권한으로 띄운다.
      'set "__COMPAT_LAYER=RunAsInvoker"',
      `"${execPath}" "${hostScript}" %*`,
      '',
    ].join('\r\n');
  }
  return [
    '#!/bin/sh',
    'export ELECTRON_RUN_AS_NODE=1',
    `exec "${execPath}" "${hostScript}" "$@"`,
    '',
  ].join('\n');
}

export function nativeHostManifest(extensionIds: string[], launcherPath: string): string {
  return JSON.stringify(
    {
      name: NATIVE_HOST_NAME,
      description: 'Genshin Overlay native host',
      path: launcherPath,
      type: 'stdio',
      allowed_origins: extensionIds.map((id) => `chrome-extension://${id}/`),
    },
    null,
    2,
  );
}

function errorText(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (value instanceof Uint8Array) return Buffer.from(value).toString('utf8').trim();
  return '';
}

/**
 * Writes the native-host launcher/manifest and registers the host with every
 * supported Chromium browser. Idempotent: call it from the explicit install
 * menu so moving the portable folder repairs stale registry paths.
 */
export function installNativeHost(
  opts: NativeHostOptions,
  deps: NativeHostDeps = {},
): NativeHostResult {
  const platform = opts.platform;
  if (platform !== 'win32' && platform !== 'darwin' && platform !== 'linux') {
    return { ok: false, platform, error: `지원하지 않는 OS: ${platform}` };
  }

  const exists = deps.exists ?? ((file: string) => existsSync(file));
  const readFile = deps.readFile ?? ((file: string) => readFileSync(file, 'utf8'));
  const mkdir = deps.mkdir ?? ((dir: string) => mkdirSync(dir, { recursive: true }));
  const writeFile = deps.writeFile ?? ((file: string, data: string, options?: { mode?: number }) => writeFileSync(file, data, options));
  const run = deps.run ?? ((file: string, args: string[]) => spawnSync(file, args, { windowsHide: true, encoding: 'utf8' }));

  const extensionDir = opts.extensionDir ?? path.join(opts.appRoot, 'extension');
  const extensionManifest = path.join(extensionDir, 'manifest.json');
  if (!exists(extensionManifest)) {
    return { ok: false, platform, extensionDir, error: `확장 폴더를 찾을 수 없습니다: ${extensionManifest}` };
  }
  if (!exists(opts.hostScript)) {
    return { ok: false, platform, extensionDir, error: `Native Host 스크립트를 찾을 수 없습니다: ${opts.hostScript}` };
  }

  let extensionId: string;
  try {
    const manifest = JSON.parse(readFile(extensionManifest)) as { key?: unknown };
    if (typeof manifest.key !== 'string' || !manifest.key) throw new Error('manifest.key 없음');
    extensionId = extensionIdFromPublicKey(manifest.key);
  } catch (e) {
    return { ok: false, platform, extensionDir, error: `확장 manifest를 읽지 못했습니다: ${e instanceof Error ? e.message : String(e)}` };
  }

  const ids = [...new Set([extensionId, ...(opts.extraExtensionIds ?? [])].filter(Boolean))];
  const nmhDir = path.join(opts.userDataDir, 'nmh');
  const launcherPath = path.join(nmhDir, platform === 'win32' ? 'launcher.cmd' : 'launcher.sh');
  const manifestPath = path.join(nmhDir, `${NATIVE_HOST_NAME}.json`);
  const manifestText = nativeHostManifest(ids, launcherPath);

  try {
    mkdir(nmhDir);
    writeFile(launcherPath, nativeHostLauncher(opts.execPath, opts.hostScript, platform), { mode: 0o700 });
    writeFile(manifestPath, manifestText, { mode: 0o600 });
  } catch (e) {
    return { ok: false, platform, extensionDir, error: `Native Host 파일을 쓰지 못했습니다: ${e instanceof Error ? e.message : String(e)}` };
  }

  const registered: string[] = [];
  const failures: string[] = [];
  if (platform === 'win32') {
    for (const key of WINDOWS_NATIVE_HOST_KEYS) {
      try {
        const result = run('reg.exe', ['add', key, '/ve', '/t', 'REG_SZ', '/d', manifestPath, '/f']);
        if (result.status === 0) {
          registered.push(key);
        } else {
          const detail = errorText(result.stderr) || result.error?.message || `exit ${result.status ?? 'unknown'}`;
          failures.push(`${key}: ${detail}`);
        }
      } catch (e) {
        failures.push(`${key}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  } else {
    const home = opts.homeDir ?? os.homedir();
    const dirs = platform === 'darwin' ? MAC_NATIVE_HOST_DIRS : LINUX_NATIVE_HOST_DIRS;
    for (const parts of dirs) {
      const dir = platform === 'darwin'
        ? path.join(home, 'Library', 'Application Support', ...parts)
        : path.join(home, '.config', ...parts);
      const target = path.join(dir, `${NATIVE_HOST_NAME}.json`);
      try {
        mkdir(dir);
        writeFile(target, manifestText, { mode: 0o600 });
        registered.push(target);
      } catch (e) {
        failures.push(`${target}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }

  if (!registered.length) {
    return {
      ok: false, platform, extensionId, extensionDir, launcherPath, manifestPath,
      registered, failures,
      error: failures.join('; ') || 'Native Host를 등록하지 못했습니다.',
    };
  }
  return {
    ok: true, platform, extensionId, extensionDir, launcherPath, manifestPath,
    registered,
    failures: failures.length ? failures : undefined,
  };
}
