import path from 'node:path';
import {existsSync} from 'node:fs';
import {spawnSync} from 'node:child_process';

/**
 * Electron returns the native window handle as a pointer-sized little-endian
 * buffer (8 bytes on x64 Electron, 4 bytes on ia32). Anything shorter or zero
 * is not a usable HWND.
 */
export function windowsHwnd(handle: Buffer | Uint8Array): bigint | null {
  if (!handle || handle.length < 4) return null;
  let value: bigint;
  try {
    const bytes = Buffer.from(handle);
    if (bytes.length >= 8) value = bytes.readBigUInt64LE(0);
    else if (bytes.length === 4) value = BigInt(bytes.readUInt32LE(0));
    else return null;
  } catch {
    return null;
  }
  return value === 0n ? null : value;
}

/** Arguments for the PowerShell P/Invoke helper (no profile, no policy prompt). */
export function windowsOverlayArgs(scriptPath: string, hwnd: bigint, topmost = false): string[] {
  const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-Hwnd', hwnd.toString(10)];
  if (topmost) args.push('-Topmost');
  return args;
}

/** Arguments for the precompiled C# helper. */
export function windowsOverlayExeArgs(hwnd: bigint, topmost = false): string[] {
  const args = ['-Hwnd', hwnd.toString(10)];
  if (topmost) args.push('-Topmost');
  return args;
}

// exe는 즉시 끝나야 한다. PowerShell 폴백은 첫 Add-Type 컴파일이 느릴 수 있어
// 8초로는 ETIMEDOUT이 나므로 넉넉히 잡는다. (릴리스에는 exe가 우선 포함된다.)
export const WINDOWS_OVERLAY_EXE_TIMEOUT_MS = 8000;
export const WINDOWS_OVERLAY_POWERSHELL_TIMEOUT_MS = 30000;

export interface WindowsOverlayCommand {
  file: string;
  args: string[];
  timeoutMs: number;
}

/** Prefer the precompiled exe; fall back to the legacy PowerShell script for source runs. */
export function windowsOverlayCommand(
  nativeDir: string,
  hwnd: bigint,
  topmost = false,
  exists: (path: string) => boolean = existsSync,
): WindowsOverlayCommand | null {
  const exe = path.join(nativeDir, 'overlay-windows.exe');
  if (exists(exe)) {
    return {file: exe, args: windowsOverlayExeArgs(hwnd, topmost), timeoutMs: WINDOWS_OVERLAY_EXE_TIMEOUT_MS};
  }
  const script = path.join(nativeDir, 'overlay-windows.ps1');
  if (exists(script)) {
    return {file: 'powershell.exe', args: windowsOverlayArgs(script, hwnd, topmost), timeoutMs: WINDOWS_OVERLAY_POWERSHELL_TIMEOUT_MS};
  }
  return null;
}

export interface WindowsOverlayDeps {
  exists?(path: string): boolean;
  run?(file: string, args: string[], timeoutMs: number): {status: number | null; error?: {message?: string; code?: string}; stdout?: unknown; stderr?: unknown};
}

function errorText(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (value instanceof Uint8Array) return Buffer.from(value).toString('utf8').trim();
  return '';
}

function shortError(message: string): string {
  const trimmed = message.trim();
  return trimmed.length > 300 ? `${trimmed.slice(0, 299)}…` : trimmed;
}

/**
 * Applies WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW to the overlay HWND through the
 * precompiled C# helper (PowerShell fallback for source runs). WS_EX_TRANSPARENT
 * is deliberately not set: Electron's setIgnoreMouseEvents owns click-through,
 * and forcing the bit there would make the overlay never receive Ctrl+Shift clicks.
 */
export function protectWindowsOverlay(handle: Buffer | Uint8Array, nativeDir: string, deps: WindowsOverlayDeps = {}): {ok: boolean; error?: string} {
  const hwnd = windowsHwnd(handle);
  if (hwnd === null) return {ok: false, error: 'Windows 오버레이 HWND를 확인할 수 없습니다.'};

  const exists = deps.exists ?? ((candidate: string) => existsSync(candidate));
  const command = windowsOverlayCommand(nativeDir, hwnd, false, exists);
  if (!command) {
    return {ok: false, error: 'Windows 오버레이 입력 도구가 없습니다. app/native/overlay-windows.exe(또는 overlay-windows.ps1) 파일과 함께 다시 설치해 주세요.'};
  }

  try {
    const result = deps.run
      ? deps.run(command.file, command.args, command.timeoutMs)
      : spawnSync(command.file, command.args, {windowsHide: true, encoding: 'utf8', timeout: command.timeoutMs});

    if (result.error) {
      const errorCode = 'code' in result.error ? result.error.code : undefined;
      const details = errorCode === 'ETIMEDOUT'
        ? ` (${Math.round(command.timeoutMs / 1000)}초 제한 초과)`
        : '';
      return {ok: false, error: shortError(`Windows 오버레이 도구 실행 실패: ${result.error.message ?? '알 수 없는 오류'}${details}`)};
    }
    if (result.status !== 0) {
      const detail = errorText(result.stderr) || `종료 코드 ${result.status ?? '없음'}`;
      return {ok: false, error: shortError(`Windows 오버레이 입력 도구가 실패했습니다: ${detail}`)};
    }
    return {ok: true};
  } catch (err) {
    return {ok: false, error: shortError(`Windows 오버레이 입력 도구 실행 실패: ${err instanceof Error ? err.message : String(err)}`)};
  }
}
