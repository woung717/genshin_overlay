// 업데이트 자산 다운로드/진행/취소 상태 관리.
import { app } from 'electron';
import path from 'node:path';
import { downloadReleaseAsset } from '../../../support/updater';
import { log } from '../../../data/db';
import { S } from '../../../main-state';

let updateDownloadAttempt = 0;

function isActiveDownloadAttempt(attempt: number): boolean {
  return attempt === updateDownloadAttempt && S.updateDownload.phase === 'downloading';
}

function updateDownloadProgress(attempt: number, receivedBytes: number, totalBytes: number): void {
  if (!isActiveDownloadAttempt(attempt)) return;
  S.updateDownload.receivedBytes = receivedBytes;
  if (totalBytes > 0) S.updateDownload.totalBytes = totalBytes;
}

function completeUpdateDownload(attempt: number, info: NonNullable<typeof S.updateCache>['info'], downloadResult: { path: string; bytes: number }): void {
  if (!isActiveDownloadAttempt(attempt)) return;
  S.downloadedUpdate = { info, path: downloadResult.path };
  S.updateDownload = { phase: 'downloaded', receivedBytes: downloadResult.bytes, totalBytes: downloadResult.bytes, path: downloadResult.path, error: '' };
  log(S.db, 'info', 'update', `업데이트 다운로드 완료·검증 통과: ${downloadResult.path}`);
}

function failUpdateDownload(attempt: number, error: unknown, asset: { size: number }): void {
  if (!isActiveDownloadAttempt(attempt)) return;
  const aborted = (error as { name?: string })?.name === 'AbortError';
  S.updateDownload = { phase: aborted ? 'idle' : 'error', receivedBytes: 0, totalBytes: asset.size, path: '', error: aborted ? '' : (error instanceof Error ? error.message : String(error)) };
  log(S.db, aborted ? 'info' : 'warn', 'update', aborted ? '업데이트 다운로드 취소' : `업데이트 다운로드 실패: ${String(error)}`);
}

function clearUpdateAbort(attempt: number): void {
  if (attempt === updateDownloadAttempt) S.updateAbort = null;
}

export function cancelUpdateDownload(): { ok: boolean } {
  if (S.updateDownload.phase !== 'downloading') return { ok: true };
  updateDownloadAttempt += 1;
  const controller = S.updateAbort;
  S.updateAbort = null;
  controller?.abort();
  S.updateDownload = { phase: 'idle', receivedBytes: 0, totalBytes: S.updateDownload.totalBytes, path: '', error: '' };
  log(S.db, 'info', 'update', '업데이트 다운로드 취소');
  return { ok: true };
}

export function startUpdateDownload(): { ok: boolean; error?: string } {
  if (S.updateDownload.phase === 'downloading') return { ok: true };
  const info = S.updateCache?.info;
  const asset = info?.asset;
  if (!info || !asset) return { ok: false, error: '다운로드할 업데이트 자산이 없습니다. 먼저 최신 버전을 확인해야 합니다.' };
  const dest = path.join(app.getPath('downloads'), path.basename(asset.name));
  const attempt = ++updateDownloadAttempt;
  S.updateAbort = new AbortController();
  S.updateDownload = { phase: 'downloading', receivedBytes: 0, totalBytes: asset.size, path: dest, error: '' };
  S.downloadedUpdate = null;
  log(S.db, 'info', 'update', `업데이트 다운로드 시작: ${asset.name}`);
  void downloadReleaseAsset({
    asset,
    destPath: dest,
    signal: S.updateAbort.signal,
    onProgress: (p) => updateDownloadProgress(attempt, p.receivedBytes, p.totalBytes),
  }).then((downloadResult) => completeUpdateDownload(attempt, info, downloadResult))
    .catch((error) => failUpdateDownload(attempt, error, asset))
    .finally(() => clearUpdateAbort(attempt));
  return { ok: true };
}

