// overlay-smoke의 네이티브 수식 키 모니터를 재사용한다(읽기 전용: 이벤트 가로채기·키 로깅 없음).
// exe가 즉시 죽거나(백신·차단) 중간에 종료되면 백오프 후 다시 띄우고, 최종적으로 PS 폴백도 시도한다.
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

const MAX_ATTEMPTS = 6;
/** 같은 백엔드에서 연속 실패가 이만큼 쌓이면 다음 폴백 백엔드로 넘어간다. */
const FAILURES_BEFORE_FALLBACK = 2;
/** 이 시간 이상 살아 있으면 재시도 카운터를 초기화한다(일시 오류와 영구 오류 구분). */
const STABLE_MS = 30000;
const MAX_ERROR_DETAIL_CHARS = 1000;

class ModifierMonitor {
  private stopped = false;
  private child: import('node:child_process').ChildProcess | undefined;
  private lines: import('node:readline').Interface | undefined;
  private attempts = 0;
  private backendIndex = 0;
  private backendFailures = 0;
  private startedAt = 0;
  private retryTimer: NodeJS.Timeout | undefined;
  private lastError = '';
  private readonly backends: ModifierMonitorCommand[] = [];

  constructor(
    private readonly nativeDir: string,
    private readonly onState: (state: number) => void,
    private readonly onError: (message: string) => void,
  ) {
    this.collectBackends();
  }

  private collectBackends(): void {
    const primary = modifierMonitorCommand(this.nativeDir);
    if (primary) this.backends.push(primary);
    if (process.platform === 'win32' && primary?.kind !== 'powershell') {
      // exe가 차단되는 환경을 대비해 PS 폴백도 후보로 둔다(스크립트가 있을 때만).
      const script = path.join(this.nativeDir, 'modifiers.ps1');
      if (existsSync(script)) {
        const src = readFileSync(script, 'utf8');
        this.backends.push({ file: 'powershell.exe', args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', src], kind: 'powershell' });
      }
    }
  }

  startMonitoring(): boolean {
    if (this.backends.length === 0) {
      this.onError(process.platform === 'win32'
        ? '수식 키 도구(modifiers-windows.exe 또는 modifiers.ps1)가 없습니다. 앱을 다시 설치해야 합니다.'
        : `수식 키 모니터는 macOS/Windows 전용입니다. (현재: ${process.platform})`);
      return false;
    }
    this.start();
    return true;
  }

  stop(): void {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.cleanupChild();
  }

  private cleanupChild(): void {
    try { this.lines?.close(); } catch { /* noop */ }
    try { this.child?.kill(); } catch { /* noop */ }
    this.lines = undefined;
    this.child = undefined;
  }

  private start(): void {
    if (this.stopped) return;
    const backend = this.currentBackend();
    this.startedAt = Date.now();
    try {
      this.child = spawn(backend.file, backend.args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (err) {
      this.lastError = `수식 키 도구 실행 실패: ${err instanceof Error ? err.message : String(err)}`;
      this.scheduleRetry();
      return;
    }
    let detail = '';
    let settled = false;
    const settleFailure = (message: string): void => {
      if (settled || this.stopped) return;
      settled = true;
      const ran = Date.now() - this.startedAt;
      if (ran >= STABLE_MS) {
        // 오래 살아 있었다면 일시 오류로 보고 재시도/백엔드 상태를 초기화한다.
        this.attempts = 0;
        this.backendIndex = 0;
        this.backendFailures = 0;
      }
      this.lastError = message;
      this.scheduleRetry();
    };
    this.lines = createInterface({ input: this.child.stdout! });
    this.lines.on('line', (line) => {
      const state = parseModifierLine(line);
      if (state !== null) this.onState(state);
    });
    this.child.stderr?.on('data', (chunk) => {
      detail = (detail + String(chunk)).slice(-MAX_ERROR_DETAIL_CHARS);
    });
    this.child.on('error', (error) => {
      const message = error instanceof Error ? (error.message || String(error)) : String(error);
      settleFailure(`수식 키 도구(${backend.kind}) 실행 오류: ${message}`);
    });
    this.child.on('exit', (code) => {
      settleFailure(`수식 키 도구(${backend.kind}) 종료 (${code}): ${detail || this.lastError}`);
    });
  }

  private currentBackend(): ModifierMonitorCommand {
    return this.backends[Math.min(this.backendIndex, this.backends.length - 1)];
  }

  private scheduleRetry(): void {
    if (this.stopped) return;
    if (this.attempts >= MAX_ATTEMPTS) {
      this.onError(`${this.lastError} — 재시도 ${MAX_ATTEMPTS}회 초과. 조합키 클릭이 동작하지 않으면 클릭 모드를 사용해야 합니다.`);
      return;
    }
    this.backendFailures += 1;
    if (this.backendFailures >= FAILURES_BEFORE_FALLBACK && this.backendIndex < this.backends.length - 1) {
      this.backendIndex += 1;
      this.backendFailures = 0;
    }
    this.attempts += 1;
    const backend = this.currentBackend();
    this.onError(`${this.lastError} — 재시도 ${this.attempts}/${MAX_ATTEMPTS} (${backend.kind})`);
    this.retryTimer = setTimeout(() => this.start(), 400 * this.attempts);
  }
}

export function monitorModifiers(nativeDir: string, onState: (state: number) => void, onError: (message: string) => void): () => void {
  const monitor = new ModifierMonitor(nativeDir, onState, onError);
  if (monitor.startMonitoring()) return () => monitor.stop();
  return () => {};
}
