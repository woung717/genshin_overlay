// overlay-smoke의 네이티브 수식 키 모니터를 재사용한다(읽기 전용: 이벤트 가로채기·키 로깅 없음).
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';

export interface ModifierMonitorCommand {
  file: string;
  args: string[];
  /** precompiled: native/modifiers-windows.exe, powershell: legacy modifiers.ps1 */
  kind: 'native' | 'powershell' | 'macos';
}

/** Windows는 미리 컴파일한 exe를 우선 사용하고, 소스 실행 환경만 PS 폴백을 쓴다. */
export function modifierMonitorCommand(
  nativeDir: string,
  platform: NodeJS.Platform = process.platform,
  exists: (candidate: string) => boolean = existsSync,
): ModifierMonitorCommand | null {
  if (platform === 'darwin') {
    const bin = path.join(nativeDir, 'modifiers-macos');
    return exists(bin) ? { file: bin, args: [], kind: 'macos' } : null;
  }
  if (platform !== 'win32') return null;
  const exe = path.join(nativeDir, 'modifiers-windows.exe');
  if (exists(exe)) return { file: exe, args: [], kind: 'native' };
  const script = path.join(nativeDir, 'modifiers.ps1');
  if (!exists(script)) return null;
  const src = readFileSync(script, 'utf8');
  return {
    file: 'powershell.exe',
    args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', src],
    kind: 'powershell',
  };
}

/** 모니터 stdout의 한 줄을 상태 비트로 해석한다(그 외 출력은 무시). */
export function parseModifierLine(line: string): number | null {
  const trimmed = line.trim();
  if (!/^\d{1,2}$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isInteger(value) && value >= 0 && value <= 63 ? value : null;
}

export function monitorModifiers(nativeDir: string, onState: (s: number) => void, onError: (msg: string) => void): () => void {
  let child: import('node:child_process').ChildProcess | undefined;
  let stopped = false;
  const command = modifierMonitorCommand(nativeDir);
  if (!command) {
    onError(process.platform === 'win32'
      ? '수식 키 도구(modifiers-windows.exe 또는 modifiers.ps1)가 없습니다. 앱을 다시 설치해 주세요.'
      : `수식 키 모니터는 macOS/Windows 전용입니다. (현재: ${process.platform})`);
    return () => {};
  }
  try {
    child = spawn(command.file, command.args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  } catch (err) {
    onError(`수식 키 도구 실행 실패: ${err instanceof Error ? err.message : String(err)}`);
    return () => {};
  }
  const lines = createInterface({ input: child.stdout! });
  lines.on('line', (line) => {
    const state = parseModifierLine(line);
    if (state !== null) onState(state);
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
