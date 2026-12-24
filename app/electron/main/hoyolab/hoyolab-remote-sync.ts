// HoYoLAB 원격 스냅샷/차이 계산/계정 확인.
import { log } from '../../data/db';
import type { RemoteSnapshotReuse } from '../../hoyolab/hoyolab';
import { broadcastInputState } from '../overlay/overlay-input';
import type { RemoteSnapshotResult } from '../../main-types';
import { S } from '../../main-state';

export async function ensureWritableAccount(): Promise<string | null> {
  const profile = S.persist.profile();
  if (profile.kind !== 'sync' || !profile.account_id) return null;
  let status = S.sync.status;
  if (!status.account_known) {
    await S.sync.fetchAccount();
    status = S.sync.status;
  }
  return status.account_known && status.account === profile.account_id ? profile.account_id : null;
}

export function syncTargetMapId(): number | null {
  // 게임 지도가 닫혀 있어도 HoYoLAB 탭이 보고 있는 지도를 대상으로 삼는다.
  return S.currentMapId ?? S.manualMapId ?? S.sync.pageMapId;
}

type RemoteRefreshResult = Awaited<ReturnType<typeof S.sync.refreshRemote>>;

function remoteSnapshotFailure(result: RemoteRefreshResult): string | null {
  if (!result) {
    // null은 '관리 창 미준비'와 '응답 시간 초과' 둘 다 될 수 있다. 상태로 구분해 안내한다.
    return S.sync.status.state === 'disconnected'
      ? 'HoYoLAB 관리 창이 준비되지 않았습니다. 설정 창에서 HoYoLAB 관리 창을 열고 로그인해야 합니다.'
      : 'HoYoLAB 관리 창 응답이 없습니다. 관리 창 상태를 확인한 뒤 다시 시도해야 합니다.';
  }
  if (!result.ok) return result.error ?? 'HoYoLAB 조회 실패';
  if (!result.account) return 'HoYoLAB 로그인 계정을 확인하지 못했습니다. HoYoLAB 지도창에서 로그인해야 합니다.';
  if (!result.complete) return '원격 수집 목록이 완전한 스냅샷으로 확인되지 않아 덮어쓰지 않았습니다.';
  return null;
}

/** 현재 지도의 원격 marked 스냅샷만 읽는다(좌표 생략). 완전한 응답만 반환한다.
 *  reuse: 확인 대화상자에 보여준 직전 sync:diff 스냅샷 — 같은 것을 적용하기 위해
 *  두 번째 원격 읽기(최대 수십 초)를 건너뛴다. 검증은 parseReusableSnapshot이 한다. */
export async function remoteCollectedSnapshot(reuse: RemoteSnapshotReuse | null = null): Promise<RemoteSnapshotResult> {
  if (reuse) {
    log(S.db, 'info', 'sync', `원격 상태 재사용 map=${reuse.mapId} collected=${reuse.collected.length} (${Math.round((Date.now() - reuse.at) / S.MS_PER_SECOND)}초 전 스냅샷)`);
    return { ok: true, mapId: reuse.mapId, account: reuse.account, collected: reuse.collected };
  }
  // 게임/수동 지도가 없으면 HoYoLAB 관리 창의 현재 지도와 계정을 먼저 새로 확인한다.
  // 관리 창에서 지도를 바꾼 경우에도 이전 지도 ID로 조회하지 않는다.
  if (S.currentMapId == null && S.manualMapId == null) {
    await S.sync.fetchAccount();
  }
  const mapId = syncTargetMapId();
  if (mapId == null) {
    return { ok: false, error: 'HoYoLAB 관리 창에서 현재 지도를 확인하지 못했습니다. 관리 창의 지도 페이지가 열린 뒤 다시 시도해야 합니다.' };
  }
  const startedAt = Date.now();
  log(S.db, 'info', 'sync', `원격 상태 읽기 요청 map=${mapId} (HoYoLAB 관리 창 경유)`);
  const snapshotResponse = await S.sync.refreshRemote(mapId, null, null, 'manual_refresh', false);
  const error = remoteSnapshotFailure(snapshotResponse);
  if (error) return { ok: false, error };
  if (!snapshotResponse || !snapshotResponse.account) return { ok: false, error: 'HoYoLAB 로그인 계정을 확인하지 못했습니다. HoYoLAB 지도창에서 로그인해야 합니다.' };
  log(S.db, 'info', 'sync', `원격 상태 읽기 완료 map=${mapId} collected=${(snapshotResponse.collected ?? []).length} elapsed=${Date.now() - startedAt}ms`);
  return { ok: true, mapId, account: snapshotResponse.account, collected: snapshotResponse.collected ?? [] };
}

export function remoteDiff(mapId: number, collected: number[]): { changed: number; mark: number; unmark: number } {
  const remote = new Set(collected);
  const local = S.persist.getCollected(mapId);
  let mark = 0;
  let unmark = 0;
  for (const id of local) if (!remote.has(id)) mark += 1;
  for (const id of remote) if (!local.has(id)) unmark += 1;
  return { changed: mark + unmark, mark, unmark };
}
