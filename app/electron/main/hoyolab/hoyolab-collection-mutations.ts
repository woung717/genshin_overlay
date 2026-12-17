// 수집/즐겨찾기 로컬 변경과 프로필 전환.
import { clearMinimapRoster, invalidateMarkerDataCaches, pushMarkers } from '../minimap/minimap-roster-push';
import { broadcast } from '../overlay/broadcast';
import { syncAppLabelFiltersToHoyolab } from './hoyolab-filter-push';
import { broadcastFiltersState, broadcastProfile } from '../runtime/profiles-progress';
import { S } from '../../main-state';

export function applyRemoteSnapshot(mapId: number, account: string, collected: number[]): number {
  let changed = 0;
  S.persist.atomic(() => {
    const result = S.persist.replaceCollectedFromRemote(mapId, account, collected);
    changed = result.changed;
    if (result.previous.length) S.persist.pushUndo({ kind: 'collected', map_id: mapId, entries: result.previous });
  });
  invalidateMarkerDataCaches();
  S.countsSignature = '';
  pushMarkers();
  return changed;
}

function applyCollectedTransaction(mapId: number, safeUpdates: Array<{ point_id: number; collected: boolean }>): void {
  S.persist.atomic(() => {
    const sourceRows: Array<{ point_id: number; collected: boolean; source: 'local' }> = [];
    const queuedOps: Array<{ point_id: number; action: 'mark' | 'unmark' }> = [];
    for (const update of safeUpdates) {
      sourceRows.push({ ...update, source: 'local' });
      queuedOps.push({ point_id: update.point_id, action: update.collected ? 'mark' : 'unmark' });
    }
    const uh = S.persist.applyCollected(mapId, sourceRows);
    S.persist.pushUndo({ kind: 'collected', map_id: mapId, entries: uh.previous });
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
  S.gestureTracker.invalidate('프로필 변경');
  S.profileEpoch++; S.profileSwitchedAt = Date.now();
  clearMinimapRoster();
  S.registeredMarkerKeys.clear(); S.currentMarkers = [];
  broadcast('markers:set', []);
  S.persist = next;
  S.sync.setProfile(next);
  S.hoyolabFilterSyncState.resetValues(S.persist.getLabelFilters());
  syncAppLabelFiltersToHoyolab(undefined, true);
  broadcastProfile();
  broadcastFiltersState();
  broadcast('panel:settings', S.persist.getSetting('panel', { opacity: 0.9, markerSize: 1, hideCollected: false }));
  broadcast('panel:collapse', S.persist.getSetting('panel.collapsed', false));
  pushMarkers();
}
