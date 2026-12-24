// 다운로드된 업데이트 적용 스크립트 준비/실행.
import path from 'node:path';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { buildWindowsApplyScript, macAppBundlePath, buildMacApplyScript } from '../../../support/updater';
import { log } from '../../../data/db';
import { exitApp } from '../app-lifecycle';
import type { UpdateApplyResult } from '../../../main-types';
import { S } from '../../../main-state';

const UPDATE_START_DELAY_MS = 500;
const UPDATE_CHILD_SPAWN_TIMEOUT_MS = 2000;

function prepareWindowsUpdateScript(updatesDir: string, zipPath: string): ReturnType<typeof spawn> {
  const scriptPath = path.join(updatesDir, 'apply-update.ps1');
  const logPath = path.join(updatesDir, 'apply-update.log');
  fs.writeFileSync(scriptPath, buildWindowsApplyScript({
    pid: process.pid,
    zipPath,
    appDir: path.dirname(process.execPath),
    exeName: path.basename(process.execPath),
    stagingDir: path.join(updatesDir, 'staging'),
    logPath,
  }), 'utf8');
  const logFd = fs.openSync(logPath, 'a');
  try {
    return spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath], {
      detached: true,
      stdio: ['ignore', logFd, logFd],
      windowsHide: true,
    });
  } finally {
    fs.closeSync(logFd);
  }
}

function prepareMacUpdateScript(updatesDir: string, zipPath: string): { ok: false; error: string } | { ok: true; child: ReturnType<typeof spawn> } {
  if (!zipPath.toLowerCase().endsWith('.zip')) {
    return { ok: false, error: '자동 적용은 zip 자산만 지원합니다. 다운로드 폴더의 파일을 이용해 직접 교체해야 합니다.' };
  }
  if (process.execPath.includes('/AppTranslocation/')) {
    return { ok: false, error: 'macOS가 앱을 임시 위치에서 실행 중이라 자동 적용할 수 없습니다. 다운로드 폴더의 파일을 이용해 직접 교체해야 합니다.' };
  }
  const bundle = macAppBundlePath(process.execPath);
  if (!bundle) return { ok: false, error: '실행 파일 위치에서 앱 번들을 찾지 못했습니다.' };
  const scriptPath = path.join(updatesDir, 'apply-update.sh');
  fs.writeFileSync(scriptPath, buildMacApplyScript({
    pid: process.pid,
    zipPath,
    appBundlePath: bundle,
    stagingDir: path.join(updatesDir, 'staging'),
  }), 'utf8');
  fs.chmodSync(scriptPath, 0o755);
  return { ok: true, child: spawn('/bin/sh', [scriptPath], { detached: true, stdio: 'ignore' }) };
}

function prepareUpdateChild(updatesDir: string, zipPath: string): { ok: false; error: string } | { ok: true; child: ReturnType<typeof spawn> } {
  try {
    fs.mkdirSync(updatesDir, { recursive: true });
    if (process.platform === 'win32') return { ok: true, child: prepareWindowsUpdateScript(updatesDir, zipPath) };
    if (process.platform === 'darwin') return prepareMacUpdateScript(updatesDir, zipPath);
    return { ok: false, error: '이 플랫폼에서는 자동 적용을 지원하지 않습니다.' };
  } catch (error) {
    return { ok: false, error: `적용 준비 실패: ${error instanceof Error ? error.message : String(error)}` };
  }
}

function terminateUpdateChild(child: ReturnType<typeof spawn>): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (): void => {
      if (settled) return;
      settled = true;
      resolve();
    };
    child.once('close', done);
    child.once('exit', done);
    child.once('error', done);
    try {
      if (!child.kill('SIGKILL')) done();
    } catch {
      done();
    }
  });
}

interface SpawnWaitState {
  settled: boolean;
  timedOut: boolean;
  timer?: NodeJS.Timeout;
  resolve: (result: Error | null) => void;
}

function finishSpawnWait(state: SpawnWaitState, result: Error | null): void {
  if (state.settled || state.timedOut) return;
  state.settled = true;
  if (state.timer) clearTimeout(state.timer);
  state.resolve(result);
}

function onSpawnError(state: SpawnWaitState, error: Error): void {
  finishSpawnWait(state, error);
}

function onSpawnSuccess(state: SpawnWaitState): void {
  finishSpawnWait(state, null);
}

async function onSpawnTimeout(state: SpawnWaitState, child: ReturnType<typeof spawn>): Promise<void> {
  if (state.settled) return;
  state.timedOut = true;
  if (state.timer) clearTimeout(state.timer);
  const error = new Error('업데이트 적용 스크립트 실행 시간 초과');
  await terminateUpdateChild(child);
  state.settled = true;
  state.resolve(error);
}

function waitForChildSpawn(child: ReturnType<typeof spawn>): Promise<Error | null> {
  return new Promise((resolve) => {
    const state: SpawnWaitState = { settled: false, timedOut: false, resolve };
    state.timer = setTimeout(onSpawnTimeout, UPDATE_CHILD_SPAWN_TIMEOUT_MS, state, child);
    child.once('error', onSpawnError.bind(null, state));
    child.once('spawn', onSpawnSuccess.bind(null, state));
  });
}

function scheduleAppExitForUpdate(): void {
  // 스크립트가 프로세스 종료를 기다리므로, IPC 응답이 나간 후 종료한다.
  setTimeout(() => exitApp(0), UPDATE_START_DELAY_MS);
}

export async function applyDownloadedUpdate(): Promise<UpdateApplyResult> {
  const dl = S.downloadedUpdate;
  if (!dl) return { ok: false, error: '먼저 업데이트를 다운로드해야 합니다.' };
  const updatesDir = path.join(S.userDataDir, 'updates');
  const prepared = prepareUpdateChild(updatesDir, dl.path);
  if (!prepared.ok) return { ok: false, error: prepared.error };
  const child = prepared.child;
  const spawnError = await waitForChildSpawn(child);
  if (spawnError) {
    log(S.db, 'error', 'update', `업데이트 적용 스크립트 실행 실패: ${String(spawnError)}`);
    return { ok: false, error: `업데이트 적용 스크립트를 실행하지 못했습니다: ${spawnError.message}` };
  }
  child.unref();
  log(S.db, 'info', 'update', `업데이트 적용 시작 (${dl.info.tag}) — 앱을 종료합니다.`);
  scheduleAppExitForUpdate();
  return { ok: true };
}

