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

export interface WindowsOverlayDeps {
  exists?(path: string): boolean;
  run?(file: string, args: string[]): {status: number | null; error?: {message?: string}; stdout?: unknown; stderr?: unknown};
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
 * Applies WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW to the overlay HWND through a
 * PowerShell helper. WS_EX_TRANSPARENT is deliberately not set: Electron's
 * setIgnoreMouseEvents owns click-through, and forcing the bit there would
 * make the overlay never receive Ctrl+Shift clicks.
 */
export function protectWindowsOverlay(handle: Buffer | Uint8Array, nativeDir: string, deps: WindowsOverlayDeps = {}): {ok: boolean; error?: string} {
  const hwnd = windowsHwnd(handle);
  if (hwnd === null) return {ok: false, error: 'Windows 오버레이 HWND를 확인할 수 없습니다.'};

  const script = path.join(nativeDir, 'overlay-windows.ps1');
  const exists = deps.exists ?? ((candidate: string) => existsSync(candidate));
  if (!exists(script)) {
    return {ok: false, error: 'Windows 오버레이 입력 도구가 없습니다. app/native/overlay-windows.ps1 파일과 함께 다시 설치해 주세요.'};
  }

  try {
    const args = windowsOverlayArgs(script, hwnd);
    const result = deps.run
      ? deps.run('powershell.exe', args)
      : spawnSync('powershell.exe', args, {windowsHide: true, encoding: 'utf8', timeout: 8000});

    if (result.error) {
      return {ok: false, error: shortError(`Windows 오버레이 도구 실행 실패: ${result.error.message ?? '알 수 없는 오류'}`)};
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
