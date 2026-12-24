// press.ts 직접 테스트: press 식별자 기록·조회·드래그 판정·오래된 항목 정리.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pressDragged, pressOf, recordPress } from '../../../src/overlay/model/press';

function fakeEl(): HTMLElement {
  return { dataset: {} } as unknown as HTMLElement;
}

afterEach(() => { vi.restoreAllMocks(); });

describe('press correlation', () => {
  it('records a monotonic press id with down time and coordinates', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1234);
    const el = fakeEl();
    recordPress(el, { clientX: 10, clientY: 20 });
    const first = pressOf(el);
    if (!first) throw new Error('first press was not recorded');
    expect(el.dataset.pressId).toBe(String(first.id));
    expect(first.downAt).toBe(1234);

    const secondEl = fakeEl();
    recordPress(secondEl);
    const second = pressOf(secondEl);
    if (!second) throw new Error('second press was not recorded');
    expect(second.id).toBe(first.id + 1);
    expect(second.downAt).toBe(1234);
  });

  it('detects drags only beyond the movement threshold', () => {
    const el = fakeEl();
    recordPress(el, { clientX: 100, clientY: 100 });
    expect(pressDragged(el, { clientX: 105, clientY: 105 })).toBe(false);
    expect(pressDragged(el, { clientX: 107, clientY: 107 })).toBe(false);
    expect(pressDragged(el, { clientX: 120, clientY: 100 })).toBe(true);
    expect(pressDragged(el, { clientX: 130, clientY: 100 }, 50)).toBe(false);
    expect(pressDragged(el, { clientX: 160, clientY: 100 }, 50)).toBe(true);
  });

  it('returns null/false for elements without a known press', () => {
    const el = fakeEl();
    expect(pressOf(el)).toBeNull();
    expect(pressDragged(el, { clientX: 999, clientY: 999 })).toBe(false);
    el.dataset.pressId = '999999';
    expect(pressOf(el)).toBeNull();
    expect(pressDragged(el, { clientX: 999, clientY: 999 })).toBe(false);
  });

  it('uses a session-scoped epoch so a reloaded renderer does not reuse old press ids', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1234);
    vi.spyOn(Math, 'random').mockReturnValueOnce(0.1).mockReturnValueOnce(0.9);
    vi.resetModules();
    const first = await import('../../../src/overlay/model/press');
    const firstEl = fakeEl();
    first.recordPress(firstEl);
    const firstId = first.pressOf(firstEl)?.id;
    vi.resetModules();
    const second = await import('../../../src/overlay/model/press');
    const secondEl = fakeEl();
    second.recordPress(secondEl);
    const secondId = second.pressOf(secondEl)?.id;
    expect(firstId).toBeGreaterThan(1_000_000);
    expect(secondId).toBeGreaterThan(1_000_000);
    expect(secondId).not.toBe(firstId);
  });

  it('evicts the oldest press record after the map exceeds 64 entries', () => {
    const elements: HTMLElement[] = [];
    for (let i = 0; i < 70; i += 1) {
      const el = fakeEl();
      recordPress(el, { clientX: i, clientY: i });
      elements.push(el);
    }
    expect(pressOf(elements[0])).toBeNull();
    expect(pressOf(elements[elements.length - 1])).not.toBeNull();
  });
});
