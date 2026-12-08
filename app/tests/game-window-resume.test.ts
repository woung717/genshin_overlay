import { describe, expect, it } from 'vitest';
import { isTransientWindowLoss } from '../electron/game-window';

describe('game window loss classification', () => {
  it('treats minimize/hidden/inactive as a transient capture gap', () => {
    for (const reason of ['minimized', 'not_visible', 'inactive', 'empty_rect']) {
      expect(isTransientWindowLoss({ minimized: false, reason }, { suspended: false, processAlive: true })).toBe(true);
    }
    expect(isTransientWindowLoss({ minimized: true, reason: null }, { suspended: false, processAlive: true })).toBe(true);
  });

  it('keeps the map state when macOS reports window_lost for a minimized window', () => {
    expect(isTransientWindowLoss({ minimized: false, reason: 'window_lost' }, { suspended: true, processAlive: true })).toBe(true);
    // 이벤트 순서가 뒤집혀 window_lost가 먼저 와도 프로세스가 살아 있으면 보존한다.
    expect(isTransientWindowLoss({ minimized: false, reason: 'window_lost' }, { suspended: false, processAlive: true })).toBe(true);
  });

  it('still resets when the game process is gone or an unknown loss has no suspended state', () => {
    expect(isTransientWindowLoss({ minimized: false, reason: 'window_lost' }, { suspended: true, processAlive: false })).toBe(false);
    expect(isTransientWindowLoss({ minimized: true, reason: null }, { suspended: true, processAlive: false })).toBe(false);
    expect(isTransientWindowLoss({ minimized: false, reason: 'capture_failed' }, { suspended: false, processAlive: true })).toBe(false);
  });
});
