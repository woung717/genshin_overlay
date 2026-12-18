import {describe, expect, it, vi} from 'vitest';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';

const spawnMock = vi.hoisted(() => vi.fn());
const commandMock = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => ({ spawn: spawnMock }));
vi.mock('../../electron/support/engine-client', () => ({
  EngineClient: class {
    constructor() { commandMock('construct'); }
    command(...args: unknown[]) { commandMock('command', ...args); }
  },
}));
import {engineProcessEnv, spawnEngineProcess} from '../../electron/support/engine-launcher';

describe('engine process environment', () => {
  const base = {wsPort: 41234, token: 'secret', fixtureMode: false, logFile: 'engine.log'};

  it('forces UTF-8 file and console I/O on non-UTF-8 Windows locales', () => {
    // 한국어 Windows의 기본 로캘(cp949)로 UTF-8 JSON을 읽으면 UnicodeDecodeError가 난다.
    const env = engineProcessEnv(base);
    expect(env.PYTHONUTF8).toBe('1');
    expect(env.PYTHONIOENCODING).toBe('utf-8');
    expect(env.PYTHONUNBUFFERED).toBe('1');
  });

  it('passes the websocket, fixture guard, and log settings through', () => {
    const env = engineProcessEnv({...base, fixtureMode: true});
    expect(env.GENSHIN_OVERLAY_WS_PORT).toBe('41234');
    expect(env.GENSHIN_OVERLAY_WS_TOKEN).toBe('secret');
    expect(env.GENSHIN_OVERLAY_FIXTURE).toBe('1');
    expect(env.GENSHIN_OVERLAY_GUARD_NOCAPTURE).toBe('1');
    expect(env.GENSHIN_OVERLAY_LOG_FILE).toBe('engine.log');
  });
});

describe('engine process spawn error handling', () => {
  it('logs a spawn error and routes it through onExit once', () => {
    const child = new EventEmitter() as EventEmitter & { stdout: PassThrough; stderr: PassThrough };
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    spawnMock.mockReturnValueOnce(child);
    const onLog = vi.fn();
    const onExit = vi.fn();
    const onMessage = vi.fn();
    spawnEngineProcess(
      { wsPort: 41234, token: 'secret', venvPython: 'python', engineEntry: 'engine.py', engineDir: '/tmp', fixtureMode: false, logFile: 'engine.log' },
      { v: 2, type: 'app.configure', config: {} } as never,
      onMessage,
      onLog,
      onExit,
    );

    child.emit('error', new Error('spawn EACCES'));
    child.emit('exit', null);

    expect(onLog).toHaveBeenCalledWith('error', expect.stringContaining('spawn EACCES'));
    expect(onExit).toHaveBeenCalledTimes(1);
    expect(onExit).toHaveBeenCalledWith(null);
  });
});
