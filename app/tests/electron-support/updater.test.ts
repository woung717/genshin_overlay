import {describe,it,expect} from 'vitest';
import {mkdtemp, readFile, stat} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import {
  compareVersions, isUpdateAvailable, parseVersion, selectAsset, parseLatestRelease,
  fetchLatestRelease, downloadReleaseAsset, buildWindowsApplyScript, buildMacApplyScript, macAppBundlePath,
  type ReleaseAssetInfo,
} from '../../electron/support/updater';
import {
  compareVersions as compareVersionsDirect,
  isUpdateAvailable as isUpdateAvailableDirect,
  parseVersion as parseVersionDirect,
} from '../../electron/support/update-version';

const TEST_ASSET_BASE_URL = 'https://example.test';
const RELEASE_TAG_URL = 'https://github.com/woung717/genshin_overlay/releases/tag/v0.1.30';
const RELEASE_DOWNLOAD_URL = 'https://github.com/woung717/genshin_overlay/releases/download/v0.1.30/Genshin-Overlay-v0.1.30-windows-x64.zip';

const asset = (name: string, extra: Partial<ReleaseAssetInfo> = {}): ReleaseAssetInfo => ({
  name,
  url: `${TEST_ASSET_BASE_URL}/${name}`,
  size: 1000,
  sha256: null,
  ...extra,
});

describe('버전 비교', () => {
  it('v 접두사와 일반 버전을 비교한다', () => {
    expect(compareVersions('v0.1.31', '0.1.30')).toBe(1);
    expect(compareVersions('0.1.30', 'v0.1.31')).toBe(-1);
    expect(compareVersions('v0.1.31', '0.1.31')).toBe(0);
    expect(compareVersions('0.2.0', '0.1.99.9')).toBe(1);
    expect(compareVersions('1.0', '1.0.0')).toBe(0);
  });
  it('프리릴리스는 정식보다 낮다', () => {
    expect(compareVersions('0.1.31-beta.1', '0.1.31')).toBe(-1);
    expect(compareVersions('0.1.31', '0.1.31-beta.1')).toBe(1);
  });
  it('프리릴리스 식별자는 세미버전 규칙(숫자 수치 비교)을 따른다', () => {
    expect(compareVersions('0.1.31-beta.2', '0.1.31-beta.10')).toBe(-1);
    expect(compareVersions('0.1.31-beta.10', '0.1.31-beta.2')).toBe(1);
    expect(isUpdateAvailable('0.1.31-beta.2', '0.1.31-beta.10')).toBe(true);
    expect(compareVersions('1.0.0-alpha.1', '1.0.0-alpha.beta')).toBe(-1);
    expect(compareVersions('1.0.0-beta', '1.0.0-beta.2')).toBe(-1);
    expect(compareVersions('1.0.0-1', '1.0.0-alpha')).toBe(-1);
    expect(compareVersions('1.0.0-beta.2', '1.0.0-beta.2')).toBe(0);
    expect(parseVersion('1.0.0-')).toBeNull();
    expect(parseVersion('1.0.0-beta..1')).toBeNull();
  });
  it('파싱 불가 버전은 업데이트 없음으로 취급한다', () => {
    expect(parseVersion('abc')).toBeNull();
    expect(parseVersion('')).toBeNull();
    expect(isUpdateAvailable('0.1.30', 'not-a-version')).toBe(false);
    expect(isUpdateAvailable('0.1.30', 'v0.1.31')).toBe(true);
    expect(isUpdateAvailable('0.1.31', 'v0.1.31')).toBe(false);
  });
});

describe('update-version 직접 모듈', () => {
  it('updater 재수출과 동일한 버전 비교 동작을 제공한다', () => {
    expect(parseVersionDirect('v0.1.31-beta.2')).toEqual({ nums: [0, 1, 31], pre: 'beta.2' });
    expect(compareVersionsDirect('0.1.31-beta.2', '0.1.31-beta.10')).toBe(-1);
    expect(isUpdateAvailableDirect('0.1.31-beta.2', '0.1.31-beta.10')).toBe(true);
    expect(parseVersion).toBe(parseVersionDirect);
    expect(compareVersions).toBe(compareVersionsDirect);
    expect(isUpdateAvailable).toBe(isUpdateAvailableDirect);
  });
});

describe('자산 선택', () => {
  const assets = [
    asset('Genshin-Overlay-v0.2.0-windows-x64.zip'),
    asset('Genshin-Overlay-v0.2.0-mac-arm64.zip'),
    asset('Genshin-Overlay-v0.2.0-mac-x64.zip'),
    asset('checksums.txt'),
  ];
  it('Windows에서는 windows x64 zip을 고른다', () => {
    expect(selectAsset(assets, 'win32', 'x64')?.name).toContain('windows-x64');
  });
  it('macOS에서는 아키텍처에 맞는 mac zip을 고른다', () => {
    expect(selectAsset(assets, 'darwin', 'arm64')?.name).toContain('mac-arm64');
    expect(selectAsset(assets, 'darwin', 'x64')?.name).toContain('mac-x64');
  });
  it('해당 플랫폼 자산이 없으면 null이다', () => {
    expect(selectAsset([asset('Genshin-Overlay-v0.2.0-windows-x64.zip')], 'darwin', 'arm64')).toBeNull();
    expect(selectAsset([], 'win32', 'x64')).toBeNull();
  });
});

describe('릴리즈 파싱', () => {
  const fixture = {
    tag_name: 'v0.1.30',
    name: 'v0.1.30',
    body: '변경 사항',
    html_url: RELEASE_TAG_URL,
    published_at: '2026-12-11T08:06:23Z',
    assets: [{
      name: 'Genshin-Overlay-v0.1.30-windows-x64.zip',
      browser_download_url: RELEASE_DOWNLOAD_URL,
      size: 280771168,
      digest: 'sha256:580009f0537717c6db00ef8b23e657dfb68e0baac15176c745c532118fe311f1',
    }],
  };
  it('실제 GitHub 응답 형태에서 태그·자산·다이제스트를 뽑는다', () => {
    const info = parseLatestRelease(fixture, 'win32', 'x64');
    expect(info?.tag).toBe('v0.1.30');
    expect(info?.version).toBe('0.1.30');
    expect(info?.asset?.name).toContain('windows-x64');
    expect(info?.asset?.sha256).toBe('580009f0537717c6db00ef8b23e657dfb68e0baac15176c745c532118fe311f1');
    expect(parseLatestRelease(fixture, 'darwin', 'arm64')?.asset).toBeNull();
  });
  it('태그가 없거나 형식이 깨지면 null이다', () => {
    expect(parseLatestRelease({ assets: [] }, 'win32', 'x64')).toBeNull();
    expect(parseLatestRelease(null, 'win32', 'x64')).toBeNull();
    expect(parseLatestRelease({ tag_name: 'not-a-version' }, 'win32', 'x64')).toBeNull();
  });
  it('fetch 실패(HTTP)는 예외가 된다', async () => {
    await expect(fetchLatestRelease({
      fetchFn: async () => ({ ok: false, status: 403, json: async () => ({}) }),
    })).rejects.toThrow(/403/);
  });
  it('fetch 성공 시 ReleaseInfo를 돌려준다', async () => {
    const info = await fetchLatestRelease({
      platform: 'win32', arch: 'x64',
      fetchFn: async () => ({ ok: true, status: 200, json: async () => fixture }),
    });
    expect(info.version).toBe('0.1.30');
  });
});

function streamOf(chunks: Uint8Array[]) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(c);
      controller.close();
    },
  });
}

describe('다운로드', () => {
  it('파일을 쓰고 sha256을 계산하며 진행률을 보고한다', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'genshin-update-'));
    const dest = path.join(dir, 'a.zip');
    const parts = [new TextEncoder().encode('hello '), new TextEncoder().encode('world')];
    const whole = Buffer.concat(parts.map((p) => Buffer.from(p)));
    const digest = createHash('sha256').update(whole).digest('hex');
    const progress: Array<[number, number]> = [];
    const result = await downloadReleaseAsset({
      asset: asset('a.zip', { sha256: digest, size: whole.length }),
      destPath: dest,
      onProgress: (p) => progress.push([p.receivedBytes, p.totalBytes]),
      fetchFn: async () => ({ ok: true, status: 200, headers: { get: () => null }, body: streamOf(parts) }),
    });
    expect(result.bytes).toBe(whole.length);
    expect(result.sha256).toBe(digest);
    expect(await readFile(dest)).toEqual(whole);
    expect(progress[progress.length - 1]).toEqual([whole.length, whole.length]);
  });
  it('다이제스트가 다르면 파일을 지우고 실패한다', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'genshin-update-'));
    const dest = path.join(dir, 'a.zip');
    await expect(downloadReleaseAsset({
      asset: asset('a.zip', { sha256: '0'.repeat(64) }),
      destPath: dest,
      fetchFn: async () => ({ ok: true, status: 200, headers: { get: () => null }, body: streamOf([new TextEncoder().encode('x')]) }),
    })).rejects.toThrow(/해시/);
    await expect(stat(dest)).rejects.toThrow();
  });
  it('쓰기 스트림 오류를 실패로 반환하고 unhandled error로 남기지 않는다', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'genshin-update-'));
    const dest = path.join(dir, 'missing-parent', 'a.zip');
    await expect(downloadReleaseAsset({
      asset: asset('a.zip'),
      destPath: dest,
      fetchFn: async () => ({
        ok: true, status: 200, headers: { get: () => null },
        body: streamOf([new TextEncoder().encode('x'), new TextEncoder().encode('y')]),
      }),
    })).rejects.toThrow(/ENOENT|no such file/i);
    await expect(stat(dest)).rejects.toThrow();
  });
  it('이미 취소된 신호면 AbortError로 실패하고 파일을 남기지 않는다', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'genshin-update-'));
    const dest = path.join(dir, 'a.zip');
    const controller = new AbortController();
    controller.abort();
    await expect(downloadReleaseAsset({
      asset: asset('a.zip'),
      destPath: dest,
      signal: controller.signal,
      fetchFn: async () => ({ ok: true, status: 200, headers: { get: () => null }, body: streamOf([new TextEncoder().encode('x')]) }),
    })).rejects.toMatchObject({ name: 'AbortError' });
    await expect(stat(dest)).rejects.toThrow();
  });
});

describe('적용 스크립트', () => {
  it('Windows 스크립트는 종료 대기 후 압축 해제·덮어쓰기·재실행을 한다', () => {
    const script = buildWindowsApplyScript({
      pid: 4242,
      zipPath: "C:\\Users\\it's\\update.zip",
      appDir: 'C:\\Apps\\Genshin Overlay',
      exeName: 'Genshin Overlay.exe',
      stagingDir: 'C:\\Temp\\staging',
    });
    expect(script).toContain('Get-Process -Id $pidToWait');
    expect(script).toContain('4242');
    expect(script).toContain('Expand-Archive');
    expect(script).toContain('Start-Process');
    expect(script).toContain("it''s"); // PowerShell 홑따옴표 이스케이프
  });
  it('Windows 스크립트는 남은 보조 프로세스 종료를 기다리고 복사 재시도·실패 로그·기존 앱 복구를 한다', () => {
    const script = buildWindowsApplyScript({
      pid: 4242,
      zipPath: 'C:\\Temp\\update.zip',
      appDir: 'C:\\Apps\\Genshin Overlay',
      exeName: 'Genshin Overlay.exe',
      stagingDir: 'C:\\Temp\\staging',
      logPath: 'C:\\Users\\me\\.genshin-overlay\\updates\\apply-update.log',
    });
    expect(script).toContain('$appPrefix');
    expect(script).toContain('StartsWith($appPrefix, [System.StringComparison]::OrdinalIgnoreCase)');
    expect(script).toContain('for ($attempt = 1; $attempt -le 20');
    expect(script).toContain('Write-UpdateLog');
    expect(script).toContain('apply-update.log');
    expect(script).toContain('WorkingDirectory $appDir');
    expect(script).toContain('fallback launch failed');
    expect(script).toContain('Update failed. Log: ');
  });
  it('macOS 스크립트는 종료 대기 후 .app을 교체하고 다시 연다', () => {
    const script = buildMacApplyScript({
      pid: 4242,
      zipPath: '/tmp/update.zip',
      appBundlePath: '/Applications/Genshin Overlay.app',
      stagingDir: '/tmp/genshin-update-staging',
    });
    expect(script).toContain('kill -0 4242');
    expect(script).toContain('ditto -x -k');
    expect(script).toContain('open "$BUNDLE"');
  });
  it('execPath에서 .app 번들 경로를 구한다', () => {
    expect(macAppBundlePath('/Applications/Genshin Overlay.app/Contents/MacOS/Genshin Overlay'))
      .toBe('/Applications/Genshin Overlay.app');
    expect(macAppBundlePath('/usr/bin/node')).toBeNull();
  });
});
