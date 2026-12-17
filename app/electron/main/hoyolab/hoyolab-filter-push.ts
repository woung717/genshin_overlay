// 앱 필터 변경을 HoYoLAB 페이지에 밀어 넣고 재시도한다.
import { log } from '../../data/db';
import type { HoyolabFilterSource, HoyolabLabelVisibility } from '../../hoyolab/hoyolab-filter-sync';
import { HOYOLAB_FILTER_SYNC_RETRY_MS } from '../../hoyolab/hoyolab-filter-sync';
import { applyHoyolabFilterRows } from './hoyolab-filter-apply';
import { S } from '../../main-state';

function filterRowsForLabelIds(labelIds: readonly number[], stored: Map<number, boolean>): HoyolabLabelVisibility[] {
  const rows: HoyolabLabelVisibility[] = [];
  const seen = new Set<number>();
  for (const id of labelIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    const visible = stored.get(id);
    if (visible !== undefined) rows.push({ label_id: id, visible });
  }
  return rows;
}

function allDefaultFilterRows(stored: Map<number, boolean>): HoyolabLabelVisibility[] {
  // 프로필 전환처럼 앱의 유효 필터 전체를 기준으로 삼아야 할 때는
  // 저장되지 않은 종류도 기본값(켜짐)으로 포함한다.
  const rows: HoyolabLabelVisibility[] = [];
  const seen = new Set<number>();
  for (const id of S.persist.labelNames().keys()) {
    seen.add(id);
    rows.push({ label_id: id, visible: stored.get(id) ?? true });
  }
  for (const [id, visible] of stored) {
    if (!seen.has(id)) rows.push({ label_id: id, visible });
  }
  return rows;
}

/**
 * 앱에서 바꾼 종류 필터를 기준에 바로 반영하고, 열려 있는 HoYoLAB 페이지에 적용한다.
 * 페이지 관찰값이 아직 없으면(로딩 중) 베이스라인 이벤트 때 기준과 다른 부분만 적용된다.
 */
export function syncAppLabelFiltersToHoyolab(labelIds?: readonly number[], includeDefaults = false): void {
  if (S.shuttingDown || S.fixtureMode) return;
  const stored = S.persist.getLabelFilters();
  let rows: HoyolabLabelVisibility[];
  if (labelIds) rows = filterRowsForLabelIds(labelIds, stored);
  else if (includeDefaults) rows = allDefaultFilterRows(stored);
  else rows = [...stored.entries()].map(([label_id, visible]) => ({ label_id, visible }));
  if (!rows.length) return;
  S.hoyolabFilterSyncState.setValues(rows);
  if (S.hoyolabMapWin && !S.hoyolabMapWin.isDestroyed()) enqueueHoyolabFilterFlush('mapWindow');
}

export function scheduleHoyolabFilterRetry(source: HoyolabFilterSource): void {
  if (S.hoyolabFilterSyncRetryAttempts[source] >= 3 || S.hoyolabFilterSyncRetryTimers[source]) return;
  S.hoyolabFilterSyncRetryAttempts[source] += 1;
  S.hoyolabFilterSyncRetryTimers[source] = setTimeout(() => {
    S.hoyolabFilterSyncRetryTimers[source] = undefined;
    enqueueHoyolabFilterFlush(source);
  }, HOYOLAB_FILTER_SYNC_RETRY_MS);
}

/** 기준과 어긋난 행을 한 페이지에 적용한다. 실패하면 짧은 간격으로 최대 3번 재시도한다. */
export async function flushHoyolabFilterPending(source: HoyolabFilterSource): Promise<number> {
  const rows = S.hoyolabFilterSyncState.pendingFor(source);
  if (!rows.length) return 0;
  const ok = await applyHoyolabFilterRows(source, rows);
  if (ok) {
    S.hoyolabFilterSyncState.confirmApplied(source, rows);
    S.hoyolabFilterSyncRetryAttempts[source] = 0;
    const pending = S.hoyolabFilterSyncRetryTimers[source];
    if (pending) {
      clearTimeout(pending);
      S.hoyolabFilterSyncRetryTimers[source] = undefined;
    }
    return rows.length;
  }
  warnHoyolabFilterSync(`마커 표시 선택 적용 실패 source=${source} rows=${rows.length} (재시도 예약)`);
  scheduleHoyolabFilterRetry(source);
  return 0;
}

export function enqueueHoyolabFilterFlush(source: HoyolabFilterSource): void {
  S.hoyolabFilterSyncChain = S.hoyolabFilterSyncChain
    .then(async () => { await flushHoyolabFilterPending(source); })
    .catch((error) => warnHoyolabFilterSync(`마커 표시 선택 적용 실패: ${String(error).slice(0, 180)}`));
}

export function warnHoyolabFilterSync(message: string): void {
  if (Date.now() - S.hoyolabFilterSyncErrorLogAt <= 10_000) return;
  S.hoyolabFilterSyncErrorLogAt = Date.now();
  try { log(S.db, 'warn', 'hoyolab-map', message); } catch { /* ignore */ }
}
