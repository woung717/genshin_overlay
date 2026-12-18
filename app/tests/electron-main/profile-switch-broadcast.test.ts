// Profile switch computes the new marker roster and publishes one profile:changed snapshot.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  state: {
    shuttingDown: false,
    profileEpoch: 2,
    profileSwitchedAt: 0,
    persist: null as unknown,
    gestureTracker: { invalidate: vi.fn() },
    sync: { setProfile: vi.fn() },
    hoyolabFilterSyncState: { resetValues: vi.fn() },
  },
  broadcastProfile: vi.fn(),
  syncFilters: vi.fn(),
  clearMinimapRoster: vi.fn(),
  clearCurrentMarkers: vi.fn(),
  clearOverlayInputTargets: vi.fn(),
  invalidateMarkerDataCaches: vi.fn(),
  pushMarkers: vi.fn(),
}));

vi.mock('../../electron/main-state', () => ({ S: mocks.state }));
vi.mock('../../electron/main/runtime/profiles-progress', () => ({ broadcastProfile: mocks.broadcastProfile }));
vi.mock('../../electron/main/hoyolab/hoyolab-filter-push', () => ({ syncAppLabelFiltersToHoyolab: mocks.syncFilters }));
vi.mock('../../electron/main/minimap/minimap-roster-push', () => ({
  clearMinimapRoster: mocks.clearMinimapRoster,
  clearCurrentMarkers: mocks.clearCurrentMarkers,
  invalidateMarkerDataCaches: mocks.invalidateMarkerDataCaches,
  pushMarkers: mocks.pushMarkers,
}));
vi.mock('../../electron/main/overlay/overlay-input-targets', () => ({ clearOverlayInputTargets: mocks.clearOverlayInputTargets }));

import { switchProfile } from '../../electron/main/hoyolab/hoyolab-collection-mutations';

let activateProfile: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  const nextPersist = {
    getLabelFilters: vi.fn(() => new Map([[46, false]])),
  };
  activateProfile = vi.fn(() => nextPersist);
  mocks.state.profileEpoch = 2;
  mocks.state.profileSwitchedAt = 0;
  mocks.state.persist = {
    activateProfile,
    getLabelFilters: vi.fn(() => new Map()),
  };
});

describe('switchProfile', () => {
  it('computes the roster silently and emits a single profile snapshot', () => {
    switchProfile('profile-2');

    expect(activateProfile).toHaveBeenCalledWith('profile-2');
    expect(mocks.state.profileEpoch).toBe(3);
    expect(mocks.state.gestureTracker.invalidate).toHaveBeenCalledWith('프로필 변경');
    expect(mocks.clearMinimapRoster).toHaveBeenCalledWith(false);
    expect(mocks.clearOverlayInputTargets).toHaveBeenCalledTimes(1);
    expect(mocks.clearCurrentMarkers).toHaveBeenCalledTimes(1);
    expect(mocks.state.sync.setProfile).toHaveBeenCalledTimes(1);
    expect(mocks.state.hoyolabFilterSyncState.resetValues).toHaveBeenCalledTimes(1);
    expect(mocks.syncFilters).toHaveBeenCalledWith(undefined, true);
    expect(mocks.pushMarkers).toHaveBeenCalledWith(true, false);
    expect(mocks.broadcastProfile).toHaveBeenCalledTimes(1);
  });
});
