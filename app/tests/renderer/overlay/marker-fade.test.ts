import { describe, expect, it } from 'vitest';
import { initialMarkerFade, markerFadeTarget, retargetMarkerFade, stepMarkerFade } from '../../../src/overlay/model/markerFade';

describe('markerFade', () => {
  it('fades smoothly from visible to hidden and stops when done', () => {
    const start = retargetMarkerFade(initialMarkerFade(1), 0, 1000, 200);
    expect(start.active).toBe(true);
    expect(start.alpha).toBe(1);
    expect(stepMarkerFade(start, 1100).alpha).toBeCloseTo(0.5);
    expect(stepMarkerFade(start, 1100).active).toBe(true);
    const end = stepMarkerFade(start, 1200);
    expect(end.alpha).toBe(0);
    expect(end.active).toBe(false);
  });

  it('fades back to visible when location is recognized again', () => {
    const hidden = retargetMarkerFade(initialMarkerFade(1), 0, 0, 200);
    const atHalf = stepMarkerFade(hidden, 100);
    expect(atHalf.alpha).toBeCloseTo(0.5);
    const back = retargetMarkerFade(atHalf, 1, 100, 200);
    expect(back.from).toBeCloseTo(0.5);
    expect(back.to).toBe(1);
    expect(stepMarkerFade(back, 200).alpha).toBeCloseTo(0.75);
    expect(stepMarkerFade(back, 300)).toMatchObject({ alpha: 1, active: false });
  });

  it('keeps minimap markers visible even while map location is not confirmed', () => {
    expect(markerFadeTarget(false, false)).toBe(0);
    expect(markerFadeTarget(true, false)).toBe(1);
    expect(markerFadeTarget(false, true)).toBe(1);
    expect(markerFadeTarget(true, true)).toBe(1);
  });

  it('keeps the same state when target is unchanged and animates immediately for new targets', () => {
    const idle = initialMarkerFade(1);
    expect(retargetMarkerFade(idle, 1, 0)).toBe(idle);
    const fading = retargetMarkerFade(idle, 0, 0);
    expect(retargetMarkerFade(fading, 0, 50)).toBe(fading);
    expect(retargetMarkerFade(idle, 0, 0, 0).duration).toBe(1);
  });
});
