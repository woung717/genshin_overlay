// HoYoLAB 관리 창 상태/계정 확인/준비 대기.
import { broadcastHoyolabMapState } from './window/hoyolab-map-state';
import { invalidateHoyolabAreaSelection } from './window/hoyolab-map-tracking';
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
        : 'HoYoLAB에 로그인되어 있지 않습니다. 관리 창에서 로그인한 뒤 다시 확인해 주세요.',
    };
  }
  S.hoyolabMapAccount = result.account;
  S.hoyolabMapAccountName = result.account_name ?? null;
  S.hoyolabMapSessionSource = 'manager';
  S.hoyolabMapLastError = null;
  broadcastHoyolabMapState(true);
  return { ok: true, account: result.account, name: result.account_name ?? null };
}

export function clearHoyolabMapAccountState(): void {
  S.hoyolabMapAccount = null;
  S.hoyolabMapAccountName = null;
  S.hoyolabMapSessionSource = null;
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
