// GitHub Release 기반 업데이트 확인·다운로드 순수 로직.
// - Electron에 의존하지 않아 단위 테스트에서 그대로 쓸 수 있다(네트워크 fetch는 주입 가능).
// -main 프로세스가 전송·IO·프로세스 종료/재실행을 맡고, 여기서는 버전 비교,
//   릴리즈 파싱, 자산 선택, 다운로드+해시 검증, 적용 스크립트 생성을 담당한다.
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';

export const RELEASE_REPO = 'woung717/genshin_overlay';
export const LATEST_RELEASE_URL = `https://api.github.com/repos/${RELEASE_REPO}/releases/latest`;
export const RELEASES_PAGE_URL = `https://github.com/${RELEASE_REPO}/releases`;

// ─── 버전 비교 ────────────────────────────────────────────────────────────────

interface ParsedVersion {
  nums: number[];
  pre: string;
}

/** `v0.1.31`, `0.1.31`, `0.1.31-beta.1` 등을 파싱한다. 형식이 아니면 null. */
export function parseVersion(value: string): ParsedVersion | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().replace(/^v/i, '');
  const dash = trimmed.indexOf('-');
  const core = dash >= 0 ? trimmed.slice(0, dash) : trimmed;
  const pre = dash >= 0 ? trimmed.slice(dash + 1) : '';
  const parts = core.split('.');
  if (parts.length === 0 || parts.some((p) => !/^\d+$/.test(p))) return null;
  return { nums: parts.map((p) => Number(p)), pre };
}

/**
 * 버전 비교: a > b면 1, a < b면 -1, 같으면 0. 파싱 실패 시 0(업데이트 없음)으로 본다.
 * 프리릴리스는 정식 버전보다 낮게 본다(0.1.31-beta < 0.1.31).
 */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return 0;
  const len = Math.max(pa.nums.length, pb.nums.length);
  for (let i = 0; i < len; i += 1) {
    const diff = (pa.nums[i] ?? 0) - (pb.nums[i] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  if (pa.pre === pb.pre) return 0;
  if (!pa.pre) return 1;
  if (!pb.pre) return -1;
  return pa.pre < pb.pre ? -1 : 1;
}

export function isUpdateAvailable(current: string, latestTagOrVersion: string): boolean {
  return compareVersions(latestTagOrVersion, current) > 0;
}

// ─── 릴리즈 파싱 / 자산 선택 ──────────────────────────────────────────────────

export interface ReleaseAssetInfo {
  name: string;
  url: string;
  size: number;
  /** GitHub API의 `digest` (`sha256:<hex>`). 없으면 null. */
  sha256: string | null;
}

export interface ReleaseInfo {
  tag: string;
  version: string;
  name: string;
  notes: string;
  url: string;
  publishedAt: string | null;
  asset: ReleaseAssetInfo | null;
  assets: ReleaseAssetInfo[];
}

function parseAsset(raw: unknown): ReleaseAssetInfo | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const name = typeof r.name === 'string' ? r.name : '';
  const url = typeof r.browser_download_url === 'string' ? r.browser_download_url : '';
  if (!name || !url) return null;
  const size = typeof r.size === 'number' && Number.isFinite(r.size) && r.size > 0 ? r.size : 0;
  let sha256: string | null = null;
  if (typeof r.digest === 'string' && r.digest.startsWith('sha256:')) {
    const hex = r.digest.slice('sha256:'.length).trim().toLowerCase();
    if (/^[0-9a-f]{64}$/.test(hex)) sha256 = hex;
  }
  return { name, url, size, sha256 };
}

function firstAsset(assets: ReleaseAssetInfo[], match: (asset: ReleaseAssetInfo) => boolean): ReleaseAssetInfo | null {
  for (const asset of assets) {
    if (match(asset)) return asset;
  }
  return null;
}

function assetName(asset: ReleaseAssetInfo): string {
  return asset.name.toLowerCase();
}

function selectWindowsAsset(named: ReleaseAssetInfo[]): ReleaseAssetInfo | null {
  const wins = named.filter((asset) => /win/.test(assetName(asset)));
  const x64 = firstAsset(wins, (asset) => /x64|amd64/.test(assetName(asset)));
  if (x64) return x64;
  const archive = firstAsset(wins, (asset) => /\.(zip|exe|msi)$/.test(assetName(asset)));
  if (archive) return archive;
  return wins.length ? wins[0] : null;
}

function selectMacAsset(named: ReleaseAssetInfo[], arch: string): ReleaseAssetInfo | null {
  const macs = named.filter((asset) => /mac|darwin|osx/.test(assetName(asset)));
  const wantsArm = arch === 'arm64';
  const archMatch = firstAsset(macs, (asset) => {
    const name = assetName(asset);
    const hasArm = name.includes('arm64') || name.includes('apple');
    const hasIntel = name.includes('x64') || name.includes('intel');
    return (wantsArm ? hasArm : hasIntel) && /\.(zip|dmg)$/.test(name);
  });
  if (archMatch) return archMatch;
  const zip = firstAsset(macs, (asset) => /\.zip$/.test(assetName(asset)));
  if (zip) return zip;
  return macs.length ? macs[0] : null;
}

function selectLinuxAsset(named: ReleaseAssetInfo[]): ReleaseAssetInfo | null {
  return firstAsset(named, (asset) => /linux|appimage/.test(assetName(asset)));
}

/** 플랫폼 자산 선택. 없으면 null (예: macOS용 자산이 아직 릴리즈에 없을 때). */
export function selectAsset(assets: ReleaseAssetInfo[], platform: string, arch: string): ReleaseAssetInfo | null {
  const named = assets.filter((asset) => Boolean(asset && typeof asset.name === 'string' && asset.name));
  if (!named.length) return null;
  if (platform === 'win32') return selectWindowsAsset(named);
  if (platform === 'darwin') return selectMacAsset(named, arch);
  if (platform === 'linux') return selectLinuxAsset(named);
  return named[0];
}

/** GitHub `GET /releases/latest` 응답 JSON을 검증해 ReleaseInfo로 만든다. 형식이 잘못되면 null. */
export function parseLatestRelease(json: unknown, platform: string, arch: string): ReleaseInfo | null {
  if (!json || typeof json !== 'object') return null;
  const r = json as Record<string, unknown>;
  const tag = typeof r.tag_name === 'string' ? r.tag_name.trim() : '';
  if (!tag || !parseVersion(tag)) return null;
  const rawAssets = Array.isArray(r.assets) ? r.assets : [];
  const assets = rawAssets.map(parseAsset).filter((a): a is ReleaseAssetInfo => a !== null);
  return {
    tag,
    version: tag.replace(/^v/i, ''),
    name: typeof r.name === 'string' && r.name ? r.name : tag,
    notes: typeof r.body === 'string' ? r.body : '',
    url: typeof r.html_url === 'string' && r.html_url ? r.html_url : `https://github.com/${RELEASE_REPO}/releases/tag/${encodeURIComponent(tag)}`,
    publishedAt: typeof r.published_at === 'string' ? r.published_at : null,
    asset: selectAsset(assets, platform, arch),
    assets,
  };
}

type FetchLike = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

interface FetchLatestReleaseOptions {
  fetchFn?: FetchLike;
  platform?: string;
  arch?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

interface ResolvedFetchOptions {
  fetchFn: FetchLike;
  timeoutMs: number;
  platform: string;
  arch: string;
  signal?: AbortSignal;
}

function resolveFetchOptions(opts?: FetchLatestReleaseOptions): ResolvedFetchOptions {
  return {
    fetchFn: opts?.fetchFn ?? (fetch as unknown as FetchLike),
    timeoutMs: opts?.timeoutMs ?? 15000,
    platform: opts?.platform ?? process.platform,
    arch: opts?.arch ?? process.arch,
    signal: opts?.signal,
  };
}

export async function fetchLatestRelease(opts?: FetchLatestReleaseOptions): Promise<ReleaseInfo> {
  const config = resolveFetchOptions(opts);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);
  const onAbort = (): void => controller.abort();
  config.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const res = await config.fetchFn(LATEST_RELEASE_URL, {
      headers: {
        'User-Agent': 'Genshin-Overlay-Updater',
        Accept: 'application/vnd.github+json',
      },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`GitHub 릴리즈 조회 실패 (HTTP ${res.status})`);
    const info = parseLatestRelease(await res.json(), config.platform, config.arch);
    if (!info) throw new Error('GitHub 릴리즈 응답 형식이 올바르지 않습니다.');
    return info;
  } finally {
    clearTimeout(timer);
    config.signal?.removeEventListener('abort', onAbort);
  }
}

// ─── 다운로드 (진행률 + sha256 검증) ──────────────────────────────────────────

export interface DownloadProgress {
  receivedBytes: number;
  totalBytes: number;
}

interface DownloadResponseLike {
  ok: boolean;
  status: number;
  headers?: { get(name: string): string | null };
  body: {
    getReader(): {
      read(): Promise<{ done: boolean; value?: Uint8Array }>;
      cancel(): Promise<void>;
    };
  } | null;
}

type DownloadFetchLike = (url: string, init?: { signal?: AbortSignal }) => Promise<DownloadResponseLike>;

interface DownloadReleaseAssetResult {
  path: string;
  bytes: number;
  sha256: string;
}

interface DownloadReleaseAssetOptions {
  asset: ReleaseAssetInfo;
  destPath: string;
  onProgress?: (p: DownloadProgress) => void;
  signal?: AbortSignal;
  fetchFn?: DownloadFetchLike;
}

function resolveDownloadFetch(opts: DownloadReleaseAssetOptions): DownloadFetchLike {
  return opts.fetchFn ?? (fetch as unknown as DownloadFetchLike);
}

function resolveDownloadBytes(asset: ReleaseAssetInfo, res: DownloadResponseLike): number {
  if (asset.size > 0) return asset.size;
  const header = res.headers?.get('content-length');
  const parsed = Number(header ?? 0);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

async function writeDownloadChunk(writer: ReturnType<typeof createWriteStream>, chunk: Uint8Array): Promise<void> {
  if (writer.write(Buffer.from(chunk))) return;
  await new Promise<void>((resolve) => writer.once('drain', resolve));
}

async function streamDownload(
  body: NonNullable<DownloadResponseLike['body']>,
  writer: ReturnType<typeof createWriteStream>,
  hash: ReturnType<typeof createHash>,
  total: number,
  opts: DownloadReleaseAssetOptions,
): Promise<number> {
  const reader = body.getReader();
  let received = 0;
  for (;;) {
    if (opts.signal?.aborted) throw new DOMException('다운로드가 취소됐습니다.', 'AbortError');
    const { done, value } = await reader.read();
    if (done) break;
    if (!value || value.byteLength === 0) continue;
    hash.update(value);
    received += value.byteLength;
    await writeDownloadChunk(writer, value);
    opts.onProgress?.({ receivedBytes: received, totalBytes: total });
  }
  return received;
}

async function finishWriter(writer: ReturnType<typeof createWriteStream>): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    writer.end(() => resolve());
    writer.once('error', reject);
  });
}

async function cleanupDownloadOnError(writer: ReturnType<typeof createWriteStream>, destPath: string): Promise<void> {
  writer.destroy();
  // 스트림이 완전히 닫힌 뒤 지운다(열기 중인 파일이 뒤늦게 생기는 것 방지).
  if (!writer.closed) await new Promise<void>((resolve) => writer.once('close', () => resolve()));
  await rm(destPath, { force: true }).catch(() => undefined);
}

export async function downloadReleaseAsset(opts: DownloadReleaseAssetOptions): Promise<DownloadReleaseAssetResult> {
  const res = await resolveDownloadFetch(opts)(opts.asset.url, { signal: opts.signal });
  if (!res.ok || !res.body) throw new Error(`다운로드 실패 (HTTP ${res.status})`);
  const total = resolveDownloadBytes(opts.asset, res);
  const hash = createHash('sha256');
  const writer = createWriteStream(opts.destPath);
  let received = 0;
  try {
    received = await streamDownload(res.body, writer, hash, total, opts);
    await finishWriter(writer);
  } catch (error) {
    await cleanupDownloadOnError(writer, opts.destPath);
    throw error;
  }
  const sha256 = hash.digest('hex');
  if (opts.asset.sha256 && opts.asset.sha256 !== sha256) {
    await rm(opts.destPath, { force: true }).catch(() => undefined);
    throw new Error('다운로드한 파일의 해시가 릴리즈 정보와 일치하지 않습니다. 다시 시도해 주세요.');
  }
  return { path: opts.destPath, bytes: received, sha256 };
}

// ─── 적용 스크립트 생성 (다운로드한 zip을 앱 폴더/번들에 덮어쓰고 재실행) ─────────

/**
 * PowerShell: 앱 프로세스가 끝날 때까지 기다린 뒤 zip을 앱 폴더에 덮어쓰고 다시 실행한다.
 * 종료 직후 남아 있는 Electron 보조 프로세스/엔진이 파일을 잠그면 복사가 실패하므로
 * 앱 폴더에서 실행 중인 프로세스가 모두 끝날 때까지 기다리고, 교체를 재시도하며,
 * 실패 시 로그를 남기고 기존 실행 파일을 다시 띄운다.
 */
export function buildWindowsApplyScript(opts: {
  pid: number;
  zipPath: string;
  appDir: string;
  exeName: string;
  stagingDir: string;
  logPath?: string;
}): string {
  const q = (s: string): string => `'${s.replace(/'/g, "''")}'`;
  const logPath = opts.logPath ?? `${opts.stagingDir}.log`;
  return [
    `$ErrorActionPreference = 'Stop'`,
    `$pidToWait = ${Math.trunc(opts.pid)}`,
    `$staging = ${q(opts.stagingDir)}`,
    `$appDir = ${q(opts.appDir)}`,
    `$exe = ${q(opts.exeName)}`,
    `$targetExe = Join-Path $appDir $exe`,
    `$zipPath = ${q(opts.zipPath)}`,
    `$logPath = ${q(logPath)}`,
    `function Write-UpdateLog([string]$message) { try { Add-Content -LiteralPath $logPath -Value ("[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $message) -Encoding UTF8 } catch {} }`,
    `Write-UpdateLog "waiting for pid $pidToWait"`,
    `while (Get-Process -Id $pidToWait -ErrorAction SilentlyContinue) { Start-Sleep -Milliseconds 300 }`,
    `$sep = [IO.Path]::DirectorySeparatorChar`,
    `$appPrefix = $appDir.TrimEnd([char[]]@($sep)) + $sep`,
    `$deadline = (Get-Date).AddSeconds(20)`,
    `while ((Get-Date) -lt $deadline) {`,
    `  $alive = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { try { $p = $_.Path; $p -and $p.StartsWith($appPrefix, [System.StringComparison]::OrdinalIgnoreCase) } catch { $false } })`,
    `  if ($alive.Count -eq 0) { break }`,
    `  Start-Sleep -Milliseconds 300`,
    `}`,
    `Start-Sleep -Milliseconds 500`,
    `try {`,
    `  if (Test-Path $staging) { Remove-Item $staging -Recurse -Force }`,
    `  New-Item -ItemType Directory -Path $staging -Force | Out-Null`,
    `  Expand-Archive -LiteralPath $zipPath -DestinationPath $staging -Force`,
    `  $src = $staging`,
    `  if (-not (Test-Path (Join-Path $src $exe))) {`,
    `    $inner = @(Get-ChildItem $src -Directory)`,
    `    if ($inner.Count -eq 1) { $src = $inner[0].FullName }`,
    `  }`,
    `  if (-not (Test-Path (Join-Path $src $exe))) { throw "new executable not found in archive" }`,
    `  $copied = $false`,
    `  for ($attempt = 1; $attempt -le 20 -and -not $copied; $attempt++) {`,
    `    try {`,
    `      Copy-Item -Path (Join-Path $src '*') -Destination $appDir -Recurse -Force -ErrorAction Stop`,
    `      $copied = $true`,
    `    } catch {`,
    `      Write-UpdateLog "copy attempt $attempt failed: $($_.Exception.Message)"`,
    `      Start-Sleep -Milliseconds 500`,
    `    }`,
    `  }`,
    `  if (-not $copied) { throw "could not replace app files" }`,
    `  $launched = Start-Process -FilePath $targetExe -WorkingDirectory $appDir -PassThru`,
    `  Start-Sleep -Milliseconds 1500`,
    `  if ($launched.HasExited) {`,
    `    Write-UpdateLog "relaunch exited early code=$($launched.ExitCode); retrying"`,
    `    Start-Process -FilePath $targetExe -WorkingDirectory $appDir | Out-Null`,
    `  }`,
    `  Write-UpdateLog "relaunched $targetExe"`,
    `  Remove-Item $staging -Recurse -Force -ErrorAction SilentlyContinue`,
    `} catch {`,
    `  Write-UpdateLog "update failed: $($_.Exception.Message)"`,
    `  try { if (Test-Path $targetExe) { Start-Process -FilePath $targetExe -WorkingDirectory $appDir | Out-Null } } catch { Write-UpdateLog "fallback launch failed: $($_.Exception.Message)" }`,
    `  try { Add-Type -AssemblyName PresentationFramework; [System.Windows.MessageBox]::Show(("Update failed. Log: " + $logPath), "Genshin Overlay", 'OK', 'Error') | Out-Null } catch {}`,
    `  exit 1`,
    `}`,
    '',
  ].join('\r\n');
}

/** 셸: 앱 프로세스가 끝날 때까지 기다린 뒤 zip 안의 .app으로 번들을 교체하고 다시 실행한다. */
export function buildMacApplyScript(opts: {
  pid: number;
  zipPath: string;
  appBundlePath: string;
  stagingDir: string;
}): string {
  const q = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;
  return [
    '#!/bin/sh',
    'set -e',
    `while kill -0 ${Math.trunc(opts.pid)} 2>/dev/null; do sleep 0.5; done`,
    `STAGING=${q(opts.stagingDir)}`,
    `BUNDLE=${q(opts.appBundlePath)}`,
    `ZIP=${q(opts.zipPath)}`,
    'rm -rf "$STAGING"',
    'mkdir -p "$STAGING"',
    'ditto -x -k "$ZIP" "$STAGING"',
    `APP=$(find "$STAGING" -maxdepth 2 -name '*.app' | head -n 1)`,
    '[ -n "$APP" ] || exit 1',
    'rm -rf "$BUNDLE"',
    'ditto "$APP" "$BUNDLE"',
    'xattr -dr com.apple.quarantine "$BUNDLE" 2>/dev/null || true',
    'open "$BUNDLE"',
    'rm -rf "$STAGING"',
    '',
  ].join('\n');
}

/** 실행 파일 경로에서 .app 번들 경로를 구한다 (…/X.app/Contents/MacOS/X). */
export function macAppBundlePath(execPath: string): string | null {
  const marker = '/Contents/MacOS/';
  const idx = execPath.indexOf(marker);
  if (idx < 0) return null;
  const bundle = execPath.slice(0, idx);
  return bundle.endsWith('.app') ? bundle : null;
}
