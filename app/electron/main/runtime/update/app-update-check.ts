// 앱 업데이트 버전 확인과 응답 페이로드.
import { app } from 'electron';
import { fetchLatestRelease, ReleaseInfo, isUpdateAvailable } from '../../../support/updater';
import { log } from '../../../data/db';
import { logFailure } from '../../../support/errorhandler';
import { S } from '../../../main-state';

export async function checkForUpdate(force: boolean) {
  const current = app.getVersion();
  if (!force && S.updateCache && Date.now() - S.updateCache.at < S.UPDATE_CHECK_TTL_MS) {
    return updateCheckPayload(current, S.updateCache.info, null);
  }
  try {
    const info = await fetchLatestRelease();
    S.updateCache = { at: Date.now(), info };
    if (S.downloadedUpdate && S.downloadedUpdate.info.tag !== info.tag) {
      S.downloadedUpdate = null;
      S.updateDownload = { phase: 'idle', receivedBytes: 0, totalBytes: 0, path: '', error: '' };
    }
    log(S.db, 'info', 'update', `최신 릴리즈 확인: ${info.tag} (현재 ${current})`);
    return updateCheckPayload(current, info, null);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logFailure(S.db, 'warn', 'update', '업데이트 확인 실패', error);
    return updateCheckPayload(current, S.updateCache?.info ?? null, message);
  }
}

export function updateCheckPayload(current: string, info: ReleaseInfo | null, error: string | null) {
  return {
    ok: !error,
    current,
    latest: info ? {
      tag: info.tag,
      version: info.version,
      name: info.name,
      notes: info.notes,
      url: info.url,
      publishedAt: info.publishedAt,
      asset: info.asset ? { name: info.asset.name, size: info.asset.size, hasDigest: info.asset.sha256 !== null } : null,
    } : null,
    updateAvailable: info ? isUpdateAvailable(current, info.version) : false,
    downloaded: !!info && S.downloadedUpdate?.info.tag === info.tag,
    error: error ?? undefined,
  };
}

