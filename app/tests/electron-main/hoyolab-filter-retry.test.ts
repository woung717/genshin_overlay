import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  state: {
    shuttingDown: false,
    fixtureMode: false,
    hoyolabFilterSyncRetryAttempts: { mapWindow: 0 },
    hoyolabFilterSyncState: null as unknown,
  },
  flush: vi.fn(async () => 570),
}));

vi.mock('electron', () => ({ WebContentsView: class {} }));
vi.mock('../../electron/main-state', () => ({ S: mocks.state }));
vi.mock('../../electron/data/db', () => ({ log: vi.fn() }));
vi.mock('../../electron/main/runtime/profiles-progress', () => ({ broadcastFiltersState: vi.fn() }));
vi.mock('../../electron/main/hoyolab/hoyolab-filter-push', () => ({
  flushHoyolabFilterPending: mocks.flush,
  warnHoyolabFilterSync: vi.fn(),
}));
vi.mock('../../electron/main/minimap/minimap-roster-push', () => ({ pushMarkers: vi.fn() }));
vi.mock('../../electron/main/panel/panel-preferences', () => ({ clearRegionOverrides: vi.fn() }));
vi.mock('../../electron/support/errorhandler', () => ({ logFailure: vi.fn() }));

import { HoyolabFilterSyncState } from '../../electron/hoyolab/hoyolab-filter-sync';
import { handleHoyolabFilterEvent } from '../../electron/main/hoyolab/hoyolab-filter-events';

const rows = [{ label_id: 46, visible: true }];

beforeEach(() => {
  mocks.flush.mockClear();
  mocks.state.shuttingDown = false;
  mocks.state.fixtureMode = false;
  mocks.state.hoyolabFilterSyncState = new HoyolabFilterSyncState();
  const sync = mocks.state.hoyolabFilterSyncState as HoyolabFilterSyncState;
  sync.reconcile('mapWindow', rows, 2);
  mocks.state.hoyolabFilterSyncRetryAttempts = { mapWindow: 2 };
});

describe('HoYoLAB filter event retry budget', () => {
  it('resets the shared-page retry counter after handling an event', async () => {
    await handleHoyolabFilterEvent('mapWindow', rows, [], 2, false);
    expect(mocks.state.hoyolabFilterSyncRetryAttempts).toEqual({ mapWindow: 0 });
    expect(mocks.flush).toHaveBeenCalledWith('mapWindow');
  });
});
