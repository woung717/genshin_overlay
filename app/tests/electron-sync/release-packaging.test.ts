// 릴리스 패키지에는 실행에 필요한 빌드 산출물만 들어가야 한다.
// 소스(.ts/.tsx/.swift/.mm), 테스트, 개발 설정, 소스맵이 app 번들에 섞이면
// 배포본에서 원본 코드를 그대로 읽을 수 있으므로 allowlist로 고정한다.
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '..', '..');
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), 'utf8');

const pkg = JSON.parse(read('package.json')) as {
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  scripts: Record<string, string>;
  build: {
    files: string[];
    electronLanguages: string[];
    extraResources: Array<{ from: string; to: string; filter?: string[] }>;
  };
};

const runtimeFiles = pkg.build.files.filter((pattern) => !pattern.startsWith('!'));

const allowedRuntimePatterns = [
  'dist/main/**',
  'dist/renderer/**',
  'assets/**',
  'engine/**/*.py',
  'engine/map_regions.json',
  'native/capture-macos',
  'native/modifiers-macos',
  'native/overlay-activation.node',
  'native/overlay-windows.exe',
  'native/modifiers-windows.exe',
  'native/modifiers.ps1',
  'native/overlay-windows.ps1',
];

describe('release packaging', () => {
  it('includes only runtime build outputs instead of the whole app directory', () => {
    expect(runtimeFiles).toEqual(allowedRuntimePatterns);
    expect(pkg.build.files).not.toContain('**/*');
  });

  it('never ships Electron/TypeScript/native/test sources', () => {
    for (const pattern of runtimeFiles) {
      expect(pattern).not.toMatch(/^(src|tests|scripts|extension|benchmarks|debug)\//);
      expect(pattern).not.toMatch(/\/\*\.(ts|tsx|swift|mm)$/);
      expect(pattern).not.toMatch(/^electron\//);
    }
    // 소스 파일은 dist/main 번들에만 포함되고 electron/ 원본은 패키징하지 않는다.
    expect(runtimeFiles.filter((pattern) => pattern.startsWith('electron/'))).toEqual([]);
    expect(pkg.build.files).toContain('!**/*.ts');
    expect(pkg.build.files).toContain('!**/*.tsx');
    expect(pkg.build.files).toContain('!**/*.map');
  });

  it('does not package Python tests or developer fixture data', () => {
    expect(pkg.build.files).toContain('!engine/tests/**');
    expect(runtimeFiles).not.toContain('fixtures/**');
  });

  it('keeps only the Korean and English Electron locales', () => {
    expect(pkg.build.electronLanguages).toEqual(['ko', 'en', 'en-US']);
  });

  it('excludes the fixture-only atlas from game-data', () => {
    const gameData = pkg.build.extraResources.find((item) => item.from === 'game-data' && item.to === 'game-data');
    expect(gameData?.filter).toContain('!teyvat_full_map.png');
  });

  it('prunes unused Python runtime files before packaging', () => {
    expect(existsSync(path.join(ROOT, 'scripts', 'prune-runtime.mjs'))).toBe(true);
    const runtime = read('scripts/build-win-runtime.mjs');
    expect(runtime).toContain('pruneSitePackages');
    expect(runtime).toContain('cv2.SIFT_create()');
  });

  it('keeps only main-process packages in production dependencies', () => {
    expect(pkg.dependencies.ws).toBeTruthy();
    // 렌더러 패키지는 Vite가 번들에 포함하므로 앱 node_modules로 배포하지 않는다.
    for (const name of ['pixi.js', 'react', 'react-dom', 'zustand']) {
      expect(pkg.dependencies[name]).toBeUndefined();
      expect(pkg.devDependencies[name]).toBeTruthy();
    }
  });

  it('minifies main, renderer, and page adapter bundles without sourcemaps', () => {
    expect(pkg.scripts['build:main']).toContain('node scripts/build-page-adapter.mjs');
    expect(pkg.scripts['build:main']).toContain('node scripts/minify-main.mjs');
    expect(existsSync(path.join(ROOT, 'scripts', 'minify-main.mjs'))).toBe(true);
    expect(existsSync(path.join(ROOT, 'scripts', 'build-page-adapter.mjs'))).toBe(true);

    const minifyMain = read('scripts/minify-main.mjs');
    expect(minifyMain).toContain('minify: true');
    expect(minifyMain).toContain("legalComments: 'none'");

    const vite = read('vite.config.ts');
    expect(vite).toContain("minify: 'esbuild'");
    expect(vite).toContain('sourcemap: false');

    const adapter = read('scripts/build-page-adapter.mjs');
    expect(adapter).toContain('minify: true');
    expect(adapter).toContain('sourcemap: false');
    expect(existsSync(path.join(ROOT, 'scripts', 'build-extension.mjs'))).toBe(false);
  });
});
