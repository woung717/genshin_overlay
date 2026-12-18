// IPC 핸들러: 앱 정보/업데이트 관련 채널.
import { isRecord } from '../../data/number-guards';
import { app, shell } from 'electron';
import { isUpdateAvailable, RELEASES_PAGE_URL } from '../../support/updater';
import { applyDownloadedUpdate } from '../runtime/update/app-update-apply';
import { cancelUpdateDownload, startUpdateDownload } from '../runtime/update/app-update-download';
import { checkForUpdate } from '../runtime/update/app-update-check';
import { isControlSender } from '../panel/panel-preferences';
import { S } from '../../main-state';

const CONTROL_ONLY_ERROR = '설정 창에서만 사용할 수 있습니다.';

function handleAppQuit(): true {
  app.quit();
  return true;
}

function handleAppInfo(): { release: boolean; version: string; platform: NodeJS.Platform } {
  return {
    // release = electron-builder로 패키징된 실행 파일. 개발 실행(npm start)은 false.
    release: app.isPackaged,
    version: app.getVersion(),
    platform: process.platform,
  };
}

async function handleUpdateCheck(payload: unknown, sender?: Electron.WebContents): Promise<unknown> {
  if (!isControlSender(sender)) {
    return { ok: false, current: app.getVersion(), latest: null, updateAvailable: false, error: CONTROL_ONLY_ERROR };
  }
  if (payload !== undefined && payload !== null && !isRecord(payload)) return { ok: false, error: '업데이트 확인 요청 형식 오류' };
  const forceRaw = isRecord(payload) ? payload.force : undefined;
  if (forceRaw !== undefined && typeof forceRaw !== 'boolean') return { ok: false, error: '업데이트 확인 요청 형식 오류' };
  const force = forceRaw === true;
  return await checkForUpdate(force);
}

function handleUpdateDownload(_payload: unknown, sender?: Electron.WebContents): Promise<unknown> | { ok: boolean; error?: string } {
  if (!isControlSender(sender)) return { ok: false, error: CONTROL_ONLY_ERROR };
  return startUpdateDownload();
}

function handleUpdateStatus(_payload: unknown, sender?: Electron.WebContents): unknown {
  if (!isControlSender(sender)) {
    return { current: app.getVersion(), phase: 'idle', receivedBytes: 0, totalBytes: 0, path: '', error: '', downloadedTag: null, updateAvailable: false };
  }
  return {
    current: app.getVersion(),
    ...S.updateDownload,
    downloadedTag: S.downloadedUpdate?.info.tag ?? null,
    updateAvailable: S.updateCache ? isUpdateAvailable(app.getVersion(), S.updateCache.info.version) : false,
  };
}

function handleUpdateCancel(_payload: unknown, sender?: Electron.WebContents): { ok: boolean; error?: string } | { ok: false; error: string } {
  if (!isControlSender(sender)) return { ok: false, error: CONTROL_ONLY_ERROR };
  return cancelUpdateDownload();
}

function handleUpdateApply(_payload: unknown, sender?: Electron.WebContents): Promise<unknown> | { ok: boolean; error?: string } {
  if (!isControlSender(sender)) return { ok: false, error: CONTROL_ONLY_ERROR };
  return applyDownloadedUpdate();
}

async function handleUpdateOpenRelease(_payload: unknown, sender?: Electron.WebContents): Promise<unknown> {
  if (!isControlSender(sender)) return { ok: false, error: CONTROL_ONLY_ERROR };
  await shell.openExternal(S.updateCache?.info.url ?? RELEASES_PAGE_URL);
  return { ok: true };
}

export function buildAppUpdateHandlers(): Record<string, (payload: unknown, sender?: Electron.WebContents) => Promise<unknown> | unknown> {
  return {
    'app:quit': handleAppQuit,
    'app:info': handleAppInfo,
    'update:check': handleUpdateCheck,
    'update:download': handleUpdateDownload,
    'update:status': handleUpdateStatus,
    'update:cancel': handleUpdateCancel,
    'update:apply': handleUpdateApply,
    'update:open_release': handleUpdateOpenRelease,
  };
}
