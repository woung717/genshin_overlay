import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  minimapAnchor: null as null | { mapId: number; floor: number | null; x: number; y: number },
  minimapAnchorSource: null as null | string,
  minimapAnchorPending: false,
  minimapRebasePending: null as null | { dx: number; dy: number },
  minimapHoldUntil: 0,
  minimapTrack: null as null | { dx: number; dy: number },
}));

vi.mock('../../electron/main-state', () => ({ S: state }));
vi.mock('../../electron/main/minimap/minimap-roster-push', () => ({ invalidateMarkerDataCaches: vi.fn() }));

import {
  clearMinimapAnchorPending,
  dropMinimapAnchorForScopeChange,
} from '../../electron/main/minimap/minimap-anchor-state';

beforeEach(() => {
  state.minimapAnchor = { mapId: 2, floor: null, x: 100, y: 200 };
  state.minimapAnchorSource = 'manual';
  state.minimapAnchorPending = true;
  state.minimapRebasePending = { dx: 4, dy: 5 };
  state.minimapHoldUntil = 999;
  state.minimapTrack = { dx: 10, dy: 20 };
});

describe('minimap anchor lifecycle helpers', () => {
  it('drops anchor, source, track, and stale pending state on scope changes', () => {
    dropMinimapAnchorForScopeChange();
    expect(state).toMatchObject({
      minimapAnchor: null,
      minimapAnchorSource: null,
      minimapAnchorPending: true,
      minimapRebasePending: null,
      minimapHoldUntil: 0,
      minimapTrack: null,
    });
  });

  it('clears pending/rebase/hold after verifying an anchor without touching the anchor', () => {
    clearMinimapAnchorPending();
    expect(state).toMatchObject({
      minimapAnchor: { mapId: 2, floor: null, x: 100, y: 200 },
      minimapAnchorSource: 'manual',
      minimapAnchorPending: false,
      minimapRebasePending: null,
      minimapHoldUntil: 0,
      minimapTrack: { dx: 10, dy: 20 },
    });
  });
});
