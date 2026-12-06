// overlay-smoke의 네이티브 수식 키 모니터를 재사용한다(읽기 전용: 이벤트 가로채기·키 로깅 없음).
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';

export function monitorModifiers(nativeDir: string, onState: (s: number) => void, onError: (msg: string) => void): () => void {
  let child: import('node:child_process').ChildProcess | undefined;
  let stopped = false;
  if (process.platform === 'darwin') {
    const bin = path.join(nativeDir, 'modifiers-macos');
    if (!existsSync(bin)) {
      onError('수식 키 도구(macOS)가 없습니다. npm run prestart(build:native)를 실행했는지 확인하세요.');
      return () => {};
    }
    child = spawn(bin, [], { stdio: ['ignore', 'pipe', 'pipe'] });
  } else if (process.platform === 'win32') {
    const src = readFileSync(path.join(nativeDir, 'modifiers.ps1'), 'utf8');
    child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', src], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } else {
    onError(`수식 키 모니터는 macOS/Windows 전용입니다. (현재: ${process.platform})`);
    return () => {};
  }
  const lines = createInterface({ input: child.stdout! });
  lines.on('line', (line) => {
    if (/^\d{1,2}$/.test(line) && Number(line) <= 63) onState(Number(line));
  });
  let detail = '';
  child.stderr?.on('data', (d) => {
    detail = (detail + String(d)).slice(-1000);
  });
  child.on('error', (e) => {
    if (!stopped) onError(String(e.message ?? e));
  });
  child.on('exit', (code) => {
    if (!stopped) onError(`수식 키 도구 종료 (${code}): ${detail}`);
  });
  return () => {
    stopped = true;
    lines.close();
    child?.kill();
  };
}
