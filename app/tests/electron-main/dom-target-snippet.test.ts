import { describe, expect, it, vi } from 'vitest';

vi.mock('../../electron/main-state', () => ({ S: {} }));

import { MARKER_HIT_LAYER_SELECTOR, domTargetSnippet } from '../../electron/main/selftest/input-selftest-dom';

describe('selftest DOM target snippet', () => {
  it('builds the viewport-hit selector script for the single marker hit layer without production state', () => {
    expect(MARKER_HIT_LAYER_SELECTOR).toBe('[data-marker-hit-layer="1"]');
    const script = domTargetSnippet(MARKER_HIT_LAYER_SELECTOR);
    expect(script).toContain('document.querySelectorAll("[data-marker-hit-layer=\\"1\\"]")');
    expect(script).toContain('getBoundingClientRect');
    expect(script).toContain('const target =');
  });
});
