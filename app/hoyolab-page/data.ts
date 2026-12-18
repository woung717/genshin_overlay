// HoYoLAB 공개 지도 데이터(포인트/라벨 트리/수집 목록/마커 상세) 읽기와 캐시.
import { APP_SN, BASE, CACHE_TTL_MS, DETAIL_CACHE_MAX, DETAIL_TTL_MS, LANG, MARKED_TTL_MS, USER_BASE, fetchJson, isRecord } from './core';
import { buildDetailErrorResponse } from './responses';
import type { LabelNode, MarkedCache, MarkedRecord, PointCache, PointDetail, PointEntry } from './types';

const cache = new Map<number, PointCache>();
const markedCache = new Map<number, MarkedCache>();
const detailCache = new Map<number, { at: number; value: PointDetail }>();
const MAX_DETAIL_IMAGE_URL_LENGTH = 2_048;
interface LabelTreeResult { labels: Map<number, string>; topIds: number[] }

interface ApiEnvelope {
  retcode: number;
  data: Record<string, unknown> | null;
}

function parseApiEnvelope(value: unknown): ApiEnvelope {
  if (!isRecord(value) || typeof value.retcode !== 'number' || !Number.isFinite(value.retcode)) {
    throw new Error('HoYoLAB 응답 형식 오류');
  }
  if (value.data === undefined || value.data === null) return { retcode: value.retcode, data: null };
  if (!isRecord(value.data)) throw new Error('HoYoLAB 응답 형식 오류');
  return { retcode: value.retcode, data: value.data };
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function parsePointGroup(value: unknown): PointEntry['point_group'] | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (!isRecord(value) || !isFiniteNumber(value.group_id) || !isFiniteNumber(value.floor_id)) return undefined;
  return { group_id: value.group_id, floor_id: value.floor_id };
}

function parsePointEntry(value: unknown): PointEntry | null {
  if (!isRecord(value)) return null;
  const { id, label_id: labelId, area_id: areaId, x_pos: xPos, y_pos: yPos } = value;
  if (!isFiniteNumber(id) || !isFiniteNumber(labelId) || !isFiniteNumber(areaId)) return null;
  if (!isFiniteNumber(xPos) || !isFiniteNumber(yPos)) return null;
  const pointGroup = parsePointGroup(value.point_group);
  if (value.point_group !== undefined && pointGroup === undefined) return null;
  return {
    id,
    label_id: labelId,
    area_id: areaId,
    x_pos: xPos,
    y_pos: yPos,
    ...(pointGroup !== undefined ? { point_group: pointGroup } : {}),
  };
}

function parseLabelNode(value: unknown, depth = 0): LabelNode | null {
  if (!isRecord(value) || depth > 64) return null;
  const { id, name } = value;
  if (!isFiniteNumber(id) || typeof name !== 'string') return null;
  if (value.children !== undefined && !Array.isArray(value.children)) return null;
  const children: LabelNode[] = [];
  if (Array.isArray(value.children)) {
    for (const child of value.children) {
      const parsed = parseLabelNode(child, depth + 1);
      if (!parsed) return null;
      children.push(parsed);
    }
  }
  return { id, name, children };
}

async function getPointList(mapId: number, labelIds: number[]): Promise<PointEntry[]> {
  const url = `${BASE}/v3/map/point/list?map_id=${mapId}&label_ids=${labelIds.join(',')}&app_sn=${APP_SN}&lang=${LANG}`;
  const envelope = parseApiEnvelope(await fetchJson(url));
  if (envelope.retcode !== 0) throw new Error(`HoYoLAB ${envelope.retcode}`);
  const rawList = envelope.data?.point_list;
  if (rawList !== undefined && !Array.isArray(rawList)) throw new Error('HoYoLAB 포인트 목록 형식 오류');
  const points: PointEntry[] = [];
  for (const row of rawList ?? []) {
    const point = parsePointEntry(row);
    if (!point) throw new Error('HoYoLAB 포인트 목록 형식 오류');
    points.push(point);
  }
  return points;
}

async function getLabelTree(mapId: number): Promise<LabelTreeResult> {
  const url = `${BASE}/v1/map/label/tree?map_id=${mapId}&app_sn=${APP_SN}&lang=${LANG}`;
  const envelope = parseApiEnvelope(await fetchJson(url));
  if (envelope.retcode !== 0) throw new Error(`HoYoLAB ${envelope.retcode}`);
  const rawTree = envelope.data?.tree;
  if (rawTree !== undefined && !Array.isArray(rawTree)) throw new Error('HoYoLAB 라벨 트리 형식 오류');
  const labels = new Map<number, string>();
  const topIds: number[] = [];
  const nodes: LabelNode[] = [];
  for (const row of rawTree ?? []) {
    const node = parseLabelNode(row);
    if (!node) throw new Error('HoYoLAB 라벨 트리 형식 오류');
    nodes.push(node);
  }
  const walk = (items: LabelNode[], isTop: boolean): void => {
    for (const node of items) {
      labels.set(node.id, node.name);
      if (isTop) topIds.push(node.id);
      walk(node.children ?? [], false);
    }
  };
  walk(nodes, true);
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

function buildPointDetail(fields: Record<string, unknown> | null, pointId: number): PointDetail | null {
  const info = fields?.info;
  if (!isRecord(info) || Number(info.id) !== pointId) return null;
  const labelId = Number(info.label_id);
  const lastUpdate = fields?.last_update_time;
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
  const envelope = parseApiEnvelope(await response.json());
  if (envelope.retcode !== 0) throw new Error(`HoYoLAB ${envelope.retcode}`);
  const rawList = envelope.data?.list;
  if (rawList !== undefined && !Array.isArray(rawList)) throw new Error('HoYoLAB 수집 목록 형식 오류');
  const records: MarkedRecord[] = [];
  for (const row of rawList ?? []) {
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
  const envelope = parseApiEnvelope(await fetchJson(url));
  if (envelope.retcode !== 0) throw new Error(`HoYoLAB ${envelope.retcode}`);
  const value = buildPointDetail(envelope.data, pointId);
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
