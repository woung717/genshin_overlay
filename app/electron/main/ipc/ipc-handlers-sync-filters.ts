// IPC 핸들러: 지도 표시 항목 필터 읽기/적용 채널.
import { log } from '../../data/db';
import { clearRegionOverrides } from '../panel/panel-preferences';
import { broadcastFiltersState } from '../runtime/profiles-progress';
import { pushAllAppLabelFiltersToHoyolab, syncAppLabelFiltersToHoyolab } from '../hoyolab/hoyolab-filter-push';
import { pushMarkers } from '../minimap/minimap-roster-push';
import { runRemoteSyncAction } from './ipc-handlers-sync';
import { S } from '../../main-state';

interface LabelFilterRow {
  label_id: number;
  visible: boolean;
}

function isVisibleFilterRow(row: { label_id: number; visible: boolean }): boolean {
  return Number.isSafeInteger(row.label_id) && row.label_id > 0 && typeof row.visible === 'boolean';
}

function requireFilterResponse<T extends { ok: boolean; error?: string }>(
  response: T | null,
  fallback: string,
): { ok: true; value: T } | { ok: false; error: string } {
  if (!response) return { ok: false, error: 'HoYoLAB 관리 창 응답이 없습니다. 관리 창 상태를 확인한 뒤 다시 시도해야 합니다.' };
  if (!response.ok) return { ok: false, error: response.error ?? fallback };
  return { ok: true, value: response };
}

function applyPulledFilterRows(labels: LabelFilterRow[], groups: LabelFilterRow[]): { onCount: number; offCount: number; touched: number[] } {
  let onCount = 0;
  let offCount = 0;
  const touched: number[] = [];
  for (const row of labels) {
    S.persist.setLabelFilter(row.label_id, row.visible);
    touched.push(row.label_id);
    if (row.visible) onCount += 1;
    else offCount += 1;
  }
  for (const g of groups) {
    S.persist.setLabelFilter(g.label_id, g.visible);
    touched.push(g.label_id);
  }
  return { onCount, offCount, touched };
}

function logPulledLabels(response: { page_map_id?: number | null }, labels: LabelFilterRow[], result: { onCount: number; offCount: number }, startedAt: number): void {
  log(S.db, 'info', 'sync', `지도 표시 항목 읽기 완료 map=${response.page_map_id ?? '?'} 항목=${labels.length} 켜짐=${result.onCount} 꺼짐=${result.offCount} elapsed=${Date.now() - startedAt}ms`);
}

async function pullLabelFiltersFromManager(): Promise<unknown> {
  const startedAt = Date.now();
  log(S.db, 'info', 'sync', '지도 표시 항목 읽기 요청 (HoYoLAB 관리 창 경유)');
  const read = requireFilterResponse(await S.sync.readLabelFilters(), '지도 표시 항목 읽기 실패');
  if (!read.ok) return { error: read.error };
  const response = read.value;
  // 페이지가 돌려준 leaf 상태를 앱 종류 필터에 그대로 반영한다. 부모(그룹) 값은
  // 자식이 전부 켜져 있을 때만 true로 온다. 관리 창에 없는 종류(다른 지역)는 건드리지 않는다.
  const labels = (response.labels ?? []).filter(isVisibleFilterRow);
  const groups = (response.groups ?? []).filter(isVisibleFilterRow);
  if (!labels.length) return { error: '지도 페이지에서 표시 항목을 찾지 못했습니다. 지도가 완전히 로드된 뒤 다시 시도해야 합니다.' };
  const result = applyPulledFilterRows(labels, groups);
  // 종류 필터를 직접 바꿨으니 그 라벨의 지역별 무시 설정도 함께 지운다(filters:set과 같은 규칙).
  clearRegionOverrides(result.touched);
  broadcastFiltersState();
  syncAppLabelFiltersToHoyolab(labels.map((row) => row.label_id));
  pushMarkers();
  logPulledLabels(response, labels, result, startedAt);
  return { ok: true, mapId: response.page_map_id ?? null, total: labels.length, on: result.onCount, off: result.offCount };
}

function logPushedLabels(response: { page_map_id?: number | null; considered?: number; changed?: number }, startedAt: number): void {
  log(S.db, 'info', 'sync', `지도 표시 항목 적용 완료 map=${response.page_map_id ?? '?'} 대상=${response.considered ?? 0} 변경=${response.changed ?? 0} elapsed=${Date.now() - startedAt}ms`);
}

async function pushLabelFiltersToManager(): Promise<unknown> {
  const startedAt = Date.now();
  log(S.db, 'info', 'sync', '지도 표시 항목 적용 요청 (HoYoLAB 관리 창 경유)');
  const { filters, response } = await pushAllAppLabelFiltersToHoyolab();
  if (!filters.length) return { error: '앱에 마커 종류 정보가 없습니다. 게임 지도를 한 번 열었다가 다시 시도해야 합니다.' };
  if (!response) return { error: 'HoYoLAB 관리 창 응답이 없습니다. 관리 창 상태를 확인한 뒤 다시 시도해야 합니다.' };
  if (!response.ok) return { error: response.error ?? '지도 표시 항목 적용 실패' };
  logPushedLabels(response, startedAt);
  return { ok: true, mapId: response.page_map_id ?? null, considered: response.considered ?? 0, changed: response.changed ?? 0 };
}

function handleSyncFiltersPull(): Promise<unknown> {
  return runRemoteSyncAction({
    channel: 'sync:filters_pull',
    deniedAction: '지도 표시 항목 읽기',
    label: '지도 표시 항목 읽기',
    timeoutMs: 30000,
    fn: pullLabelFiltersFromManager,
  });
}

function handleSyncFiltersPush(): Promise<unknown> {
  return runRemoteSyncAction({
    channel: 'sync:filters_push',
    deniedAction: '지도 표시 항목 적용',
    label: '지도 표시 항목 적용',
    timeoutMs: 70000,
    fn: pushLabelFiltersToManager,
  });
}

export function buildSyncFilterHandlers(): Record<string, (payload: unknown, sender?: Electron.WebContents) => Promise<unknown> | unknown> {
  return {
    'sync:filters_pull': handleSyncFiltersPull,
    'sync:filters_push': handleSyncFiltersPush,
  };
}
