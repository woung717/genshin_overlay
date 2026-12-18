// IPC 핸들러: 상태 조회/프로필 관리 채널.
import { isRecord } from '../../data/number-guards';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { dialog } from 'electron';
import { parseCaptureOverlayPayload, CAPTURE_OVERLAY_SETTING } from '../../support/debug-settings';
import { backupDatabaseTo, log } from '../../data/db';
import { hoyolabMapStatePayload } from '../hoyolab/window/hoyolab-map-state';
import { applyOverlayContentProtection, captureOverlayEnabled } from '../overlay/overlay-settings';
import { calibrationStatePayload } from '../runtime/calibration/calibration-state';
import { buildStateSnapshot } from '../runtime/state-snapshot';
import { captureSnapshot } from '../overlay/capture-diagnostics';
import { inputSnapshot } from '../overlay/overlay-input';
import { minimapStatePayload } from '../minimap/minimap-state-payload';
import { broadcast } from '../overlay/broadcast';
import { broadcastProfile, importProgress } from '../runtime/profiles-progress';
import { switchProfile } from '../hoyolab/hoyolab-collection-mutations';
import { panelPreferences } from '../panel/panel-preferences';
import { logIpcFailure } from '../../support/errorhandler';
import { S } from '../../main-state';

function readStringField(payload: unknown, field: string, error: string): { ok: true; value: string } | { ok: false; error: string } {
  if (!isRecord(payload) || typeof payload[field] !== 'string' || !payload[field].trim()) return { ok: false, error };
  return { ok: true, value: payload[field] };
}

function handleDebugCaptureOverlay(payload: unknown): unknown {
  const requested = parseCaptureOverlayPayload(payload);
  if (requested === null) return { ok: true, enabled: captureOverlayEnabled() };
  S.persist.setSetting(CAPTURE_OVERLAY_SETTING, requested);
  applyOverlayContentProtection();
  log(S.db, requested ? 'warn' : 'info', 'overlay', `디버그: 오버레이 캡처 ${requested ? '허용' : '제외'}`);
  return { ok: true, enabled: requested };
}

function handleProfileCreate(payload: unknown): unknown {
  const parsed = readStringField(payload, 'name', '프로필 이름 형식 오류');
  if (!parsed.ok) return parsed;
  const next = S.persist.createProfile(parsed.value);
  switchProfile(next.profileId);
  return { ok: true };
}

function handleProfileSwitch(payload: unknown): unknown {
  const parsed = readStringField(payload, 'id', '프로필 ID 형식 오류');
  if (!parsed.ok) return parsed;
  switchProfile(parsed.value);
  return { ok: true };
}

function handleProfileRename(payload: unknown): unknown {
  const parsed = readStringField(payload, 'name', '프로필 이름 형식 오류');
  if (!parsed.ok) return parsed;
  S.persist.renameProfile(parsed.value);
  broadcastProfile();
  return { ok: true };
}

async function handleProfileBackup(): Promise<unknown> {
  const result = await dialog.showSaveDialog({ title: '전체 DB 백업', defaultPath: 'genshin-overlay-backup.sqlite3' });
  if (result.canceled || !result.filePath) return { ok: false, reason: '취소됨' };
  if (fs.existsSync(result.filePath)) return { ok: false, reason: '새 파일 이름을 선택해 주세요 (기존 백업 보존)' };
  backupDatabaseTo(S.db, result.filePath);
  return { ok: true };
}

async function handleProfileExportFile(): Promise<unknown> {
  const json = JSON.stringify(S.persist.exportProfile(), null, 2); // snapshot BEFORE dialog await
  const result = await dialog.showSaveDialog({ title: '선택한 프로필 내보내기', defaultPath: 'genshin-overlay-profile.json', filters: [{ name: 'JSON', extensions: ['json'] }] });
  if (result.canceled || !result.filePath) return { ok: false, reason: '취소됨' };
  const temp = result.filePath + '.' + crypto.randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temp, json, { flag: 'wx', mode: 0o600 });
    fs.renameSync(temp, result.filePath);
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
  return { ok: true };
}

function parseImportedProfileFile(filePath: string): unknown {
  try {
    return importProgress(JSON.parse(fs.readFileSync(filePath, 'utf8')));
  } catch (error) {
    logIpcFailure(S.db, 'ipc', 'profiles:import_file', error);
    return { ok: false, error: `프로필 파일을 읽지 못했습니다: ${String(error)}` };
  }
}

async function handleProfileImportFile(): Promise<unknown> {
  const result = await dialog.showOpenDialog({ title: '새 로컬 프로필로 가져오기', properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }] });
  if (result.canceled || !result.filePaths[0]) return { ok: false, reason: '취소됨' };
  if (fs.statSync(result.filePaths[0]).size > S.MAX_PROGRESS_IMPORT_BYTES) return { ok: false, reason: '파일 크기 제한 20MB' };
  return parseImportedProfileFile(result.filePaths[0]);
}

export function buildStateProfileHandlers(): Record<string, (payload: unknown, sender?: Electron.WebContents) => Promise<unknown> | unknown> {
  return {
    'debug:capture_overlay': handleDebugCaptureOverlay,
    'state:get': buildStateSnapshot,
    'profiles:create': handleProfileCreate,
    'profiles:switch': handleProfileSwitch,
    'profiles:rename': handleProfileRename,
    'profiles:backup': handleProfileBackup,
    'profiles:export_file': handleProfileExportFile,
    'profiles:import_file': handleProfileImportFile,
  };
}
