// HoYoLAB 페이지의 Vue 컴포넌트 트리 탐색(지도/마커/필터 패널).
import { isRecord } from './core';
import type { FilterLabelSnapshot, VueLike } from './types';

const VUE_SEARCH_BUDGET = 4_000;
const SCORE_MARKER_CAP = 5_000;
const SCORE_DIVISOR = 10_000;
const MAX_FILTER_LABELS = 4_000;

export function findVueRoot(): VueLike | null {
  for (const selector of ['#root', '#app']) {
    const element = document.querySelector(selector) as (Element & { __vue__?: VueLike }) | null;
    if (element?.__vue__) return element.__vue__;
  }
  return null;
}

function scanVueTree(root: VueLike, visit: (node: VueLike) => boolean): boolean {
  const queue: VueLike[] = [root];
  const seen = new Set<VueLike>();
  let budget = VUE_SEARCH_BUDGET;
  while (queue.length > 0 && budget-- > 0) {
    const node = queue.shift();
    if (!node || typeof node !== 'object' || seen.has(node)) continue;
    seen.add(node);
    if (visit(node)) return true;
    for (const child of node.$children ?? []) queue.push(child);
  }
  return false;
}

/** HoYoLAB 관리 창이 실제로 보고 있는 지도 ID. 앱이 게임 지도 없이도 원격 상태를 읽을 때 사용한다. */
export function currentPageMapId(): number | null {
  const root = findVueRoot();
  const routeId = Number(root?.$router?.currentRoute?.params?.mapId);
  if (Number.isSafeInteger(routeId) && routeId > 0) return routeId;
  if (!root) return null;
  let found: number | null = null;
  scanVueTree(root, (node) => {
    const id = Number(node.currentMapId);
    if (!Number.isSafeInteger(id) || id <= 0) return false;
    found = id;
    return true;
  });
  return found;
}

function isMapComponent(node: VueLike): boolean {
  return Boolean(node.map && typeof node.map.setView === 'function');
}

interface MapSearchState {
  mapId: number;
  routeMatches: boolean;
  found: VueLike | null;
  fallback: VueLike | null;
}

function visitMapCandidate(node: VueLike, state: MapSearchState): boolean {
  if (!isMapComponent(node)) return false;
  if (Number(node.currentMapId) === state.mapId) {
    state.found = node;
    return true;
  }
  if (!state.fallback && state.routeMatches) state.fallback = node;
  return false;
}

/**
 * 현재 지도(mapId)를 실제로 들고 있는 컴포넌트를 찾는다.
 * HoYoLAB에는 Leaflet map을 공유하는 컴포넌트가 여러 개 있고, BFS에서 먼저 만나는
 * MhyGameGis에는 currentMapId가 없다. 따라서 currentMapId가 일치하는 컴포넌트를
 * 우선하고, 없을 때만 현재 라우트의 지도와 일치하는 map 컴포넌트를 fallback으로 쓴다.
 */
export function findMapComponent(root: VueLike | null, mapId: number): VueLike | null {
  if (!root) return null;
  const state: MapSearchState = {
    mapId,
    routeMatches: Number(root.$router?.currentRoute?.params?.mapId) === mapId,
    found: null,
    fallback: null,
  };
  scanVueTree(root, (node) => visitMapCandidate(node, state));
  return state.found ?? state.fallback;
}

function mapMatchScore(current: number, mapId: number): number {
  if (!Number.isSafeInteger(current)) return 0;
  if (current === mapId) return 100;
  return current > 0 ? -50 : 0;
}

function routeMatchScore(node: VueLike, root: VueLike, mapId: number): number {
  const route = Number(node.$route?.params?.mapId ?? root.$router?.currentRoute?.params?.mapId);
  if (Number.isSafeInteger(route) && route === mapId) return 20;
  return 0;
}

function markerHitScore(list: NonNullable<VueLike['markerList']>, wanted: Set<number>): number {
  if (wanted.size === 0) return 0;
  let hits = 0;
  for (const item of list) {
    if (wanted.has(Number(item.id))) hits += 1;
  }
  return hits * 10;
}

function scoreMarkStatusComponent(node: VueLike, root: VueLike, mapId: number, wanted: Set<number>): number {
  const list = node.markerList ? node.markerList : [];
  const current = Number(node.currentMapId);
  const base = mapMatchScore(current, mapId)
    + routeMatchScore(node, root, mapId)
    + markerHitScore(list, wanted);
  return base + Math.min(list.length, SCORE_MARKER_CAP) / SCORE_DIVISOR;
}

/**
 * 사이트가 marked 목록을 실제 Leaflet 마커에 적용하는 컴포넌트를 찾는다.
 * 지도 컴포넌트가 여러 개 남아 있을 수 있어 현재 지도/대상 마커를 가장 잘
 * 설명하는 컴포넌트를 고른다. BFS 첫 번째를 그대로 쓰면 비활성 지도의
 * markerList를 갱신해 화면 아이콘이 그대로일 수 있다.
 */
interface MarkStatusState {
  root: VueLike;
  mapId: number;
  wanted: Set<number>;
  best: VueLike | null;
  bestScore: number;
}

function visitMarkStatusCandidate(node: VueLike, state: MarkStatusState): boolean {
  if (typeof node.refreshMarkStatus !== 'function') return false;
  if (!Array.isArray(node.markerList)) return false;
  const score = scoreMarkStatusComponent(node, state.root, state.mapId, state.wanted);
  if (score > state.bestScore) {
    state.best = node;
    state.bestScore = score;
  }
  return false;
}

export function findMarkStatusComponent(root: VueLike | null, mapId: number, pointIds: number[]): VueLike | null {
  if (!root) return null;
  const state: MarkStatusState = {
    root,
    mapId,
    wanted: new Set(pointIds),
    best: null,
    bestScore: -Infinity,
  };
  scanVueTree(root, (node) => visitMarkStatusCandidate(node, state));
  return state.best;
}

/**
 * 마커 종류 패널(사이트 코드의 filterPanel)을 찾는다. 이 컴포넌트가 현재 지도의
 * 라벨 트리(filteredMarkerTypesData)와 표시 토글(toggleLayer)을 들고 있다.
 * 체크 상태는 각 leaf 노드의 layerVisible이며, 그룹(부모) 상태는 자식들의 AND로
 * 사이트가 계산한다. 여러 후보가 있으면 데이터가 실제 있는 컴포넌트를 우선한다.
 */
interface FilterPanelState {
  best: VueLike | null;
  bestScore: number;
}

function filterPanelScore(node: VueLike): number | null {
  if (!Array.isArray(node.filteredMarkerTypesData)) return null;
  if (typeof node.toggleLayer !== 'function') return null;
  let score = node.filteredMarkerTypesData.length > 0 ? 1 : 0;
  // 지도 전환 중 남은 옛 패널 컴포넌트는 DOM에서 분리돼 있다.
  if (node.$el && node.$el.isConnected === false) score -= 10;
  return score;
}

function visitFilterPanelCandidate(node: VueLike, state: FilterPanelState): boolean {
  const score = filterPanelScore(node);
  if (score === null) return false;
  if (score > state.bestScore) {
    state.best = node;
    state.bestScore = score;
  }
  return false;
}

/**
 * 마커 종류 패널(사이트 코드의 filterPanel)을 찾는다. 이 컴포넌트가 현재 지도의
 * 라벨 트리(filteredMarkerTypesData)와 표시 토글(toggleLayer)을 들고 있다.
 * 체크 상태는 각 leaf 노드의 layerVisible이며, 그룹(부모) 상태는 자식들의 AND로
 * 사이트가 계산한다. 여러 후보가 있으면 데이터가 실제 있는 컴포넌트를 우선한다.
 */
export function findFilterPanelComponent(root: VueLike | null): VueLike | null {
  if (!root) return null;
  const state: FilterPanelState = { best: null, bestScore: -Infinity };
  scanVueTree(root, (node) => visitFilterPanelCandidate(node, state));
  return state.best;
}

function filterLabelName(value: unknown): string | null {
  if (typeof value === 'string') return value.slice(0, 80);
  return null;
}

function positiveSafeIntegerOf(value: unknown): number | null {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  return id;
}

function readFilterChildLabel(child: unknown): FilterLabelSnapshot['labels'][number] | null {
  if (!isRecord(child)) return null;
  const id = positiveSafeIntegerOf(child.id);
  if (id === null) return null;
  if (typeof child.layerVisible !== 'boolean') return null;
  return { label_id: id, visible: child.layerVisible, name: filterLabelName(child.name) };
}

function readFilterGroup(group: unknown, labels: FilterLabelSnapshot['labels']): FilterLabelSnapshot['groups'][number] | null {
  if (!isRecord(group)) return null;
  let groupVisible: boolean | null = null;
  let leafCount = 0;
  const children = Array.isArray(group.children) ? group.children : [];
  for (const child of children) {
    const label = readFilterChildLabel(child);
    if (!label) continue;
    if (labels.length >= MAX_FILTER_LABELS) break;
    labels.push(label);
    if (groupVisible === null) groupVisible = label.visible;
    else groupVisible = groupVisible && label.visible;
    leafCount += 1;
  }
  const groupId = positiveSafeIntegerOf(group.id);
  if (leafCount === 0 || groupVisible === null || groupId === null) return null;
  return { label_id: groupId, visible: groupVisible, name: filterLabelName(group.name) };
}

/** 패널 컴포넌트에서 현재 leaf/그룹 표시 상태를 읽는다. 항목이 없으면 null. */
export function readFilterPanelLabels(component: VueLike): FilterLabelSnapshot | null {
  if (!Array.isArray(component.filteredMarkerTypesData)) return null;
  const labels: FilterLabelSnapshot['labels'] = [];
  const groups: FilterLabelSnapshot['groups'] = [];
  for (const group of component.filteredMarkerTypesData) {
    const entry = readFilterGroup(group, labels);
    if (entry) groups.push(entry);
  }
  return labels.length ? { labels, groups } : null;
}
