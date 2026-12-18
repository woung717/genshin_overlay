import {afterEach, describe, expect, it, vi} from 'vitest';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const spawnMock = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => ({ spawn: spawnMock }));
import {modifierMonitorCommand, monitorModifiers, parseModifierLine} from '../../electron/input/modifier-monitor';

const dirs: string[] = [];
function nativeDir(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'genshin-modifiers-'));
  dirs.push(dir);
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(dir, name);
    mkdirSync(path.dirname(target), {recursive: true});
    writeFileSync(target, content);
  }
  return dir;
}

afterEach(() => {
  spawnMock.mockReset();
  for (const dir of dirs.splice(0)) rmSync(dir, {recursive: true, force: true});
});

describe('modifier monitor command', () => {
  it('prefers the precompiled Windows exe', () => {
    const dir = nativeDir({'modifiers-windows.exe': '', 'modifiers.ps1': 'script'});
    expect(modifierMonitorCommand(dir, 'win32')).toEqual({
      file: path.join(dir, 'modifiers-windows.exe'),
      args: [],
      kind: 'native',
    });
  });

  it('falls back to the PowerShell script for source runs', () => {
    const dir = nativeDir({'modifiers.ps1': 'Write-Output 0'});
    const command = modifierMonitorCommand(dir, 'win32');
    expect(command?.kind).toBe('powershell');
    expect(command?.file).toBe('powershell.exe');
    expect(command?.args).toContain('-Command');
    expect(command?.args.at(-1)).toBe('Write-Output 0');
  });

  it('uses the macOS binary and rejects unsupported platforms', () => {
    const dir = nativeDir({'modifiers-macos': ''});
    expect(modifierMonitorCommand(dir, 'darwin')?.kind).toBe('macos');
    expect(modifierMonitorCommand(dir, 'linux')).toBeNull();
  });

  it('returns null when no Windows helper exists', () => {
    expect(modifierMonitorCommand(nativeDir({}), 'win32')).toBeNull();
  });
});

describe('modifier line parser', () => {
  it('accepts only 0..63 numeric state samples', () => {
    expect(parseModifierLine('0')).toBe(0);
    expect(parseModifierLine(' 3\r')).toBe(3);
    expect(parseModifierLine('63')).toBe(63);
    expect(parseModifierLine('64')).toBeNull();
    expect(parseModifierLine('-1')).toBeNull();
    expect(parseModifierLine('ok')).toBeNull();
    expect(parseModifierLine('')).toBeNull();
  });
});

function fakeChild() {
  const child = new EventEmitter() as EventEmitter & { stdout: PassThrough; stderr: PassThrough; kill: ReturnType<typeof vi.fn> };
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = vi.fn();
  return child;
}

describe('modifier monitor spawn error handling', () => {
  it('schedules a retry when the child emits an asynchronous spawn error', async () => {
    if (process.platform !== 'darwin' && process.platform !== 'win32') return;
    vi.useFakeTimers();
    try {
      const file = process.platform === 'win32' ? 'modifiers-windows.exe' : 'modifiers-macos';
      const dir = nativeDir({ [file]: '' });
      const first = fakeChild();
      const second = fakeChild();
      spawnMock.mockReturnValueOnce(first).mockReturnValueOnce(second);
      const onError = vi.fn();
      const stop = monitorModifiers(dir, vi.fn(), onError);

      first.emit('error', new Error('spawn EACCES'));
      expect(spawnMock).toHaveBeenCalledTimes(1);
      expect(onError).toHaveBeenCalledWith(expect.stringContaining('재시도 1/6'));

      await vi.advanceTimersByTimeAsync(400);
      expect(spawnMock).toHaveBeenCalledTimes(2);

      second.emit('error', new Error('spawn EACCES'));
      expect(onError).toHaveBeenLastCalledWith(expect.stringContaining('재시도 2/6'));
      stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('modifier monitor backend fallback', () => {
  it('retries the native helper once before switching to PowerShell', async () => {
    const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
    vi.useFakeTimers();
    try {
      Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
      const dir = nativeDir({
        'modifiers-windows.exe': '',
        'modifiers.ps1': 'Write-Output 0',
      });
      const children: Array<ReturnType<typeof fakeChild>> = [];
      spawnMock.mockImplementation(() => {
        const child = fakeChild();
        children.push(child);
        return child;
      });
      const onError = vi.fn();
      const stop = monitorModifiers(dir, vi.fn(), onError);

      children[0].emit('error', new Error('spawn EACCES'));
      await vi.advanceTimersByTimeAsync(400);
      children[1].emit('error', new Error('spawn EACCES'));
      await vi.advanceTimersByTimeAsync(800);

      expect(spawnMock.mock.calls[0][0]).toBe(path.join(dir, 'modifiers-windows.exe'));
      expect(spawnMock.mock.calls[1][0]).toBe(path.join(dir, 'modifiers-windows.exe'));
      expect(spawnMock.mock.calls[2][0]).toBe('powershell.exe');
      expect(onError).toHaveBeenNthCalledWith(1, expect.stringContaining('(native)'));
      expect(onError).toHaveBeenNthCalledWith(2, expect.stringContaining('(powershell)'));
      stop();
    } finally {
      vi.useRealTimers();
      if (originalPlatform) Object.defineProperty(process, 'platform', originalPlatform);
    }
  });
});
