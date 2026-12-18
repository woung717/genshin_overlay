import { describe, expect, it, vi } from 'vitest';

vi.mock('../../electron/main-state', () => ({ S: {} }));

import { domTargetSnippet } from '../../electron/main/selftest/input-selftest-dom';

describe('selftest DOM target snippet', () => {
  it('builds the viewport-hit selector script without relying on production state', () => {
    const script = domTargetSnippet('[data-marker-hit="1"]');
    expect(script).toContain('document.querySelectorAll("[data-marker-hit=\\"1\\"]")');
    expect(script).toContain('getBoundingClientRect');
    expect(script).toContain('const target =');
  });
});
