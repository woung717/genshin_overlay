// 앱이 직접 호출하는 계정/읽기/쓰기/지도 중심 맞춤 동작.
import { APP_SN, LANG, MAX_MARKERS, USER_BASE, isRecord, normalizeFloorId } from './core';
import { getAccount, getAccountDiagnostic, getAccountReliable, invalidateAccount } from './account';
import { ensureCache, getMarkedRecords, getMarkedList } from './data';
import { schedulePageResync, syncPageMarkedState } from './pin-sync';
import {
  buildAccountErrorResponse,
  buildQueryErrorResponse,
  buildWriteErrorResponse,
} from './responses';
import type { Account, MarkedRecord, PointCache, PointEntry, VueLike } from './types';
import { currentPageMapId, findMapComponent, findVueRoot } from './vue';

const MAP_READY_WAIT_MS = 2_500;

async function waitForMapComponent(root: VueLike | null, mapId: number): Promise<VueLike | null> {
  let component = findMapComponent(root, mapId);
  if (component) return component;
  if (Number(root?.$router?.currentRoute?.params?.mapId) !== mapId) return null;
  const deadline = Date.now() + MAP_READY_WAIT_MS;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 80));
    component = findMapComponent(findVueRoot(), mapId);
    if (component) return component;
  }
  return null;
}

function centerViaLeaflet(component: VueLike | null, x: number, y: number): boolean {
  if (!component?.map) return false;
  const zoom = component.map.getZoom();
  component.map.setView([y, x], Number.isFinite(zoom) ? zoom : undefined, { animate: true });
  return true;
}

function centerViaRouter(root: VueLike | null, mapId: number, x: number, y: number): boolean {
  const router = root?.$router;
  if (!router || typeof router.replace !== 'function') return false;
  const current = router.currentRoute ?? {};
  const query = { ...(current.query ?? {}), center: `${y},${x}` };
  if (Number(current.params?.mapId) === mapId) {
    void router.replace({ query });
    return true;
  }
  void router.replace({ path: `/map/${mapId}`, query });
  // 지도 컴포넌트가 새 map_id로 교체된 뒤 한 번 더 중심을 맞춘다.
  setTimeout(() => {
    const nextComponent = findMapComponent(findVueRoot(), mapId);
    if (!nextComponent?.map) return;
    const zoom = nextComponent.map.getZoom();
    nextComponent.map.setView([y, x], Number.isFinite(zoom) ? zoom : undefined, { animate: false });
  }, 800);
  return true;
}

export async function focus(input: unknown): Promise<Record<string, unknown>> {
  const msg = isRecord(input) ? input : {};
  const mapId = Number(msg.mapId ?? 0);
  const x = Number(msg.x);
  const y = Number(msg.y);
  try {
    if (!Number.isSafeInteger(mapId) || mapId <= 0 || !Number.isFinite(x) || !Number.isFinite(y)) {
      throw new Error('지도 중심 요청 형식 오류');
    }
    const root = findVueRoot();
    const component = await waitForMapComponent(root, mapId);
    if (centerViaLeaflet(component, x, y)) return { ok: true, via: 'map' };
    if (!centerViaRouter(root, mapId, x, y)) {
      throw new Error('HoYoLAB 지도 객체를 찾지 못했습니다. 지도가 완전히 로드됐는지 확인해 주세요.');
    }
    return { ok: true, via: 'router' };
  } catch (error) {
    return { ok: false, error: String(error) };
  }
}

export async function account(): Promise<Record<string, unknown>> {
  try {
    const info = await getAccountReliable(true);
    return {
      ok: true,
      account: info?.account ?? null,
      account_name: info?.account_name ?? null,
      page_map_id: currentPageMapId(),
      ...(info ? {} : { diagnostic: getAccountDiagnostic() }),
    };
  } catch (error) {
    return buildAccountErrorResponse(error, currentPageMapId(), getAccountDiagnostic());
  }
}

interface QueryBBox { x0: number; y0: number; x1: number; y1: number }
interface QueryOptions {
  mapId: number;
  bbox: QueryBBox | null;
  labelIds: number[] | null;
  floorId: number | null;
  includeMarkers: boolean;
}
interface QueryMarkerRow {
  point_id: number;
  label_id: number;
  x: number;
  y: number;
  floor_id: number | null;
  area_id: number;
}

function parseBbox(value: unknown): QueryBBox | null {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) throw new Error('bbox 오류');
  const x0 = Number(value.x0), y0 = Number(value.y0), x1 = Number(value.x1), y1 = Number(value.y1);
  if (![x0, y0, x1, y1].every(Number.isFinite) || x1 < x0 || y1 < y0) throw new Error('bbox 오류');
  return { x0, y0, x1, y1 };
}

function parseQueryLabelIds(value: unknown): number[] | null {
  if (!Array.isArray(value)) return null;
  return value.filter((id): id is number => Number.isSafeInteger(id) && Number(id) > 0);
}

function parsePositiveFloorId(value: unknown): number | null {
  if (!Number.isSafeInteger(value)) return null;
  if (Number(value) <= 0) return null;
  return Number(value);
}

function parseQueryOptions(input: unknown): QueryOptions {
  const msg = isRecord(input) ? input : {};
  const mapId = Number(msg.mapId ?? 0);
  if (!Number.isSafeInteger(mapId) || mapId <= 0) throw new Error('map_id 오류');
  return {
    mapId,
    bbox: parseBbox(msg.bbox),
    labelIds: parseQueryLabelIds(msg.labelIds),
    floorId: parsePositiveFloorId(msg.floorId),
    includeMarkers: msg.includeMarkers !== false,
  };
}

function matchesQueryBbox(point: PointEntry, bbox: QueryBBox | null): boolean {
  if (!bbox) return true;
  return bbox.x0 <= point.x_pos && point.x_pos <= bbox.x1 && bbox.y0 <= point.y_pos && point.y_pos <= bbox.y1;
}

function toQueryMarkerRow(point: PointEntry): QueryMarkerRow {
  return {
    point_id: point.id,
    label_id: point.label_id,
    x: point.x_pos,
    y: point.y_pos,
    floor_id: normalizeFloorId(point.point_group?.floor_id),
    area_id: Number.isSafeInteger(point.area_id) ? point.area_id : 0,
  };
}

function filterQueryPoints(
  points: PointEntry[],
  options: QueryOptions,
): { markers: QueryMarkerRow[]; truncated: boolean } {
  const filtered: PointEntry[] = [];
  for (const point of points) {
    if (!matchesQueryBbox(point, options.bbox)) continue;
    if (options.labelIds && !options.labelIds.includes(point.label_id)) continue;
    if (options.floorId !== null && (point.point_group?.floor_id ?? null) !== options.floorId) continue;
    filtered.push(point);
  }
  if (filtered.length > MAX_MARKERS) return { markers: [], truncated: true };
  return { markers: filtered.map(toQueryMarkerRow), truncated: false };
}

interface QueryCollectionState {
  activeAccount: Account | null;
  markedIds: number[];
  collectionComplete: boolean;
  markers: QueryMarkerRow[];
  truncated: boolean;
}

async function loadQueryCollection(options: QueryOptions): Promise<QueryCollectionState> {
  // 좌표(markers)를 쓰는 조회만 공개 포인트 목록(지도 전체 수천 건)을 내려받는다.
  // 계정·수집 확인과 병렬로 미리 받아 두고, includeMarkers=false면 아예 요청하지
  // 않는다. 수집 목록·계정 확인만으로 끝나야 느린 회선에서 첫 읽기가 25초 대기로 보이지 않는다.
  const cachedPromise: Promise<PointCache> | null = options.includeMarkers ? ensureCache(options.mapId) : null;
  let activeAccount = await getAccountReliable();
  let markedIds: number[] | null = null;
  let collectionComplete = false;
  if (activeAccount) {
    try {
      markedIds = await getMarkedList(options.mapId);
      collectionComplete = true;
    } catch {
      // 세션 만료·일시 오류를 '수집 0개' 또는 계정 확인 성공으로 해석하지 않는다.
      invalidateAccount();
      activeAccount = null;
    }
  }
  const cached = cachedPromise ? await cachedPromise : null;
  const { markers, truncated } = cached
    ? filterQueryPoints(cached.points, options)
    : { markers: [], truncated: false };
  return { activeAccount, markedIds: markedIds ?? [], collectionComplete, markers, truncated };
}

export async function query(input: unknown): Promise<Record<string, unknown>> {
  try {
    const options = parseQueryOptions(input);
    const state = await loadQueryCollection(options);
    return {
      ok: true,
      markers: state.markers,
      markers_truncated: state.truncated,
      collected: state.markedIds,
      complete: state.collectionComplete,
      account: state.activeAccount?.account ?? null,
      account_name: state.activeAccount?.account_name ?? null,
      page_map_id: currentPageMapId(),
      ...(state.activeAccount ? {} : { account_diagnostic: getAccountDiagnostic() }),
    };
  } catch (error) {
    return buildQueryErrorResponse(error, currentPageMapId(), getAccountDiagnostic());
  }
}

interface WriteOperation { point_id: number; action: 'mark' | 'unmark' }
interface WriteResultRow {
  point_id: number;
  action: 'mark' | 'unmark';
  ok: boolean;
  record_id?: number;
  label_id?: number;
}
interface WriteVerification {
  results: WriteResultRow[];
  verified: boolean;
  verifiedOps: WriteOperation[];
  afterRecords: MarkedRecord[];
}

function parseWriteOperation(raw: unknown): WriteOperation {
  if (!isRecord(raw)) throw new Error('쓰기 작업 형식 오류');
  const pointId = Number(raw.point_id);
  const action = raw.action;
  if (!Number.isSafeInteger(pointId) || pointId <= 0 || (action !== 'mark' && action !== 'unmark')) {
    throw new Error('쓰기 작업 형식 오류');
  }
  return { point_id: pointId, action };
}

function parseWriteOperations(ops: unknown[]): Map<number, 'mark' | 'unmark'> {
  if (!ops.length || ops.length > 100) throw new Error('쓰기 작업 형식 오류');
  // 앱 큐에 같은 포인트의 mark/unmark가 함께 들어와도 서버에는 마지막
  // 의도만 보낸다. 두 작업을 모두 보내면 최종 상태와 각 작업을 따로
  // 검증할 수 없어 재조회가 항상 실패한다.
  const byPoint = new Map<number, 'mark' | 'unmark'>();
  for (const raw of ops) {
    const op = parseWriteOperation(raw);
    byPoint.set(op.point_id, op.action);
  }
  return byPoint;
}

async function postWriteOperations(mapId: number, byPoint: Map<number, 'mark' | 'unmark'>): Promise<WriteOperation[]> {
  const validOps: WriteOperation[] = [];
  for (const [pointId, action] of byPoint) {
    validOps.push({ point_id: pointId, action });
    const endpoint = action === 'mark' ? 'add_mark_map_point' : 'new_del_mark_map_point';
    const response = await fetch(`${USER_BASE}/v1/map/point/${endpoint}?app_sn=${APP_SN}&lang=${LANG}`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ map_id: mapId, point_id: pointId, app_sn: APP_SN, lang: LANG }),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const result = (await response.json()) as { retcode: number };
    if (result.retcode !== 0) throw new Error(`HoYoLab ${result.retcode}`);
  }
  return validOps;
}

function checkWriteResults(validOps: WriteOperation[], records: MarkedRecord[]): WriteResultRow[] {
  const after = new Set(records.map((record) => record.point_id));
  const byPoint = new Map(records.map((record) => [record.point_id, record]));
  const results: WriteResultRow[] = [];
  for (const op of validOps) {
    const ok = op.action === 'mark' ? after.has(op.point_id) : !after.has(op.point_id);
    const record = op.action === 'mark' && ok ? byPoint.get(op.point_id) : undefined;
    results.push({
      point_id: op.point_id,
      action: op.action,
      ok,
      ...(record && record.id !== null ? { record_id: record.id } : {}),
      ...(record && record.label_id !== null ? { label_id: record.label_id } : {}),
    });
  }
  return results;
}

async function verifyWriteResults(mapId: number, validOps: WriteOperation[]): Promise<WriteVerification> {
  let afterRecords = await getMarkedRecords(mapId, true);
  let results = checkWriteResults(validOps, afterRecords);
  // 서버 반영이 한 박자 늦는 경우가 있어 불일치 항목만 짧게 재조회한다.
  for (let attempt = 0; attempt < 2 && results.some((row) => !row.ok); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    afterRecords = await getMarkedRecords(mapId, true);
    results = checkWriteResults(validOps, afterRecords);
  }
  const verified = results.every((row) => row.ok);
  const verifiedOps = results
    .filter((row) => row.ok)
    .map((row) => ({ point_id: row.point_id, action: row.action }));
  return { results, verified, verifiedOps, afterRecords };
}

function buildWriteSuccessResponse(
  activeAccount: Account,
  mapId: number,
  verification: WriteVerification,
): Record<string, unknown> {
  const { results, verified, verifiedOps, afterRecords } = verification;
  // 서버 재조회로 확인된 항목이 하나라도 있으면 현재 페이지의 아이콘을 실제
  // 목록에 맞춘다. 일부만 실패해도 성공한 항목은 즉시 반영된다.
  const pageSync = verifiedOps.length
    ? syncPageMarkedState(mapId, verifiedOps, afterRecords)
    : { ok: false, reason: '서버 재조회 검증 실패' };
  if (verifiedOps.length) schedulePageResync(mapId);
  return {
    ok: true,
    verified,
    results,
    page_synced: pageSync.ok,
    ...(pageSync.ok ? {} : { page_sync_reason: pageSync.reason ?? '페이지 상태 갱신 실패' }),
    account: activeAccount.account,
    account_name: activeAccount.account_name,
    ...(verified ? {} : { unverified_reason: '쓰기 후 재조회 결과가 요청과 일치하지 않습니다.' }),
  };
}

export async function write(input: unknown): Promise<Record<string, unknown>> {
  const msg = isRecord(input) ? input : {};
  const mapId = Number(msg.mapId ?? 0);
  const ops = Array.isArray(msg.ops) ? msg.ops : [];
  let activeAccount: Account | null = null;
  try {
    activeAccount = await getAccount(true);
  } catch {
    activeAccount = null;
  }
  if (!activeAccount) {
    return {
      ok: false,
      verified: false,
      account: null,
      unverified_reason: 'HoYoLAB 계정을 확인하지 못했습니다. 관리 창에서 로그인한 뒤 다시 시도해 주세요.',
    };
  }
  try {
    if (!Number.isSafeInteger(mapId) || mapId <= 0) throw new Error('map_id 오류');
    const byPoint = parseWriteOperations(ops);
    const validOps = await postWriteOperations(mapId, byPoint);
    const verification = await verifyWriteResults(mapId, validOps);
    return buildWriteSuccessResponse(activeAccount, mapId, verification);
  } catch (error) {
    invalidateAccount();
    return buildWriteErrorResponse(error, activeAccount.account, activeAccount.account_name);
  }
}
