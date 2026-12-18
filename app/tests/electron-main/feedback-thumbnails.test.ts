import { describe, expect, it, vi } from 'vitest';

const toJPEG = vi.hoisted(() => vi.fn(() => Buffer.from([1, 2, 3])));
vi.mock('electron', () => ({
  nativeImage: {
    createFromBitmap: vi.fn(() => ({ toJPEG })),
  },
}));

import { createFeedbackFixtureThumbnails } from '../../electron/main/selftest/feedback-thumbnails';

describe('feedback thumbnail fixture factory', () => {
  it('builds fixture thumbnails and exposes the diagnostic window source', async () => {
    const fixture = createFeedbackFixtureThumbnails();
    const rows = await fixture.direct([{ pid: 1, window_id: '123', visible: true, minimized: false }], new AbortController().signal);
    expect(rows).toHaveLength(1);
    expect(rows[0].image).toMatch(/^data:image\/jpeg;base64,/);
    const sources = await fixture.sources();
    expect(sources[0]).toMatchObject({ id: 'window:diagnostic-fixture:0' });
  });

  it('maps the diagnostic-error window to the synthetic CGS regression detail', async () => {
    const fixture = createFeedbackFixtureThumbnails();
    const rows = await fixture.direct([{ pid: 2, window_id: 'diagnostic-error', visible: true, minimized: false }]);
    expect(rows[0].image).toBeNull();
    expect(rows[0].detail).toContain('CGS_REQUIRE_INIT');
  });
});
