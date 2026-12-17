// 페이지 핀/언핀(수집 marked) 상태 감지, 실시간 동기화, 페이지 아이콘 반영.
import {
  PAGE_RESYNC_MS,
  hasRecentUserInput,
  isMapBridgePresent,
  isRecord,
  post,
} from './core';
import { getMarkedRecords } from './data';
import { buildApplyMarkedErrorResponse } from './responses';
import type { MarkedChange, MarkedPointState, MarkedRecord, PageSyncResult, VueLike } from './types';
import { currentPageMapId, findMapComponent, findMarkStatusComponent, findVueRoot } from './vue';

let pinWatchStore: VueLike['$store'] | null = null;
let pinSnapshot: Map<number, MarkedPointState> | null = null;
let suppressPinWatch = false;
let pageResyncTimer: ReturnType<typeof setTimeout> | undefined;
const MAX_MARKED_CHANGES = 5_000;

function snapshotMarkedState(list: unknown): Map<number, MarkedPointState> {
  const map = new Map<number, MarkedPointState>();
  if (!Array.isArray(list)) return map;
  for (const row of list) {
    if (!isRecord(row)) continue;
    const pointId = Number(row.point_id);
    if (!Number.isSafeInteger(pointId) || pointId <= 0) continue;
    const labelId = Number(row.label_id);
    const recordId = Number(row.id);
    map.set(pointId, {
      point_id: pointId,
      ...(Number.isSafeInteger(labelId) && labelId > 0 ? { label_id: labelId } : {}),
      ...(Number.isSafeInteger(recordId) && recordId > 0 ? { id: recordId } : {}),
    });
  }
  return map;
}

function closeMapPopup(component: VueLike | null): boolean {
  const map = component?.map;
  if (!map || typeof map.closePopup !== 'function') return false;
  map.closePopup();
  return true;
}

function closeMarkerPopups(component: VueLike | null): void {
  for (const item of component?.markerList ?? []) {
    const marker = item?.marker;
    if (!marker || typeof marker.closePopup !== 'function') continue;
    try {
      if (typeof marker.isPopupOpen === 'function' && !marker.isPopupOpen()) continue;
      marker.closePopup();
    } catch {
      /* 개별 마커 실패는 무시 */
    }
  }
}

function closeMarkerPopup(root: VueLike | null): void {
  // 핀/언핀 버튼은 마커 말풍선 안에 있다. 사이트가 상태를 갱신하면 말풍선이
  // 지도를 가리지 않도록 Leaflet 팝업을 닫는다(모바일 팝업도 popupclose에서 정리됨).
  try {
    const mapId = currentPageMapId() ?? 0;
    const component = findMarkStatusComponent(root, mapId, []) ?? findMapComponent(root, mapId);
    if (closeMapPopup(component)) return;
    closeMarkerPopups(component);
  } catch {
    /* 팝업 정리 실패는 무시 */
  }
}

function emitPinDiff(next: Map<number, MarkedPointState>): void {
  if (!pinSnapshot) { pinSnapshot = next; return; }
  const mapId = currentPageMapId();
  if (mapId === null || !Number.isSafeInteger(mapId) || mapId <= 0) { pinSnapshot = next; return; }
  // 페이지 초기 로딩/재조회로 전체 목록이 들어오는 커밋은 사용자 핀 변경이 아니다.
  // 사용자 클릭 직후의 변경만 다른 페이지에 전파한다(쓰기 어댑터의 갱신은 suppress로 제외).
  if (!hasRecentUserInput()) { pinSnapshot = next; return; }
  let changed = false;
  for (const [pointId, row] of next) {
    if (pinSnapshot.has(pointId)) continue;
    changed = true;
    post({
      type: 'pin_changed',
      map_id: mapId,
      point_id: pointId,
      marked: true,
      ...(row.label_id ? { label_id: row.label_id } : {}),
      ...(row.id ? { record_id: row.id } : {}),
    });
  }
  for (const pointId of pinSnapshot.keys()) {
    if (!next.has(pointId)) {
      changed = true;
      post({ type: 'pin_changed', map_id: mapId, point_id: pointId, marked: false });
    }
  }
  pinSnapshot = next;
  if (changed) closeMarkerPopup(findVueRoot());
}

export function ensurePinWatch(): boolean {
  if (isMapBridgePresent()) return true;
  try {
    const root = findVueRoot();
    const store = root?.$store;
    if (!store || typeof store.subscribe !== 'function') return false;
    if (pinWatchStore === store) return true;
    pinWatchStore = store;
    const initial = store.state?.markPointList;
    pinSnapshot = Array.isArray(initial) ? snapshotMarkedState(initial) : null;
    store.subscribe((mutation, state) => {
      try {
        if (!mutation || mutation.type !== 'updateMarkPointList') return;
        const list = Array.isArray(state?.markPointList) ? state.markPointList : pinWatchStore?.state?.markPointList;
        const next = snapshotMarkedState(list);
        if (suppressPinWatch) { pinSnapshot = next; return; }
        emitPinDiff(next);
      } catch { /* 페이지 이벤트 실패는 무시 */ }
    });
    return true;
  } catch {
    return false;
  }
}

function buildMarkedLookup(next: MarkedPointState[]): Map<number, number> {
  const marked = new Map<number, number>();
  for (const row of next) {
    const pointId = Number(row.point_id);
    if (!Number.isSafeInteger(pointId) || pointId <= 0) continue;
    marked.set(pointId, Number(row.id) || 1);
  }
  return marked;
}

function applyMarkerItem(item: { id?: number; marker?: NonNullable<VueLike['markerList']>[number]['marker'] }, marked: Map<number, number>): void {
  const marker = item.marker;
  if (!marker || typeof marker.setMarkedState !== 'function') return;
  const pointId = Number(item.id);
  if (marked.has(pointId)) {
    if (!marker.marked) marker.setMarkedState('marked', marked.get(pointId));
    return;
  }
  if (marker.marked) marker.setMarkedState('default');
}

function applyMarkedListToComponent(component: VueLike | null, next: MarkedPointState[]): number {
  const marked = buildMarkedLookup(next);
  const markerList = component?.markerList ?? [];
  for (const item of markerList) applyMarkerItem(item, marked);
  component?.ciLayer?.throttleReset?.();
  component?.$gemit?.('updateMarkerCount');
  return markerList.length;
}

function commitMarkedState(store: NonNullable<VueLike['$store']>, next: MarkedPointState[]): void {
  suppressPinWatch = true;
  const previousSuppress = (window as unknown as Record<string, unknown>).__genshinOverlaySuppressPinWatch;
  (window as unknown as Record<string, unknown>).__genshinOverlaySuppressPinWatch = true;
  try {
    store.commit?.('updateMarkPointList', next);
  } finally {
    suppressPinWatch = false;
    (window as unknown as Record<string, unknown>).__genshinOverlaySuppressPinWatch = previousSuppress;
    pinSnapshot = snapshotMarkedState(next);
  }
}

export function syncPageMarkedState(
  mapId: number,
  ops: Array<{ point_id: number; action: 'mark' | 'unmark' }>,
  records: MarkedRecord[],
): PageSyncResult {
  try {
    const root = findVueRoot();
    if (!root) return { ok: false, reason: 'Vue 루트(#root/#app)를 찾지 못함' };
    const component = findMarkStatusComponent(root, mapId, ops.map((op) => op.point_id));
    if (!component) return { ok: false, reason: 'markerList/refreshMarkStatus 지도 컴포넌트를 찾지 못함' };
    const store = component.$store ?? root.$store;
    if (!store || typeof store.commit !== 'function') return { ok: false, reason: 'Vuex store를 찾지 못함' };
    const current = Number(component.currentMapId);
    const routeMapId = Number(component.$route?.params?.mapId ?? root.$router?.currentRoute?.params?.mapId);
    const pageMapId = Number.isSafeInteger(current) && current > 0
      ? current
      : (Number.isSafeInteger(routeMapId) && routeMapId > 0 ? routeMapId : currentPageMapId());
    if (pageMapId !== null && pageMapId !== mapId) {
      return { ok: false, reason: `HoYoLAB 관리 창이 다른 지도를 보고 있음(${pageMapId} != ${mapId})` };
    }
    if (!Array.isArray(store.state?.markPointList)) return { ok: false, reason: 'markPointList 상태를 찾지 못함' };

    // ops를 로컬 목록에 덧대지 않고, 서버에서 다시 읽은 전체 목록으로
    // 교체한다. 지연 재동기화(ops 없음)도 같은 경로로 최신화된다.
    const next: MarkedPointState[] = records.map((record) => ({
      point_id: record.point_id,
      ...(record.label_id !== null ? { label_id: record.label_id } : {}),
      ...(record.id !== null ? { id: record.id } : {}),
    }));
    ensurePinWatch();
    commitMarkedState(store, next);
    const markers = applyMarkedListToComponent(component, next);
    return { ok: true, markers };
  } catch (error) {
    return { ok: false, reason: `페이지 상태 갱신 예외: ${String(error).slice(0, 160)}` };
  }
}

/** 쓰기 직후 사이트가 서버 목록을 다시 읽어 덮어쓰는 경합을 조용히 바로잡는다. */
export function schedulePageResync(mapId: number): void {
  if (pageResyncTimer !== undefined) clearTimeout(pageResyncTimer);
  pageResyncTimer = setTimeout(() => {
    pageResyncTimer = undefined;
    void getMarkedRecords(mapId, true)
      .then((fresh) => { syncPageMarkedState(mapId, [], fresh); })
      .catch(() => undefined);
  }, PAGE_RESYNC_MS);
}

function parseMarkedChange(raw: unknown): MarkedChange {
  if (!isRecord(raw)) throw new Error('핀 변경 형식 오류');
  const pointId = Number(raw.point_id);
  if (!Number.isSafeInteger(pointId) || pointId <= 0 || typeof raw.marked !== 'boolean') throw new Error('핀 변경 형식 오류');
  const recordId = Number(raw.id);
  const labelId = Number(raw.label_id);
  return {
    point_id: pointId,
    marked: raw.marked,
    ...(Number.isSafeInteger(recordId) && recordId > 0 ? { id: recordId } : {}),
    ...(Number.isSafeInteger(labelId) && labelId > 0 ? { label_id: labelId } : {}),
  };
}

function parseMarkedChanges(input: unknown): { mapId: number; changes: MarkedChange[] } {
  const msg = isRecord(input) ? input : {};
  const mapId = Number(msg.mapId ?? 0);
  if (!Number.isSafeInteger(mapId) || mapId <= 0) throw new Error('map_id 오류');
  if (!Array.isArray(msg.changes) || msg.changes.length > MAX_MARKED_CHANGES) throw new Error('핀 변경 형식 오류');
  const changes: MarkedChange[] = [];
  for (const raw of msg.changes) changes.push(parseMarkedChange(raw));
  return { mapId, changes };
}

function findMarkerLabelId(component: VueLike | null, pointId: number): number | undefined {
  const markerItem = component?.markerList?.find((item) => Number(item.id) === pointId);
  const label = Number(markerItem?.label_id);
  if (!Number.isSafeInteger(label) || label <= 0) return undefined;
  return label;
}

function resolveChangeLabelId(
  change: MarkedChange,
  existing: MarkedPointState | undefined,
  component: VueLike | null,
): number | undefined {
  if (change.label_id !== undefined) return change.label_id;
  if (existing?.label_id !== undefined) return existing.label_id;
  return findMarkerLabelId(component, change.point_id);
}

function buildNextMarkedList(
  stateList: MarkedPointState[],
  changes: MarkedChange[],
  component: VueLike | null,
): MarkedPointState[] {
  const byPoint = snapshotMarkedState(stateList);
  for (const change of changes) {
    if (!change.marked) {
      byPoint.delete(change.point_id);
      continue;
    }
    const existing = byPoint.get(change.point_id);
    const labelId = resolveChangeLabelId(change, existing, component);
    const recordId = change.id ?? existing?.id ?? 1;
    byPoint.set(change.point_id, {
      point_id: change.point_id,
      ...(labelId !== undefined ? { label_id: labelId } : {}),
      id: recordId,
    });
  }
  return [...byPoint.values()];
}

function applyMarkedChangesResult(input: unknown): Record<string, unknown> {
  try {
    const { mapId, changes } = parseMarkedChanges(input);
    const root = findVueRoot();
    if (!root) return buildApplyMarkedErrorResponse('no-root', currentPageMapId());
    const pageMapId = currentPageMapId();
    if (pageMapId !== null && pageMapId !== mapId) {
      return buildApplyMarkedErrorResponse(`map-mismatch:${pageMapId}`, pageMapId);
    }
    const component = findMarkStatusComponent(root, mapId, changes.map((item) => item.point_id)) ?? findMapComponent(root, mapId);
    const store = component?.$store ?? root.$store;
    if (!store || typeof store.commit !== 'function' || !Array.isArray(store.state?.markPointList)) {
      return buildApplyMarkedErrorResponse('no-store', pageMapId);
    }
    const next = buildNextMarkedList(store.state.markPointList, changes, component);
    ensurePinWatch();
    commitMarkedState(store, next);
    const markers = applyMarkedListToComponent(component, next);
    return { ok: true, applied: changes.length, markers, page_map_id: pageMapId };
  } catch (error) {
    return buildApplyMarkedErrorResponse(String(error).slice(0, 160), currentPageMapId());
  }
}

/** 표시 선택/핀 변경을 현재 페이지의 로컬 Vuex·Leaflet 아이콘에 즉시 반영한다(서버 쓰기 없음). */
export function applyMarkedChanges(input: unknown): Promise<Record<string, unknown>> {
  return Promise.resolve().then(() => applyMarkedChangesResult(input));
}
