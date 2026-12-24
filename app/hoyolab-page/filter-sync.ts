// 마커 종류 패널의 표시 선택 상태 읽기/쓰기와 변경 이벤트 훅.
import { FILTER_ENSURE_THROTTLE_MS, isMapBridgePresent, isRecord, post } from './core';
import { buildLabelsErrorResponse, buildLabelsWriteErrorResponse } from './responses';
import type { FilterLabelSnapshot, FilterLayerNode, VueLike } from './types';
import { currentPageMapId, findFilterPanelComponent, findVueRoot, readFilterPanelLabels } from './vue';

let hookedFilterPanel: VueLike | null = null;
let lastEmittedFilterSignature: string | null = null;
let lastFilterEnsureAt = 0;
let filterEmitTimer: ReturnType<typeof setTimeout> | undefined;
let filterPanelObserver: MutationObserver | null = null;

export function resetFilterPanelHook(): void {
  hookedFilterPanel = null;
  lastEmittedFilterSignature = null;
  lastFilterEnsureAt = 0;
}

function stopFilterPanelObserver(): void {
  if (!filterPanelObserver) return;
  try { filterPanelObserver.disconnect(); } catch { /* ignore */ }
  filterPanelObserver = null;
}

/**
 * 패널이 아직 없을 때 DOM 등장을 지켜본다(MutationObserver). 설치에 성공하면
 * 관찰을 멈추므로 이후에는 토글 이벤트만으로 동작한다. 주기적 탐색은 없다.
 */
export function startFilterPanelObserver(): void {
  if (filterPanelObserver || typeof MutationObserver !== 'function') return;
  try {
    filterPanelObserver = new MutationObserver(() => {
      try {
        if (!document.querySelector('.filter-panel')) return;
      } catch { return; }
      if (ensureFilterPanelHook()) stopFilterPanelObserver();
    });
    filterPanelObserver.observe(document.documentElement, { childList: true, subtree: true });
  } catch {
    filterPanelObserver = null;
  }
}

function emitFilterLabelsChanged(): boolean {
  // 훅은 보조 기능이다. 예외가 어댑터 본체(준비 완료/요청 처리)로 번지지 않게 격리한다.
  let component: VueLike | null = null;
  let snapshot: FilterLabelSnapshot | null = null;
  try {
    component = findFilterPanelComponent(findVueRoot());
    snapshot = component ? readFilterPanelLabels(component) : null;
  } catch { return false; }
  if (!component || !snapshot) return false;
  const signature = snapshot.labels.map((row) => `${row.label_id}:${row.visible ? 1 : 0}`).join(',');
  if (signature === lastEmittedFilterSignature) return true;
  const baseline = lastEmittedFilterSignature === null;
  lastEmittedFilterSignature = signature;
  post({
    type: 'labels_changed',
    labels: snapshot.labels,
    groups: snapshot.groups,
    page_map_id: currentPageMapId(),
    ...(baseline ? { baseline: true } : {}),
  });
  return true;
}

function scheduleEmitFilterLabelsChanged(): void {
  if (filterEmitTimer !== undefined) clearTimeout(filterEmitTimer);
  filterEmitTimer = setTimeout(() => {
    filterEmitTimer = undefined;
    emitFilterLabelsChanged();
  }, 80);
}

function wrapFilterToggleMethods(panel: VueLike): void {
  const wrap = (name: 'toggleLayer' | 'toggleLayerById' | 'toggleLayerWithoutChangingQuery'): void => {
    const original = panel[name] as ((...args: unknown[]) => unknown) | undefined;
    if (typeof original !== 'function') return;
    const wrapped = async (...args: unknown[]): Promise<unknown> => {
      const result = await original.apply(panel, args);
      scheduleEmitFilterLabelsChanged();
      return result;
    };
    (panel as Record<string, unknown>)[name] = wrapped;
  };
  wrap('toggleLayer');
  wrap('toggleLayerById');
  wrap('toggleLayerWithoutChangingQuery');
}

export function ensureFilterPanelHook(): boolean {
  if (isMapBridgePresent()) return true;
  // 설치/이벤트 경로에서 호출되므로 어떤 예외도 밖으로 내보내지 않는다.
  try {
    if (hookedFilterPanel) {
      try {
        const el = document.querySelector('.filter-panel') as (Element & { __vue__?: VueLike }) | null;
        if (el?.__vue__ === hookedFilterPanel) {
          stopFilterPanelObserver();
          return true;
        }
      } catch { /* 조회 불가 시 아래 탐색으로 확인한다 */ }
    }
    const component = findFilterPanelComponent(findVueRoot());
    if (!component) return false;
    if (hookedFilterPanel === component) {
      stopFilterPanelObserver();
      return true;
    }
    hookedFilterPanel = component;
    lastEmittedFilterSignature = null;
    lastFilterEnsureAt = Date.now();
    wrapFilterToggleMethods(component);
    emitFilterLabelsChanged();
    stopFilterPanelObserver();
    return true;
  } catch { return false; }
}

/** 사용자 조작 시 패널 훅을 재확인하되 짧은 간격 안의 중복 탐색은 건너뛴다. */
export function maybeEnsureFilterPanelHook(now = Date.now()): void {
  if (now - lastFilterEnsureAt < FILTER_ENSURE_THROTTLE_MS) return;
  lastFilterEnsureAt = now;
  if (!ensureFilterPanelHook()) startFilterPanelObserver();
}

function labelsResult(): Record<string, unknown> {
  try {
    const component = findFilterPanelComponent(findVueRoot());
    if (!component || !Array.isArray(component.filteredMarkerTypesData)) {
      throw new Error('마커 종류 패널을 찾지 못했습니다. 지도가 완전히 로드된 뒤 다시 시도해야 합니다.');
    }
    ensureFilterPanelHook();
    const snapshot = readFilterPanelLabels(component);
    if (!snapshot) throw new Error('지도 페이지에서 표시 항목을 찾지 못했습니다. 지도가 완전히 로드된 뒤 다시 시도해야 합니다.');
    return { ok: true, labels: snapshot.labels, groups: snapshot.groups, page_map_id: currentPageMapId() };
  } catch (error) {
    return buildLabelsErrorResponse(error, currentPageMapId());
  }
}

/** HoYoLAB 관리 창이 현재 보고 있는 지도의 마커 종류 표시 상태(체크)를 그대로 돌려준다. */
export function labels(): Promise<Record<string, unknown>> {
  return Promise.resolve().then(() => labelsResult());
}

type WritableFilterPanel = VueLike & {
  filteredMarkerTypesData: FilterLayerNode[];
  toggleLayer: (node: FilterLayerNode, visible?: boolean) => unknown;
};

function parseWantedLabels(filtersInput: unknown): Map<number, boolean> {
  const rows = Array.isArray(filtersInput) ? filtersInput : [];
  const wanted = new Map<number, boolean>();
  for (const row of rows) {
    if (!isRecord(row)) throw new Error('표시 항목 형식 오류');
    const id = Number(row.label_id);
    if (!Number.isSafeInteger(id) || id <= 0 || typeof row.visible !== 'boolean') throw new Error('표시 항목 형식 오류');
    wanted.set(id, row.visible);
  }
  if (wanted.size === 0) throw new Error('표시할 항목이 비어 있음');
  return wanted;
}

function findWritableFilterPanel(): WritableFilterPanel {
  const component = findFilterPanelComponent(findVueRoot());
  if (!component || !Array.isArray(component.filteredMarkerTypesData) || typeof component.toggleLayer !== 'function') {
    throw new Error('마커 종류 패널을 찾지 못했습니다. 지도가 완전히 로드된 뒤 다시 시도해야 합니다.');
  }
  return component as WritableFilterPanel;
}

interface LabelWriteCounters { considered: number; changed: number }

async function applyChildLabel(
  component: WritableFilterPanel,
  child: FilterLayerNode,
  wanted: Map<number, boolean>,
  counters: LabelWriteCounters,
): Promise<void> {
  if (!isRecord(child)) return;
  const id = Number(child.id);
  if (!Number.isSafeInteger(id) || id <= 0) return;
  if (!wanted.has(id)) return;
  const desired = wanted.get(id) === true;
  // layerVisible가 아직 없으면 사이트에서 한 번도 켠 적 없는(숨김) 항목이다.
  const current = child.layerVisible === true;
  counters.considered += 1;
  if (current === desired) return;
  try {
    await component.toggleLayer(child, desired);
    counters.changed += 1;
  } catch {
    /* 개별 항목 실패는 나머지를 막지 않는다 */
  }
}

async function applyWantedLabels(component: WritableFilterPanel, wanted: Map<number, boolean>): Promise<LabelWriteCounters> {
  const counters: LabelWriteCounters = { considered: 0, changed: 0 };
  const groups = component.filteredMarkerTypesData;
  if (Array.isArray(groups)) {
    for (const group of groups) {
      if (!isRecord(group)) continue;
      const children = Array.isArray(group.children) ? group.children : [];
      for (const child of children) await applyChildLabel(component, child, wanted, counters);
    }
  }
  return counters;
}

/** 앱이 보낸 종류별 표시 여부를 현재 지도 페이지의 체크 상태에 적용한다.
 * 앱이 알지 못하는 종류는 건드리지 않는다(사용자가 페이지에서 따로 설정한 값 보존). */
export async function labelsWrite(filtersInput: unknown): Promise<Record<string, unknown>> {
  try {
    const wanted = parseWantedLabels(filtersInput);
    const component = findWritableFilterPanel();
    // 적용 전에 훅을 걸어 베이스라인을 먼저 보내고, 적용분은 변경 이벤트로 이어지게 한다.
    ensureFilterPanelHook();
    const { considered, changed } = await applyWantedLabels(component, wanted);
    return { ok: true, considered, changed, page_map_id: currentPageMapId() };
  } catch (error) {
    return buildLabelsWriteErrorResponse(error, currentPageMapId());
  }
}
