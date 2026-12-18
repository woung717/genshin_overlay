// Python 위치 엔진 스폰 + EngineClient 바인딩.
// 개발 실행은 프로젝트 .venv를, 패키징 실행은 resources/runtime/python 번들을 사용한다.
// 실행 실패·모듈 누락은 engine.status/오류 로그로 남긴다.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { EngineClient } from './engine-client';
import { PROTOCOL_VERSION, type EngineCommand, type EngineMessage } from '../data/protocol/protocol';

export interface EngineLaunchOptions {
  wsPort: number;
  token: string;
  venvPython: string;
  engineEntry: string;
  engineDir: string;
  fixtureMode: boolean;
  logFile: string;
}

export function findVenvPython(repoRoot: string, resourcesPath?: string): string | null {
  // 패키징 빌드: extraResources로 복사된 번들 런타임을 우선 사용한다.
  if (resourcesPath) {
    const bundled = path.join(resourcesPath, 'runtime', 'python', 'python.exe');
    if (existsSync(bundled)) return bundled;
  }
  const candidates = [
    path.join(repoRoot, '.venv', 'bin', 'python'),
    path.join(repoRoot, '.venv', 'Scripts', 'python.exe'),
  ];
  for (const c of candidates) if (existsSync(c)) return c;
  return null;
}

export function engineProcessEnv(
  opts: Pick<EngineLaunchOptions, 'wsPort' | 'token' | 'fixtureMode' | 'logFile'>,
): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GENSHIN_OVERLAY_WS_PORT: String(opts.wsPort),
    GENSHIN_OVERLAY_WS_TOKEN: opts.token,
    GENSHIN_OVERLAY_PROTO_V: String(PROTOCOL_VERSION),
    GENSHIN_OVERLAY_GUARD_NOCAPTURE: opts.fixtureMode ? '1' : '0',
    GENSHIN_OVERLAY_FIXTURE: opts.fixtureMode ? '1' : '0',
    GENSHIN_OVERLAY_LOG_FILE: opts.logFile,
    // Windows의 기본 로캘(cp949 등)이 UTF-8 JSON과 로그를 깨지 않게 한다.
    // read_text(encoding=...)를 빠뜨린 경로가 있어도 UTF-8 모드가 안전망이 된다.
    PYTHONUTF8: '1',
    PYTHONIOENCODING: 'utf-8',
    PYTHONUNBUFFERED: '1',
  };
}

export function spawnEngineProcess(
  opts: EngineLaunchOptions,
  config: EngineCommand,
  onMessage: (m: EngineMessage) => void,
  onLog: (level: 'info' | 'warn' | 'error', msg: string) => void,
  onExit: (code: number | null) => void,
): { client: EngineClient; child: import('node:child_process').ChildProcess } {
  const child = spawn(opts.venvPython, [opts.engineEntry], {
    env: engineProcessEnv(opts),
    stdio: ['pipe', 'pipe', 'pipe'],
    cwd: opts.engineDir,
  });
  child.stdout?.on('data', (d) => onLog('info', String(d).trim()));
  child.stderr?.on('data', (d) => onLog('warn', String(d).trim()));
  let settled = false;
  const finish = (code: number | null): void => {
    if (settled) return;
    settled = true;
    try { onExit(code); } catch { /* noop */ }
  };
  child.on('error', (error) => {
    const detail = error instanceof Error ? (error.message || String(error)) : String(error);
    try { onLog('error', `엔진 프로세스 실행 오류: ${detail}`); } catch { /* log failure must not block exit handling */ }
    finish(null);
  });
  child.on('exit', (code) => { finish(code); });
  const client = new EngineClient({
    url: `ws://127.0.0.1:${opts.wsPort}`,
    token: opts.token,
    onMessage,
    logger: onLog,
  });
  client.command(config);
  return { client, child };
}

export function stopEngine(handle: { client: EngineClient; child: import('node:child_process').ChildProcess }): void {
  try { handle.client.shutdown(); } catch { /* noop */ }
  try { handle.client.close(); } catch { /* already closed */ }
  try { handle.child.kill(); } catch { /* noop */ }
}
