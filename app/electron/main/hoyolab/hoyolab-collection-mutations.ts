// 수집/즐겨찾기 로컬 변경과 프로필 전환.
import { clearCurrentMarkers, clearMinimapRoster, invalidateMarkerDataCaches, pushMarkers } from '../minimap/minimap-roster-push';
import { clearOverlayInputTargets } from '../overlay/overlay-input-targets';
import { syncAppLabelFiltersToHoyolab } from './hoyolab-filter-push';
import { broadcastProfile } from '../runtime/profiles-progress';
import { S } from '../../main-state';

export function applyRemoteSnapshot(mapId: number, account: string, collected: number[]): number {
  const result = S.persist.replaceCollectedFromRemote(mapId, account, collected);
  invalidateMarkerDataCaches();
  S.countsSignature = '';
  pushMarkers();
  return result.changed;
}

function applyCollectedTransaction(mapId: number, safeUpdates: Array<{ point_id: number; collected: boolean }>): void {
  S.persist.atomic(() => {
    const sourceRows: Array<{ point_id: number; collected: boolean; source: 'local' }> = [];
    const queuedOps: Array<{ point_id: number; action: 'mark' | 'unmark' }> = [];
    for (const update of safeUpdates) {
      sourceRows.push({ ...update, source: 'local' });
      queuedOps.push({ point_id: update.point_id, action: update.collected ? 'mark' : 'unmark' });
    }
    S.persist.applyCollected(mapId, sourceRows);
    S.persist.enqueue(queueAccount(), mapId, queuedOps);
  });
}

export function applyCollected(mapId: number, updates: Array<{ point_id: number; collected: boolean }>): { ok: boolean; applied: number } {
  if (!updates.length) return { ok: true, applied: 0 };
  // synthetic(음수) ID는 표시 전용이므로 어떤 경로에서도 수집 DB에 쓰지 않는다.
  const safeUpdates = updates.filter((u) => Number.isFinite(u.point_id) && u.point_id >= 0);
  if (!safeUpdates.length) return { ok: false, applied: 0 };
  applyCollectedTransaction(mapId, safeUpdates);
  S.sync.scheduleFlush(); pushMarkers();
  return { ok: true, applied: safeUpdates.length };
}

/** 로컬 변경을 큐에 넣을 때 사용하는 계정. 브라우저 계정 확인 전에도 보존하고, 전송은 확인 후에만 한다. */
export function queueAccount(): string | null {
  const profile = S.persist.profile();
  return profile.kind === 'sync' && profile.account_id ? profile.account_id : null;
}

export function switchProfile(id: string): void {
  const next = S.persist.activateProfile(id); // validates before invalidating existing state
  // 아직 필터를 저장한 적 없는 프로필이면 처음 실행과 같은 기본 필터를 적용한다.
  if (typeof next.ensureInitialLabelFilters === 'function') next.ensureInitialLabelFilters();
  S.gestureTracker.invalidate('프로필 변경');
  S.profileEpoch++; S.profileSwitchedAt = Date.now();
  clearMinimapRoster(false);
  clearOverlayInputTargets();
  clearCurrentMarkers();
  S.persist = next;
  S.sync.setProfile(next);
  S.hoyolabFilterSyncState.resetValues(S.persist.getLabelFilters());
  syncAppLabelFiltersToHoyolab(undefined, true);
  // 새 프로필 기준 마커 로스터만 계산하고, 창에는 아래 profile:changed 스냅샷 하나만 보낸다.
  pushMarkers(true, false);
  broadcastProfile();
}
