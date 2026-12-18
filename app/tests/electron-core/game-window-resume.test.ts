import { describe, expect, it } from 'vitest';
import { COORDINATE_SPACES, isTransientWindowLoss, nextGameWindowMinimized } from '../../electron/capture/game-window';

it('exports the canonical coordinate-space list for renderer sanitizers', () => {
  expect(COORDINATE_SPACES).toEqual(['dip', 'physical']);
});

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

describe('HoYoLAB 오버레이 지도를 숨기는 게임 최소화 판정', () => {
  it('최소화 보고를 유지하고 창이 다시 보이면 해제한다', () => {
    expect(nextGameWindowMinimized({ minimized: true, visible: false }, { previous: false, processAlive: true })).toBe(true);
    expect(nextGameWindowMinimized({ minimized: false, visible: true, reason: null }, { previous: true, processAlive: true })).toBe(false);
    expect(nextGameWindowMinimized({ minimized: false, visible: true, reason: 'inactive' }, { previous: true, processAlive: true })).toBe(false);
  });

  it('macOS가 최소화 창을 목록에서 제거해 window_lost로 보고해도 유지한다', () => {
    expect(nextGameWindowMinimized({ minimized: false, visible: false, reason: 'window_lost' }, { previous: true, processAlive: true })).toBe(true);
    // 앱이 최소화된 뒤에 시작해도 프로세스가 살아 있으면 오버레이 지도를 띄우지 않는다.
    expect(nextGameWindowMinimized({ minimized: false, visible: false, reason: 'window_lost' }, { previous: false, processAlive: true })).toBe(true);
    expect(nextGameWindowMinimized({ minimized: false, visible: false, reason: 'window_lost' }, { previous: false, processAlive: false })).toBe(false);
  });

  it('다른 앱이 게임을 가린 not_visible/inactive만으로는 숨기지 않는다', () => {
    expect(nextGameWindowMinimized({ minimized: false, visible: false, reason: 'not_visible' }, { previous: false, processAlive: true })).toBe(false);
    expect(nextGameWindowMinimized({ minimized: false, visible: false, reason: 'inactive' }, { previous: false, processAlive: true })).toBe(false);
    expect(nextGameWindowMinimized({ minimized: true, visible: false, reason: 'inactive' }, { previous: false, processAlive: true })).toBe(true);
  });
});
