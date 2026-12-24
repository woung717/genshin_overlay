// HoYoLAB 관리 창 상태/계정 확인/준비 대기.
import { broadcastHoyolabMapState } from './window/hoyolab-map-state';
import { invalidateHoyolabAreaSelection } from './window/hoyolab-map-tracking';
import { broadcastProfile } from '../runtime/profiles-progress';
import { hoyolabPageAlive } from './hoyolab-detail-fetch';
import type { HoyolabAccountRefreshResult } from '../../main-types';
import { S } from '../../main-state';

/** 관리 창 어댑터는 HoYoLAB 인터랙티브 지도 페이지에서만 동작한다. */
export function isHoyolabManagerMapUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:'
      && parsed.hostname === 'act.hoyolab.com'
      && parsed.pathname.startsWith('/ys/app/interactive-map/');
  } catch {
    return false;
  }
}

/** HoYoLAB 페이지 전환/실패 시 공통으로 초기화하는 매니저·브리지 상태. */
export function resetHoyolabPageLifecycle(loading: boolean): void {
  stopHoyolabAccountPolling();
  S.hoyolabManagerReady = false;
  S.hoyolabManagerLoading = loading;
  S.hoyolabManagerLastError = null;
  S.hoyolabMapBridgeReady = false;
  S.hoyolabMapPageReady = false;
  if (S.sync) S.sync.clearTransport();
  S.hoyolabFilterSyncState.resetSource('mapWindow');
  clearHoyolabMapAccountState();
}

export function failHoyolabManagerReady(error: string): void {
  resetHoyolabPageLifecycle(false);
  S.hoyolabManagerLastError = error;
  resolveHoyolabManagerWaiters(false);
  broadcastHoyolabMapState(true);
}

export function resolveHoyolabManagerWaiters(ok: boolean): void {
  for (const waiter of [...S.hoyolabManagerReadyWaiters]) waiter.resolve(ok);
}

/** 관리 창의 실제 로그인 계정을 확인해 지도/동기화 상태에 반영한다. */
export async function refreshHoyolabMapAccount(source: 'manager' | 'manual' = 'manual'): Promise<HoyolabAccountRefreshResult> {
  const result = await S.sync.fetchAccount();
  if (!result) {
    const error = S.sync.status.last_error ?? 'HoYoLAB 관리 창 계정 응답이 없습니다.';
    if (source === 'manager') {
      clearHoyolabMapAccountState();
      broadcastHoyolabMapState(true);
    }
    return { ok: false, error };
  }
  if (!result.ok) {
    clearHoyolabMapAccountState();
    S.hoyolabMapLastError = result.error ?? 'HoYoLAB 계정 확인 실패';
    broadcastHoyolabMapState(true);
    return { ok: false, error: S.hoyolabMapLastError };
  }
  if (!result.account) {
    clearHoyolabMapAccountState();
    broadcastHoyolabMapState(true);
    return {
      ok: false,
      error: result.diagnostic
        ? `HoYoLAB에 로그인되어 있지 않습니다. (${result.diagnostic.slice(0, 120)})`
        : 'HoYoLAB에 로그인되어 있지 않습니다. 관리 창에서 로그인한 뒤 다시 확인해야 합니다.',
    };
  }
  S.hoyolabMapAccount = result.account;
  S.hoyolabMapAccountName = result.account_name ?? null;
  S.hoyolabMapSessionSource = 'manager';
  S.hoyolabMapLastError = null;
  // 현재 프로필이 로컬이고 이 계정에 연결된 다른 프로필이 없으면 자동으로 연결한다.
  try {
    if (S.persist.profile().kind === 'local') {
      S.persist.linkProfile(result.account);
      broadcastProfile();
    }
  } catch {
    // 다른 프로필이 이미 연결한 계정이면 자동 연결하지 않는다.
  }
  broadcastHoyolabMapState(true);
  return { ok: true, account: result.account, name: result.account_name ?? null };
}

export function clearHoyolabMapAccountState(): void {
  S.hoyolabMapAccount = null;
  S.hoyolabMapAccountName = null;
  S.hoyolabMapSessionSource = null;
}

const HOYOLAB_ACCOUNT_POLL_MS = 5_000;
let lastAccountPollFailureLogAt = 0;

function syncPanelPollingVisible(): boolean {
  if (!S.hoyolabSyncPanelVisible) return false;
  const win = S.mainWin;
  return Boolean(win && !win.isDestroyed() && win.isVisible() && !win.isMinimized());
}

export async function pollHoyolabAccountSession(): Promise<void> {
  if (S.shuttingDown || S.fixtureMode || !S.hoyolabManagerReady || !hoyolabPageAlive() || S.hoyolabAccountPollBusy) return;
  if (!syncPanelPollingVisible()) return;
  S.hoyolabAccountPollBusy = true;
  try {
    const result = await refreshHoyolabMapAccount('manager');
    if (result.ok) S.sync.scheduleFlush();
  } catch (error) {
    const now = Date.now();
    if (now - lastAccountPollFailureLogAt >= 60_000) {
      lastAccountPollFailureLogAt = now;
      S.hoyolabMapLastError = error instanceof Error ? error.message : String(error);
      broadcastHoyolabMapState(true);
    }
  } finally {
    S.hoyolabAccountPollBusy = false;
  }
}

export function setHoyolabSyncPanelVisible(visible: boolean): void {
  S.hoyolabSyncPanelVisible = visible;
  if (visible) void pollHoyolabAccountSession();
}

/** 지도 페이지가 준비된 동안 로그인 세션을 주기적으로 확인해 상태 표시를 갱신한다. */
export function startHoyolabAccountPolling(): void {
  if (S.fixtureMode || S.hoyolabAccountPollTimer) return;
  S.hoyolabAccountPollTimer = setInterval(() => { void pollHoyolabAccountSession(); }, HOYOLAB_ACCOUNT_POLL_MS);
}

export function stopHoyolabAccountPolling(): void {
  if (S.hoyolabAccountPollTimer) {
    clearInterval(S.hoyolabAccountPollTimer);
    S.hoyolabAccountPollTimer = undefined;
  }
  S.hoyolabAccountPollBusy = false;
}

/** 페이지 지역 목록/선택 상태를 초기화한다. 페이지가 새로 로드되면 다시 읽는다. */
export function resetHoyolabMapAreas(): void {
  S.hoyolabFilterSyncState.resetSource('mapWindow');
  S.hoyolabMapAreas = null;
  S.hoyolabMapAreasAt = 0;
  S.hoyolabMapAreasRetryAt = 0;
  invalidateHoyolabAreaSelection();
  S.hoyolabMapAreaErrorAt = 0;
}

function registerManagerWaiter(timeoutMs: number, resolve: (ok: boolean) => void): void {
  const waiter: { timer?: NodeJS.Timeout; resolve: (ok: boolean) => void } = {
    resolve: (ok: boolean) => {
      if (waiter.timer) clearTimeout(waiter.timer);
      S.hoyolabManagerReadyWaiters.delete(waiter);
      resolve(ok);
    },
  };
  waiter.timer = setTimeout(() => waiter.resolve(false), timeoutMs);
  S.hoyolabManagerReadyWaiters.add(waiter);
}

export function waitForHoyolabManagerReady(_owner: unknown, timeoutMs = 20000): Promise<boolean> {
  if (!hoyolabPageAlive()) return Promise.resolve(false);
  if (S.hoyolabManagerReady) return Promise.resolve(true);
  return new Promise((resolve) => {
    registerManagerWaiter(timeoutMs, resolve);
  });
}
