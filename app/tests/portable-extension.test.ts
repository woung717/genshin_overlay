// 브라우저 확장 Native Host 등록: Windows HKCU / macOS NativeMessagingHosts를 고정한다.
// 자동 실행이 아니라 메뉴에서 호출되는 순수 함수이므로, 파일시스템과 reg.exe를 주입해 검증한다.
import { describe, expect, it } from 'vitest';
import path from 'node:path';
import os from 'node:os';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { DEFAULT_EXTENSION_ID, EXTENSION_PUBLIC_KEY } from '../electron/extension-id';
import {
  installNativeHost,
  MAC_NATIVE_HOST_DIRS,
  nativeHostLauncher,
  nativeHostManifest,
  WINDOWS_NATIVE_HOST_KEYS,
} from '../electron/portable-extension';

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'genshin-portable-ext-'));
  const appRoot = path.join(root, 'app');
  const userDataDir = path.join(root, 'user');
  const extensionDir = path.join(appRoot, 'extension');
  const hostScript = path.join(appRoot, 'resources', 'app', 'electron', 'native-host', 'host.mjs');
  mkdirSync(extensionDir, { recursive: true });
  mkdirSync(path.dirname(hostScript), { recursive: true });
  writeFileSync(path.join(extensionDir, 'manifest.json'), JSON.stringify({ key: EXTENSION_PUBLIC_KEY }));
  writeFileSync(hostScript, '// host\n');
  return { root, appRoot, userDataDir, extensionDir, hostScript, execPath: path.join(appRoot, 'Genshin Overlay.exe') };
}

describe('browser extension Native Host registration', () => {
  it('writes an Electron-as-Node launcher and a manifest for the fixed extension ID', () => {
    const f = fixture();
    try {
      const result = installNativeHost({
        platform: 'win32',
        appRoot: f.appRoot,
        userDataDir: f.userDataDir,
        execPath: f.execPath,
        hostScript: f.hostScript,
        extraExtensionIds: ['extraextensionid'],
      }, {run: () => ({ status: 0 })});
      expect(result.ok).toBe(true);
      expect(result.extensionId).toBe(DEFAULT_EXTENSION_ID);

      const launcher = readFileSync(path.join(f.userDataDir, 'nmh', 'launcher.cmd'), 'utf8');
      expect(launcher).toContain('ELECTRON_RUN_AS_NODE=1');
      // 앱 exe에 관리자 권한 실행 플래그가 있어도 호스트는 일반 권한으로 띄운다.
      expect(launcher).toContain('__COMPAT_LAYER=RunAsInvoker');
      expect(launcher).toContain(f.execPath);
      expect(launcher).toContain(f.hostScript);

      const manifest = JSON.parse(readFileSync(path.join(f.userDataDir, 'nmh', 'app.genshinoverlay.overlay.json'), 'utf8')) as {
        path: string;
        allowed_origins: string[];
      };
      expect(manifest.path).toBe(path.join(f.userDataDir, 'nmh', 'launcher.cmd'));
      expect(manifest.allowed_origins).toEqual([
        `chrome-extension://${DEFAULT_EXTENSION_ID}/`,
        'chrome-extension://extraextensionid/',
      ]);
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  it('registers Chrome, Edge, Chromium, and Brave under HKCU', () => {
    const f = fixture();
    try {
      const calls: string[][] = [];
      const result = installNativeHost({
        platform: 'win32',
        appRoot: f.appRoot,
        userDataDir: f.userDataDir,
        execPath: f.execPath,
        hostScript: f.hostScript,
      }, {run: (_file, args) => { calls.push(args); return { status: 0 }; }});
      expect(result.ok).toBe(true);
      expect(result.registered).toEqual(WINDOWS_NATIVE_HOST_KEYS);
      expect(WINDOWS_NATIVE_HOST_KEYS.some((key) => key.includes('Microsoft\\Edge'))).toBe(true);
      expect(calls.every((args) => args[0] === 'add' && args.includes('/f'))).toBe(true);
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  it('writes macOS Chrome/Edge manifests without invoking reg.exe', () => {
    const f = fixture();
    try {
      const home = path.join(f.root, 'home');
      const calls: string[] = [];
      const result = installNativeHost({
        platform: 'darwin',
        appRoot: f.appRoot,
        userDataDir: f.userDataDir,
        execPath: '/Applications/Genshin Overlay.app/Contents/MacOS/Genshin Overlay',
        hostScript: f.hostScript,
        homeDir: home,
      }, {run: (file) => { calls.push(file); return { status: 0 }; }});
      expect(result.ok).toBe(true);
      expect(calls).toEqual([]);
      for (const parts of MAC_NATIVE_HOST_DIRS) {
        const manifestPath = path.join(home, 'Library', 'Application Support', ...parts, 'app.genshinoverlay.overlay.json');
        const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { allowed_origins: string[] };
        expect(manifest.allowed_origins).toContain(`chrome-extension://${DEFAULT_EXTENSION_ID}/`);
      }
      const launcher = readFileSync(path.join(f.userDataDir, 'nmh', 'launcher.sh'), 'utf8');
      expect(launcher).toContain('ELECTRON_RUN_AS_NODE=1');
      expect(launcher).toContain('exec ');
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  it('succeeds when only some browsers register, recording the failures', () => {
    const f = fixture();
    try {
      const result = installNativeHost({
        platform: 'win32',
        appRoot: f.appRoot,
        userDataDir: f.userDataDir,
        execPath: f.execPath,
        hostScript: f.hostScript,
      }, {run: (_file, args) => args[1].includes('Microsoft\\Edge')
          ? { status: 1, stderr: 'access denied' }
          : { status: 0 }});
      expect(result.ok).toBe(true);
      expect(result.failures?.join(' ')).toContain('Microsoft\\Edge');
      expect(result.failures?.join(' ')).toContain('access denied');
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  it('fails clearly when the packaged extension folder or host script is missing', () => {
    const f = fixture();
    try {
      const missingExtension = installNativeHost({
        platform: 'win32',
        appRoot: path.join(f.root, 'empty'),
        userDataDir: f.userDataDir,
        execPath: f.execPath,
        hostScript: f.hostScript,
      }, {run: () => ({ status: 0 })});
      expect(missingExtension.ok).toBe(false);
      expect(missingExtension.error).toContain('확장 폴더');

      const missingHost = installNativeHost({
        platform: 'win32',
        appRoot: f.appRoot,
        userDataDir: f.userDataDir,
        execPath: f.execPath,
        hostScript: path.join(f.root, 'missing-host.mjs'),
      }, {run: () => ({ status: 0 })});
      expect(missingHost.ok).toBe(false);
      expect(missingHost.error).toContain('Native Host');
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  it('rejects unsupported platforms', () => {
    const result = installNativeHost({
      platform: 'freebsd',
      appRoot: '/app',
      userDataDir: '/user',
      execPath: '/app/app',
      hostScript: '/app/host.mjs',
    });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('지원하지 않는 OS');
  });

  it('builds deterministic launcher/manifest text', () => {
    const winLauncher = nativeHostLauncher('C:\\App\\Genshin Overlay.exe', 'C:\\App\\host.mjs', 'win32');
    expect(winLauncher).toContain('ELECTRON_RUN_AS_NODE=1');
    expect(winLauncher).toContain('@echo off');
    const macLauncher = nativeHostLauncher('/App/Genshin Overlay', '/App/host.mjs', 'darwin');
    expect(macLauncher).toContain('ELECTRON_RUN_AS_NODE=1');
    expect(macLauncher).toContain('#!/bin/sh');
    const manifest = JSON.parse(nativeHostManifest(['abcdef'], 'C:\\App\\launcher.cmd')) as {
      allowed_origins: string[];
      path: string;
      type: string;
    };
    expect(manifest.allowed_origins).toEqual(['chrome-extension://abcdef/']);
    expect(manifest.path).toBe('C:\\App\\launcher.cmd');
    expect(manifest.type).toBe('stdio');
  });
});
