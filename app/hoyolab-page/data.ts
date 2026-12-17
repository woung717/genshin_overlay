// HoYoLAB 공개 지도 데이터(포인트/라벨 트리/수집 목록/마커 상세) 읽기와 캐시.
import { APP_SN, BASE, CACHE_TTL_MS, DETAIL_CACHE_MAX, DETAIL_TTL_MS, LANG, MARKED_TTL_MS, USER_BASE, fetchJson, isRecord } from './core';
import { buildDetailErrorResponse } from './responses';
import type { LabelNode, MarkedCache, MarkedRecord, PointCache, PointDetail, PointEntry } from './types';

const cache = new Map<number, PointCache>();
const markedCache = new Map<number, MarkedCache>();
const detailCache = new Map<number, { at: number; value: PointDetail }>();
const MAX_DETAIL_IMAGE_URL_LENGTH = 2_048;
interface LabelTreeResult { labels: Map<number, string>; topIds: number[] }

async function getPointList(mapId: number, labelIds: number[]): Promise<PointEntry[]> {
  const url = `${BASE}/v3/map/point/list?map_id=${mapId}&label_ids=${labelIds.join(',')}&app_sn=${APP_SN}&lang=${LANG}`;
  const data = await fetchJson<{ retcode: number; data?: { point_list?: PointEntry[] } }>(url);
  if (data.retcode !== 0) throw new Error(`HoYoLAB ${data.retcode}`);
  return data.data?.point_list ?? [];
}

async function getLabelTree(mapId: number): Promise<LabelTreeResult> {
  const url = `${BASE}/v1/map/label/tree?map_id=${mapId}&app_sn=${APP_SN}&lang=${LANG}`;
  const data = await fetchJson<{ retcode: number; data?: { tree?: LabelNode[] } }>(url);
  if (data.retcode !== 0) throw new Error(`HoYoLAB ${data.retcode}`);
  const labels = new Map<number, string>();
  const topIds: number[] = [];
  const walk = (nodes: LabelNode[], isTop: boolean): void => {
    for (const node of nodes) {
      labels.set(node.id, node.name);
      if (isTop) topIds.push(node.id);
      walk(node.children ?? [], false);
    }
  };
  walk(data.data?.tree ?? [], true);
  if (!topIds.length) throw new Error('HoYoLAB 라벨 트리가 비어 있음');
  return { labels, topIds };
}

function parseMarkedRecord(row: unknown): MarkedRecord | null {
  if (!isRecord(row)) return null;
  const pointId = Number(row.point_id);
  if (!Number.isSafeInteger(pointId) || pointId <= 0) return null;
  return {
    point_id: pointId,
    label_id: Number.isSafeInteger(row.label_id) ? Number(row.label_id) : null,
    id: Number.isSafeInteger(row.id) ? Number(row.id) : null,
  };
}

function normalizeDetailImage(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (raw.length === 0 || raw.length > MAX_DETAIL_IMAGE_URL_LENGTH) return null;
  return /^https:\/\//i.test(raw) ? raw : null;
}

function buildPointDetail(data: { data?: { info?: Record<string, unknown>; last_update_time?: unknown } }, pointId: number): PointDetail | null {
  const info = data.data?.info;
  if (!isRecord(info) || Number(info.id) !== pointId) return null;
  const labelId = Number(info.label_id);
  const lastUpdate = data.data?.last_update_time;
  return {
    point_id: pointId,
    label_id: Number.isSafeInteger(labelId) && labelId > 0 ? labelId : null,
    content: typeof info.content === 'string' ? info.content.slice(0, 20000) : '',
    img: normalizeDetailImage(info.img),
    last_update_time: typeof lastUpdate === 'string' ? lastUpdate.slice(0, 80) : null,
  };
}

/** 표시 기록은 point_id뿐 아니라 id·label_id도 페이지 아이콘 상태 갱신에 필요하다. */
export async function getMarkedRecords(mapId: number, force = false): Promise<MarkedRecord[]> {
  const cached = markedCache.get(mapId);
  if (!force && cached && Date.now() - cached.at < MARKED_TTL_MS) return cached.records.slice();
  const url = `${USER_BASE}/v1/map/point/mark_map_point_list?map_id=${mapId}&app_sn=${APP_SN}&lang=${LANG}`;
  const response = await fetch(url, { credentials: 'include' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const data = (await response.json()) as {
    retcode: number;
    data?: { list?: unknown[] };
  };
  if (data.retcode !== 0) throw new Error(`HoYoLAB ${data.retcode}`);
  const records: MarkedRecord[] = [];
  for (const row of data.data?.list ?? []) {
    const record = parseMarkedRecord(row);
    if (record) records.push(record);
  }
  markedCache.set(mapId, { records, at: Date.now() });
  return records;
}

async function getMarkedList(mapId: number, force = false): Promise<number[]> {
  return (await getMarkedRecords(mapId, force)).map((record) => record.point_id);
}

/**
 * 사이트 마커 팝업과 같은 공개 상세 API를 읽는다. `info.content`는 팝업의 `<pre>` 설명,
 * `info.img`는 팝업 상단 이미지다. 두 값 모두 페이지 로그인 세션으로 읽되,
 * 쿠키·토큰은 응답에 담지 않는다.
 */
async function getPointDetail(pointId: number, force = false): Promise<PointDetail> {
  const cached = detailCache.get(pointId);
  if (!force && cached && Date.now() - cached.at < DETAIL_TTL_MS) return cached.value;
  const url = `${BASE}/v1/map/point/info?app_sn=${APP_SN}&lang=${LANG}&point_id=${pointId}`;
  const data = await fetchJson<{ retcode: number; data?: { info?: Record<string, unknown>; last_update_time?: unknown } }>(url);
  if (data.retcode !== 0) throw new Error(`HoYoLAB ${data.retcode}`);
  const value = buildPointDetail(data, pointId);
  if (!value) throw new Error('HoYoLAB 마커 상세 응답이 비어 있음');
  detailCache.set(pointId, { at: Date.now(), value });
  if (detailCache.size > DETAIL_CACHE_MAX) {
    const oldest = detailCache.keys().next().value;
    if (oldest !== undefined) detailCache.delete(oldest);
  }
  return value;
}

export async function detail(pointIdInput: unknown): Promise<Record<string, unknown>> {
  const pointId = Number(pointIdInput);
  try {
    if (!Number.isSafeInteger(pointId) || pointId <= 0) throw new Error('마커 ID 오류');
    const value = await getPointDetail(pointId);
    return { ok: true, ...value };
  } catch (error) {
    return buildDetailErrorResponse(pointId, error);
  }
}

export async function ensureCache(mapId: number): Promise<PointCache> {
  const cached = cache.get(mapId);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached;
  const { labels, topIds } = await getLabelTree(mapId);
  const points = await getPointList(mapId, topIds);
  const next: PointCache = { points, labels, complete: true, at: Date.now() };
  cache.set(mapId, next);
  return next;
}

export { getMarkedList };
