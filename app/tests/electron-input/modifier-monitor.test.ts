import {afterEach, describe, expect, it} from 'vitest';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {modifierMonitorCommand, parseModifierLine} from '../../electron/input/modifier-monitor';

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
