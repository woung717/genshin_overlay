// Python 엔진 프로세스 실행 및 루프백 포트 예약.
import crypto from 'node:crypto';
import net from 'node:net';
import path from 'node:path';
import { app } from 'electron';
import { log } from '../../../data/db';
import { findVenvPython, spawnEngineProcess } from '../../../support/engine-launcher';
import { PROTOCOL_VERSION, type ConfigureCommand } from '../../../data/protocol/protocol';
import { currentEngineConfig, exists } from './engine-config';
import { onEngineMessage } from './engine-messages';
import { clearLocation } from '../calibration/location-apply';
import { resetMinimapState } from '../../minimap/minimap-state-reset';
import { broadcast } from '../../overlay/broadcast';
import { hideOverlay } from '../../overlay/overlay-visibility';
import { S } from '../../../main-state';

function closeEngineServer(srv: net.Server, resolve: () => void): void {
  srv.close(() => resolve());
}

export async function allocateEnginePort(): Promise<void> {
  const srv = net.createServer();
  const listening = new Promise<void>((resolve) => { srv.once('listening', resolve); });
  srv.listen(0, '127.0.0.1');
  await listening;
  const addr = srv.address() as { port: number };
  S.wsPort = addr.port;
  S.wsToken = crypto.randomBytes(32).toString('hex');
  log(S.db, 'info', 'ws', `엔진 루프백 포트 예약: ${S.wsPort}`);
  await new Promise<void>((resolve) => { closeEngineServer(srv, resolve); });
}

function retryLaunchEngineProcess(): void {
  setTimeout(() => launchEngineProcess(), 50);
}

function failEngineLaunch(detail: string): void {
  S.engineState = 'failed';
  S.engineDetail = detail;
  broadcast('engine:status', { state: S.engineState, detail: S.engineDetail, fps: 0 });
}

export function handleEngineProcessExit(code: number | null): void {
  log(S.db, 'warn', 'engine', `엔진 종료 code=${code}`);
  failEngineLaunch(`엔진 프로세스 종료 code=${code}`);
  const handle = S.engineHandleRef;
  S.engineHandleRef = null;
  try { handle?.client.close(); } catch { /* already closed */ }
  S.gameWindowReady = false;
  S.gameWindowVisible = false;
  S.gameWindowActive = false;
  S.gameWindowMinimized = false;
  hideOverlay();
  clearLocation('엔진 종료');
  resetMinimapState();
}

// ==================== Python 엔진 ====================

export function launchEngineProcess(): void {
  if (S.wsPort === 0) {
    retryLaunchEngineProcess();
    return;
  }
  // 패키징 빌드는 extraResources의 embeddable Python을 우선 사용한다.
  const venvPy = findVenvPython(S.REPO_ROOT, app.isPackaged ? process.resourcesPath : undefined);
  if (!venvPy) {
    log(S.db, 'error', 'engine', '프로젝트 .venv Python을 찾을 수 없다. 개발 설치 문서를 참고하라.');
    failEngineLaunch('프로젝트 .venv Python 미발견');
    return;
  }
  const engineEntry = path.join(S.APP_ROOT, 'engine', 'engine_main.py');
  if (!exists(engineEntry)) {
    log(S.db, 'error', 'engine', `엔진 진입점 없음: ${engineEntry}`);
    failEngineLaunch('엔진 진입점 없음');
    return;
  }
  const engineCmd: ConfigureCommand = { v: PROTOCOL_VERSION, type: 'app.configure', config: currentEngineConfig() };
  const handle = spawnEngineProcess(
    {
      wsPort: S.wsPort,
      token: S.wsToken,
      venvPython: venvPy,
      engineEntry,
      engineDir: path.join(S.APP_ROOT, 'engine'),
      fixtureMode: S.fixtureMode,
      logFile: path.join(S.userDataDir, 'engine.log'),
    },
    engineCmd,
    onEngineMessage,
    (level, m) => log(S.db, level, 'engine', m),
    handleEngineProcessExit,
  );
  S.engineHandleRef = handle;
  S.engineStarted = true;
}
