// Windows 포터블 zip이 실제로 실행 가능한 구성인지 고정한다.
// - asar 밖의 engine 파일을 번들 Python이 실행할 수 있어야 한다.
// - ws는 메인 프로세스가 런타임에 require하므로 production dependency여야 한다.
// - CI는 embeddable Python 런타임을 먼저 만들고 zip을 업로드해야 한다.
import { describe, expect, it } from 'vitest';
import path from 'node:path';
import os from 'node:os';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { findVenvPython } from '../../electron/support/engine-launcher';

const ROOT = path.resolve(__dirname, '..', '..');
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), 'utf8');

const pkg = JSON.parse(read('package.json')) as {
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  scripts: Record<string, string>;
  build: {
    asar?: boolean;
    files: string[];
    extraResources: Array<{ from: string; to: string; filter?: string[] }>;
    win: {
      target: Array<{ target: string; arch: string[] }>;
      extraResources: Array<{ from: string; to: string }>;
      extraFiles: Array<{ from: string; to: string }>;
      icon: string;
    };
  };
};

describe('Windows portable packaging', () => {
  it('disables asar so the bundled Python can execute engine files', () => {
    expect(pkg.build.asar).toBe(false);
  });

  it('builds a Windows x64 zip with game-data and runtime as extraResources', () => {
    expect(pkg.build.win.target).toEqual([{ target: 'zip', arch: ['x64'] }]);
    const gameData = pkg.build.extraResources.find((item) => item.from === 'game-data' && item.to === 'game-data');
    expect(gameData).toBeTruthy();
    expect(gameData?.filter).toContain('!teyvat_full_map.png');
    expect(pkg.build.win.extraResources).toContainEqual({ from: 'runtime', to: 'runtime' });
    expect(pkg.build.win.extraFiles).toBeUndefined();
    expect(pkg.build.files).toContain('!runtime/**');
    // Vite copies public/ into dist/renderer, so shipping public/ again is waste.
    expect(pkg.build.files).toContain('!public/**');
    // fixtures/teyvat_full_map.png are only used by the dev fixture selftest.
    expect(pkg.build.files).not.toContain('fixtures/**');
  });

  it('keeps ws in production dependencies because the main process requires it', () => {
    expect(pkg.dependencies.ws).toBeTruthy();
    expect(pkg.devDependencies.ws).toBeUndefined();
  });

  it('prepares the app build and bundled runtime before local Windows dist scripts', () => {
    for (const script of ['predist:win', 'predist:win:zip']) {
      expect(pkg.scripts[script]).toContain('npm run build');
      expect(pkg.scripts[script]).toContain('node scripts/build-win-runtime.mjs');
      expect(pkg.scripts[script]).not.toContain('pack-extension');
    }
  });

  it('does not package or build the retired browser extension during npm start', () => {
    const prepare = read('scripts/prepare-start.mjs');
    expect(prepare).not.toContain('native-host/install.mjs');
    expect(prepare).not.toContain('pack-extension');
  });

  it('extracts the embeddable Python with zipfile instead of PowerShell Expand-Archive', () => {
    const script = read('scripts/build-win-runtime.mjs');
    expect(script).toContain("'-m', 'zipfile', '-e'");
    expect(script).not.toContain('Expand-Archive');
    expect(script).toContain('pruneSitePackages');
    // 압축 해제가 조용히 실패한 뒤 pip만 설치되는 것을 막는다.
    expect(script).toContain('embeddable Python 압축 해제 실패');
    expect(script).toContain('PTH_NAME} 없음');
  });

  it('runtime requirements stay free of pytest and macOS-only pyobjc', () => {
    const requirements = read('engine/requirements-runtime.txt');
    for (const name of ['numpy', 'opencv-python', 'mss', 'websockets']) {
      expect(requirements).toContain(name);
    }
    expect(requirements).not.toMatch(/pytest|pyobjc/);
  });

  it('prefers resources/runtime/python/python.exe over the repo .venv', () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'genshin-runtime-'));
    try {
      const dir = path.join(tmp, 'runtime', 'python');
      mkdirSync(dir, { recursive: true });
      const exe = path.join(dir, 'python.exe');
      writeFileSync(exe, '');
      expect(findVenvPython('/no/such/repo', tmp)).toBe(exe);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('CI builds the bundled runtime before packaging and uploads the zip', () => {
    const workflow = read(path.join('..', '.github', 'workflows', 'windows-portable.yml'));
    expect(workflow).toContain('node scripts/build-win-runtime.mjs');
    expect(workflow).not.toContain('npm run ext:pack');
    expect(workflow).not.toContain('test:nmh-launcher');
    expect(workflow).toContain('npm run test:overlay-helper');
    expect(workflow).toContain('npm run test:modifiers');
    expect(workflow).toContain('electron-builder --win zip --x64');
    expect(workflow).toContain('app/release/*.zip');
  });

  it('publishes the portable zip as a GitHub Release for version tags', () => {
    const workflow = read(path.join('..', '.github', 'workflows', 'windows-portable.yml'));
    expect(workflow).toContain('permissions:');
    expect(workflow).toContain('contents: write');
    expect(workflow).toContain("startsWith(github.ref, 'refs/tags/v')");
    expect(workflow).toContain('gh release create');
    expect(workflow).toContain('gh release upload');
    expect(workflow).toContain('--latest');
    // job 기본 작업 디렉터리가 app/이므로 app/release가 아니라 release여야 한다.
    expect(workflow).toContain('Get-ChildItem release -Filter *.zip');
    expect(workflow).not.toContain('Get-ChildItem app/release');
  });

  it('ships the Windows overlay helper and an app icon', () => {
    expect(existsSync(path.join(ROOT, 'native', 'overlay-windows.ps1'))).toBe(true);
    expect(existsSync(path.join(ROOT, 'native', 'overlay-windows.cs'))).toBe(true);
    expect(existsSync(path.join(ROOT, 'native', 'modifiers-windows.cs'))).toBe(true);
    expect(existsSync(path.join(ROOT, 'scripts', 'build-windows-helper.mjs'))).toBe(true);
    expect(pkg.scripts.build).toContain('node scripts/build-windows-helper.mjs');
    expect(pkg.build.files).toContain('native/overlay-windows.exe');
    expect(pkg.build.files).toContain('native/modifiers-windows.exe');
    const helperBuild = read('scripts/build-windows-helper.mjs');
    expect(helperBuild).toContain('modifiers-windows.cs');
    expect(helperBuild).toContain('overlay-windows.cs');
    expect(existsSync(path.join(ROOT, 'electron', 'portable-extension.ts'))).toBe(false);
    expect(existsSync(path.join(ROOT, 'build', 'icon.png'))).toBe(true);
    expect(existsSync(path.join(ROOT, 'build', 'icon.ico'))).toBe(true);
    expect(existsSync(path.join(ROOT, 'assets', 'icon.png'))).toBe(true);
    expect(existsSync(path.join(ROOT, 'assets', 'icon.ico'))).toBe(true);
    expect(pkg.build.win.icon).toBe('build/icon.ico');
  });
});
