// Shared-page filter writes are used by manual push and chain failures log full error details.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  write: vi.fn(),
  log: vi.fn(),
  logFailure: vi.fn(),
  state: {
    shuttingDown: false,
    fixtureMode: false,
    hoyolabFilterSyncErrorLogAt: 0,
    hoyolabFilterSyncChain: Promise.resolve() as Promise<unknown>,
    hoyolabFilterSyncRetryAttempts: { mapWindow: 0 },
    hoyolabFilterSyncRetryTimers: { mapWindow: undefined as NodeJS.Timeout | undefined },
    hoyolabFilterSyncState: null as unknown,
    persist: null as unknown,
  },
}));

vi.mock('../../electron/main-state', () => ({ S: mocks.state }));
vi.mock('../../electron/data/db', () => ({ log: mocks.log }));
vi.mock('../../electron/support/errorhandler', () => ({ logFailure: mocks.logFailure }));
vi.mock('../../electron/main/hoyolab/hoyolab-filter-apply', () => ({
  writeHoyolabMapWindowLabelFilters: mocks.write,
}));

import { HoyolabFilterSyncState } from '../../electron/hoyolab/hoyolab-filter-sync';
import {
  enqueueHoyolabFilterFlush,
  pushAllAppLabelFiltersToHoyolab,
  warnHoyolabFilterSync,
} from '../../electron/main/hoyolab/hoyolab-filter-push';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.state.shuttingDown = false;
  mocks.state.fixtureMode = false;
  mocks.state.hoyolabFilterSyncErrorLogAt = 0;
  mocks.state.hoyolabFilterSyncChain = Promise.resolve();
  mocks.state.hoyolabFilterSyncRetryAttempts = { mapWindow: 0 };
  mocks.state.hoyolabFilterSyncRetryTimers = { mapWindow: undefined };
  mocks.state.hoyolabFilterSyncState = new HoyolabFilterSyncState();
  mocks.state.persist = {
    getLabelFilters: vi.fn(() => new Map([[46, false]])),
    labelNames: vi.fn(() => new Map([
      [46, { name: '상자', parent_id: 3 }],
      [47, { name: '신상', parent_id: 3 }],
    ])),
  };
});

describe('HoYoLAB filter push', () => {
  it('pushes all effective app filters through the shared-page write path', async () => {
    const response = { ok: true, considered: 2, changed: 1, page_map_id: 2 };
    mocks.write.mockResolvedValue(response);

    const result = await pushAllAppLabelFiltersToHoyolab();

    expect(mocks.write).toHaveBeenCalledWith([
      { label_id: 46, visible: false },
      { label_id: 47, visible: true },
    ]);
    expect(result).toEqual({
      filters: [
        { label_id: 46, visible: false },
        { label_id: 47, visible: true },
      ],
      response,
    });
    const sync = mocks.state.hoyolabFilterSyncState as HoyolabFilterSyncState;
    expect(sync.valueFor(46)).toBe(false);
    expect(sync.valueFor(47)).toBe(true);
  });

  it('passes caught errors as objects to logFailure instead of formatted strings', async () => {
    const error = new Error('chain failed', { cause: new Error('root cause') });
    mocks.state.hoyolabFilterSyncChain = Promise.reject(error);

    enqueueHoyolabFilterFlush('mapWindow');
    await mocks.state.hoyolabFilterSyncChain;
    expect(mocks.logFailure).toHaveBeenCalledWith(
      mocks.state.db,
      'warn',
      'hoyolab-map',
      '마커 표시 선택 적용 실패',
      error,
    );
  });

  it('throttles warn helper and keeps the original error object', () => {
    const error = new Error('write failed');
    warnHoyolabFilterSync('마커 표시 선택 적용 실패', error);
    expect(mocks.logFailure).toHaveBeenCalledWith(
      undefined,
      'warn',
      'hoyolab-map',
      '마커 표시 선택 적용 실패',
      error,
    );
  });
});
