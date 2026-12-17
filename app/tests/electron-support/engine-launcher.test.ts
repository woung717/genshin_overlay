import {describe, expect, it} from 'vitest';
import {engineProcessEnv} from '../../electron/support/engine-launcher';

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
