import { describe, it, expect, vi } from 'vitest';
import { isPlausibleGameContent, windowGeometry } from '../../electron/capture/window-geometry';
import type { GameWindowMessage } from '../../electron/data/protocol/protocol';
const WINDOW_LEFT = -(1920);
const CONVERTED_LEFT = -(1280);
const base: GameWindowMessage = { v: 2, type: 'engine.game_window', seq: 0, window_title: 'game', content_rect: { x: WINDOW_LEFT, y: 100, width: 1920, height: 1080 }, scale_x: 1, scale_y: 1, visible: true, minimized: false, ok: true, reason: null };
describe('window geometry spaces', () => {
  it('uses Electron monitor-aware conversion once for physical Windows origin', () => {
    const convert = vi.fn(() => ({ x: CONVERTED_LEFT, y: 80, width: 1280, height: 720 }));
    const result = windowGeometry({ ...base, coordinate_space: 'physical', capture_width: 1920, capture_height: 1080 }, convert)!;
    expect(convert).toHaveBeenCalledWith(base.content_rect);
    expect(result.rect.x).toBe(CONVERTED_LEFT);
    expect(result.scale).toEqual({ x: 1.5, y: 1.5 });
  });
  it('retains Quartz DIP and measures per-axis capture size rather than assuming Retina2', () => {
    const convert = vi.fn();
    const result = windowGeometry({ ...base, coordinate_space: 'dip', capture_width: 3840, capture_height: 1620 }, convert)!;
    expect(convert).not.toHaveBeenCalled();
    expect(result.rect.x).toBe(WINDOW_LEFT);
    expect(result.scale).toEqual({ x: 2, y: 1.5 });
  });
  it('rejects zero/invalid bounds before ever converting', () => {
    const convert = vi.fn();
    expect(windowGeometry({ ...base, content_rect: { ...base.content_rect, width: 0 } }, convert)).toBeNull();
    expect(windowGeometry({ ...base, capture_width: NaN }, convert)).toBeNull();
    expect(convert).not.toHaveBeenCalled();
  });
});

describe('restore animation geometry', () => {
  it('rejects the tiny portrait content rect macOS reports while restoring', () => {
    expect(isPlausibleGameContent({ x: 0, y: 0, width: 111, height: 155 })).toBe(false);
    expect(isPlausibleGameContent({ x: 0, y: 0, width: 301, height: 307 })).toBe(false);
  });

  it('accepts normal 16:9, 16:10 and ultrawide game content', () => {
    expect(isPlausibleGameContent({ x: 0, y: 0, width: 1280, height: 720 })).toBe(true);
    expect(isPlausibleGameContent({ x: 0, y: 0, width: 1920, height: 1200 })).toBe(true);
    expect(isPlausibleGameContent({ x: 0, y: 0, width: 3440, height: 1440 })).toBe(true);
  });

  it('rejects non-finite and absurdly small rectangles', () => {
    expect(isPlausibleGameContent({ x: 0, y: 0, width: Number.NaN, height: 1080 })).toBe(false);
    expect(isPlausibleGameContent({ x: 0, y: 0, width: 320, height: 0 })).toBe(false);
  });
});
