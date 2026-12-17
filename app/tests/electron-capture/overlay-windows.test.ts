import {describe,it,expect} from 'vitest';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {windowsHwnd,windowsOverlayArgs,windowsOverlayExeArgs,windowsOverlayCommand,protectWindowsOverlayForTests,protectWindowsOverlayAsync,WINDOWS_OVERLAY_EXE_TIMEOUT_MS,WINDOWS_OVERLAY_POWERSHELL_TIMEOUT_MS} from '../../electron/capture/overlay-windows';

function handle64(value: bigint): Buffer {
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64LE(value);
  return buffer;
}

describe('Windows overlay PowerShell helper script', () => {
  it('clears the Win32 error through a public kernel32 call', () => {
    // Marshal.SetLastWin32Error는 protected라 Windows PowerShell 5.1에서
    // "does not contain a method named 'SetLastWin32Error'"로 실패한다.
    const script = readFileSync(path.join(__dirname, '..', '..', 'native', 'overlay-windows.ps1'), 'utf8');
    expect(script).not.toContain('::SetLastWin32Error');
    expect(script).toContain('kernel32.dll');
    expect(script).toContain('[GenshinOverlayWindow]::SetLastError(0)');
  });
});

describe('Windows overlay HWND parsing', () => {
  it('reads a 64-bit little-endian pointer', () => {
    expect(windowsHwnd(handle64(0x0000000000123456n))).toBe(0x123456n);
    expect(windowsHwnd(handle64(0x7fffffffffffffffn))).toBe(0x7fffffffffffffffn);
  });

  it('reads a 32-bit pointer', () => {
    const buffer = Buffer.alloc(4);
    buffer.writeUInt32LE(0x12345678);
    expect(windowsHwnd(buffer)).toBe(0x12345678n);
  });

  it('reads a Uint8Array view that has a byte offset', () => {
    const backing = new Uint8Array(16);
    backing.set(handle64(0x1234n), 8);
    expect(windowsHwnd(backing.subarray(8))).toBe(0x1234n);
  });

  it('rejects zero, short, and invalid buffers', () => {
    expect(windowsHwnd(Buffer.alloc(0))).toBeNull();
    expect(windowsHwnd(Buffer.alloc(2))).toBeNull();
    expect(windowsHwnd(Buffer.alloc(5))).toBeNull();
    expect(windowsHwnd(Buffer.alloc(4))).toBeNull();
    expect(windowsHwnd(Buffer.alloc(8))).toBeNull();
  });
});

describe('Windows overlay PowerShell arguments', () => {
  it('uses a noninteractive bypass execution policy and a decimal HWND', () => {
    const script = 'C:\\native\\overlay-windows.ps1';
    const args = windowsOverlayArgs(script, 0x1234n);
    expect(args).toEqual([
      '-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass',
      '-File',script,'-Hwnd','4660',
    ]);
    expect(args).not.toContain('-Topmost');
  });

  it('adds -Topmost only when requested', () => {
    const args = windowsOverlayArgs('/probe/overlay-windows.ps1', 255n, true);
    expect(args).toContain('-Topmost');
    expect(args.indexOf('-Topmost')).toBe(args.length - 1);
    expect(args[args.indexOf('-Hwnd') + 1]).toBe('255');
  });

  it('passes the same arguments to the precompiled helper', () => {
    expect(windowsOverlayExeArgs(0x1234n)).toEqual(['-Hwnd', '4660']);
    expect(windowsOverlayExeArgs(255n, true)).toEqual(['-Hwnd', '255', '-Topmost']);
  });
});

describe('Windows overlay helper selection', () => {
  const nativeDir = '/probe/native';
  const exe = path.join(nativeDir, 'overlay-windows.exe');
  const script = path.join(nativeDir, 'overlay-windows.ps1');

  it('prefers the precompiled exe with a short timeout', () => {
    const command = windowsOverlayCommand(nativeDir, 0x1234n, false, (candidate) => candidate === exe);
    expect(command).toEqual({
      file: exe,
      args: ['-Hwnd', '4660'],
      timeoutMs: WINDOWS_OVERLAY_EXE_TIMEOUT_MS,
    });
  });

  it('falls back to PowerShell with a timeout long enough for Add-Type', () => {
    const command = windowsOverlayCommand(nativeDir, 0x1234n, true, (candidate) => candidate === script);
    expect(command?.file).toBe('powershell.exe');
    expect(command?.timeoutMs).toBe(WINDOWS_OVERLAY_POWERSHELL_TIMEOUT_MS);
    expect(command?.timeoutMs).toBeGreaterThanOrEqual(30000);
    expect(command?.args).toContain('-Topmost');
  });

  it('reports missing helpers without spawning anything', () => {
    expect(windowsOverlayCommand(nativeDir, 0x1234n, false, () => false)).toBeNull();
  });
});

describe('protectWindowsOverlayForTests', () => {
  const nativeDir = '/probe/native';
  const script = path.join(nativeDir, 'overlay-windows.ps1');

  it('runs the helper with the script path and HWND on success', () => {
    let seenFile = '';
    let seenArgs: string[] = [];
    let seenTimeout = 0;
    const result = protectWindowsOverlayForTests(handle64(0x1234n), nativeDir, {
      exists: (candidate) => candidate === script,
      run: (file, args, timeoutMs) => {
        seenFile = file;
        seenArgs = args;
        seenTimeout = timeoutMs;
        return {status: 0, stdout: 'ok'};
      },
    });
    expect(result).toEqual({ok: true});
    expect(seenFile).toBe('powershell.exe');
    expect(seenArgs).toContain(script);
    expect(seenArgs).toContain('-File');
    expect(seenArgs).toContain('-Hwnd');
    expect(seenArgs[seenArgs.indexOf('-Hwnd') + 1]).toBe('4660');
    expect(seenTimeout).toBe(WINDOWS_OVERLAY_POWERSHELL_TIMEOUT_MS);
  });

  it('refuses to run when the helper script is missing', () => {
    let ran = false;
    const result = protectWindowsOverlayForTests(handle64(0x1234n), nativeDir, {
      exists: () => false,
      run: () => { ran = true; return {status: 0}; },
    });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('overlay-windows.ps1');
    expect(ran).toBe(false);
  });

  it('rejects an unusable HWND without invoking PowerShell', () => {
    let ran = false;
    const result = protectWindowsOverlayForTests(Buffer.alloc(8), nativeDir, {
      exists: () => true,
      run: () => { ran = true; return {status: 0}; },
    });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('HWND');
    expect(ran).toBe(false);
  });

  it('reports stderr text on a nonzero exit status', () => {
    const result = protectWindowsOverlayForTests(handle64(0x1234n), nativeDir, {
      exists: () => true,
      run: () => ({status: 1, stderr: 'SetWindowPos failed (Win32 5)'}),
    });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('SetWindowPos failed (Win32 5)');
  });

  it('reports a spawn error result', () => {
    const result = protectWindowsOverlayForTests(handle64(0x1234n), nativeDir, {
      exists: () => true,
      run: () => ({status: null, error: {message: 'powershell.exe was not found'}}),
    });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('powershell.exe was not found');
  });

  it('explains a timeout with the helper time limit', () => {
    const result = protectWindowsOverlayForTests(handle64(0x1234n), nativeDir, {
      exists: (candidate) => candidate === script,
      run: () => ({status: null, error: {message: 'spawnSync powershell.exe ETIMEDOUT', code: 'ETIMEDOUT'}}),
    });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('ETIMEDOUT');
    expect(result.error).toContain('30초 제한 초과');
  });

  it('catches a thrown run failure', () => {
    const result = protectWindowsOverlayForTests(handle64(0x1234n), nativeDir, {
      exists: () => true,
      run: () => { throw new Error('spawn EACCES'); },
    });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('spawn EACCES');
  });

  it('caps long error output at roughly 300 characters', () => {
    const result = protectWindowsOverlayForTests(handle64(0x1234n), nativeDir, {
      exists: () => true,
      run: () => ({status: 1, stderr: 'x'.repeat(2000)}),
    });
    expect(result.ok).toBe(false);
    expect(result.error).toBeTruthy();
    const error = result.error ?? '';
    expect(error.length).toBeLessThanOrEqual(300);
  });
});

describe('protectWindowsOverlayAsync', () => {
  const nativeDir = '/probe/native';
  const exe = path.join(nativeDir, 'overlay-windows.exe');

  it('awaits a nonblocking helper run', async () => {
    let resolveRun!: (value: {status: number}) => void;
    const pending = new Promise<{status: number}>((resolve) => { resolveRun = resolve; });
    let seenFile = '';
    const resultPromise = protectWindowsOverlayAsync(handle64(0x1234n), nativeDir, {
      exists: (candidate) => candidate === exe,
      run: (file) => { seenFile = file; return pending; },
    });
    expect(seenFile).toBe(exe);
    resolveRun({status: 0});
    await expect(resultPromise).resolves.toEqual({ok: true});
  });

  it('maps a helper timeout without blocking the event loop', async () => {
    const result = await protectWindowsOverlayAsync(handle64(0x1234n), nativeDir, {
      exists: (candidate) => candidate === exe,
      run: async () => ({status: null, error: {message: 'overlay-windows.exe ETIMEDOUT', code: 'ETIMEDOUT'}}),
    });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('15초 제한 초과');
  });
});
