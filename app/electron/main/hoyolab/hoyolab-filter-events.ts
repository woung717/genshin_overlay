// HoYoLAB 페이지 마커 표시 선택 이벤트 동기화.
import { WebContentsView } from 'electron';
import { HoyolabFilterSource, sanitizeHoyolabLabelVisibilityRows, HoyolabLabelVisibility, collectHoyolabLabelFilterChanges } from '../../hoyolab/hoyolab-filter-sync';
import { log } from '../../data/db';
import { broadcastFiltersState } from '../runtime/profiles-progress';
import { flushHoyolabFilterPending, warnHoyolabFilterSync } from './hoyolab-filter-push';
import { pushMarkers } from '../minimap/minimap-roster-push';
import { clearRegionOverrides } from '../panel/panel-preferences';
import { logFailure } from '../../support/errorhandler';
import { S } from '../../main-state';

const LABEL_FILTER_SNAPSHOT_FAILURE_LOG_INTERVAL_MS = 5_000;
let lastLabelFilterSnapshotFailureLogAt = 0;

function logLabelFilterSnapshotFailure(error: unknown): null {
  const now = Date.now();
  if (now - lastLabelFilterSnapshotFailureLogAt >= LABEL_FILTER_SNAPSHOT_FAILURE_LOG_INTERVAL_MS) {
    lastLabelFilterSnapshotFailureLogAt = now;
    logFailure(S.db, 'warn', 'hoyolab-map', '마커 표시 선택 초기 읽기 실패', error);
  }
  return null;
}

/** 지도 페이지 준비 시점에 표시 선택 스냅샷을 한 번 읽어 베이스라인으로 병합한다(페이지 훅 유실 대비). */
export async function snapshotHoyolabManagerLabelFiltersOnce(view: WebContentsView): Promise<void> {
  if (S.shuttingDown || S.fixtureMode || S.hoyolabView !== view || !S.hoyolabManagerReady) return;
  const labelsResponse = await S.sync.readLabelFilters(8000).catch(logLabelFilterSnapshotFailure);
  if (!labelsResponse?.ok || S.hoyolabView !== view || !S.hoyolabManagerReady) return;
  const rawMapId = Number(labelsResponse.page_map_id);
  enqueueHoyolabFilterEvent(
    'mapWindow', labelsResponse.labels, labelsResponse.groups,
    Number.isSafeInteger(rawMapId) && rawMapId > 0 ? rawMapId : null,
    true,
  );
}

export function enqueueHoyolabFilterEvent(
  source: HoyolabFilterSource,
  rowsInput: unknown,
  groupsInput: unknown,
  pageMapId: number | null,
  baseline = false,
): void {
  S.hoyolabFilterSyncChain = S.hoyolabFilterSyncChain
    .then(() => handleHoyolabFilterEvent(source, rowsInput, groupsInput, pageMapId, baseline))
    .catch((error) => warnHoyolabFilterSync('마커 표시 선택 동기화 실패', error));
}

/**
 * 같은 지도 페이지에서 온 표시 선택 스냅샷을 기준에 병합하고, 앱 저장 필터와
 * 기준이 어긋난 항목을 그 페이지에 다시 맞춘다. 이벤트는 체인으로 직렬화한다.
 * 앱이 적용한 값의 되돌림 이벤트는 기준과 같아 변경으로 잡히지 않는다.
 */
export async function handleHoyolabFilterEvent(
  source: HoyolabFilterSource,
  rowsInput: unknown,
  groupsInput: unknown,
  pageMapId: number | null,
  baseline: boolean,
): Promise<void> {
  if (S.shuttingDown || S.fixtureMode) return;
  const rows = sanitizeHoyolabLabelVisibilityRows(rowsInput);
  if (!rows.length) return;
  const groups = sanitizeHoyolabLabelVisibilityRows(groupsInput);
  S.hoyolabFilterSyncRetryAttempts[source] = 0;
  const { changed } = S.hoyolabFilterSyncState.reconcile(source, rows, pageMapId, baseline);
  const notes: string[] = [];
  if (changed.length) notes.push(`${source} ${changed.length}건`);
  const persisted = persistHoyolabPageFilterChanges(changed, groups);
  if (persisted) {
    broadcastFiltersState();
    pushMarkers();
    notes.push(`앱 필터 ${persisted}건 반영`);
  }
  const appliedSelf = await flushHoyolabFilterPending(source);
  if (appliedSelf) notes.push(`${source} ${appliedSelf}건 적용`);
  if (notes.length) log(S.db, 'info', 'hoyolab-map', `마커 표시 선택 실시간 동기화: ${notes.join(', ')}`);
}

/** 페이지에서 실제로 바뀐 종류/그룹 표시값을 앱 프로필 필터에 저장한다. */
export function persistHoyolabPageFilterChanges(
  changed: readonly HoyolabLabelVisibility[],
  groups: readonly HoyolabLabelVisibility[],
): number {
  if (!changed.length) return 0;
  let touchedGroups: HoyolabLabelVisibility[] = [];
  if (groups.length) {
    const names = S.persist.labelNames();
    const parents = new Set<number>();
    for (const row of changed) {
      const parentId = names.get(row.label_id)?.parent_id;
      if (typeof parentId === 'number' && Number.isSafeInteger(parentId) && parentId > 0) parents.add(parentId);
    }
    touchedGroups = groups.filter((group) => parents.has(group.label_id));
  }
  const updates = collectHoyolabLabelFilterChanges(S.persist.getLabelFilters(), changed, touchedGroups);
  if (!updates.length) return 0;
  S.persist.atomic(() => {
    for (const row of updates) S.persist.setLabelFilter(row.label_id, row.visible);
  });
  // 페이지에서 종류를 직접 바꿨으니 그 라벨의 지역별 예외도 지운다(filters:set과 같은 규칙).
  clearRegionOverrides(updates.map((row) => row.label_id));
  return updates.length;
}
