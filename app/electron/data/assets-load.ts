// 오프라인 번들 마커/라벨 에셋을 SQLite 캐시에 적재한다.
import path from 'node:path';
import fs from 'node:fs';
import { log } from './db';
import { isFiniteNumber, isRecord, isSafeIntegerValue } from './number-guards';
import { logFailure } from '../support/errorhandler';
import { HOYOLAB_ATLAS_OFFSETS as HOYOLAB_OFFSET, HOYOLAB_MAP_IDS } from '../hoyolab/browser-focus';
import { S } from '../main-state';

interface BundledLabelRaw {
  id: number;
  name: string;
  parent: number;
  icon?: string;
}

interface BundledPointGroupRaw {
  group_id: number;
  floor_id: number;
}

interface BundledMarkerPointRaw {
  id: number;
  label_id: number;
  x_pos: number;
  y_pos: number;
  area_id: number;
  point_group: BundledPointGroupRaw | null;
}

interface BundledMarkerRaw {
  labels?: Record<string, BundledLabelRaw>;
  points: BundledMarkerPointRaw[];
}

function readJsonFile(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
  } catch (error) {
    throw new Error(`번들 에셋 파싱 실패(${file}): ${String(error)}`, { cause: error });
  }
}

function wrapBundledParseError(file: string, error: unknown): Error {
  if (error instanceof Error && error.message.startsWith(`번들 에셋 파싱 실패(${file}):`)) return error;
  return new Error(`번들 에셋 파싱 실패(${file}): ${String(error)}`, { cause: error });
}

function parseLabelMap(value: unknown): Record<string, BundledLabelRaw> {
  if (!isRecord(value)) throw new Error('labels 객체 아님');
  const labels: Record<string, BundledLabelRaw> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!isRecord(entry)) throw new Error(`label ${key} 객체 아님`);
    const { id, name, parent, icon } = entry;
    if (!isSafeIntegerValue(id) || id <= 0) throw new Error(`label ${key} id 오류`);
    if (typeof name !== 'string') throw new Error(`label ${key} name 오류`);
    if (!isSafeIntegerValue(parent) || parent < 0) throw new Error(`label ${key} parent 오류`);
    if (icon !== undefined && typeof icon !== 'string') throw new Error(`label ${key} icon 오류`);
    labels[key] = { id, name, parent, ...(icon === undefined ? {} : { icon }) };
  }
  return labels;
}

function parsePointGroup(value: unknown, index: number): BundledPointGroupRaw | null {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) throw new Error(`point ${index} point_group 오류`);
  if (!isSafeIntegerValue(value.group_id) || !isSafeIntegerValue(value.floor_id)) {
    throw new Error(`point ${index} point_group 필드 오류`);
  }
  return { group_id: value.group_id, floor_id: value.floor_id };
}

function parseMarkerPoint(value: unknown, index: number): BundledMarkerPointRaw {
  if (!isRecord(value)) throw new Error(`point ${index} 객체 아님`);
  const { id, label_id, x_pos, y_pos, area_id } = value;
  if (!isSafeIntegerValue(id) || id <= 0) throw new Error(`point ${index} id 오류`);
  if (!isSafeIntegerValue(label_id) || label_id <= 0) throw new Error(`point ${index} label_id 오류`);
  if (!isFiniteNumber(x_pos) || !isFiniteNumber(y_pos)) throw new Error(`point ${index} 좌표 오류`);
  if (!isSafeIntegerValue(area_id) || area_id < 0) throw new Error(`point ${index} area_id 오류`);
  return {
    id,
    label_id,
    x_pos,
    y_pos,
    area_id,
    point_group: parsePointGroup(value.point_group, index),
  };
}

function parseBundledMarkerData(raw: unknown): BundledMarkerRaw {
  if (!isRecord(raw)) throw new Error('최상위 객체 아님');
  if (!Array.isArray(raw.points)) throw new Error('points 배열 아님');
  const labels = raw.labels === undefined ? undefined : parseLabelMap(raw.labels);
  return {
    ...(labels === undefined ? {} : { labels }),
    points: raw.points.map(parseMarkerPoint),
  };
}

function parseBundledLabelTreeData(raw: unknown): Record<string, BundledLabelRaw> {
  if (!isRecord(raw)) throw new Error('최상위 객체 아님');
  return parseLabelMap(raw.labels);
}

function readBundledMapData(assetsDir: string, mid: number): BundledMarkerRaw {
  const file = path.join(assetsDir, `points_map${mid}.json`);
  try {
    return parseBundledMarkerData(readJsonFile(file));
  } catch (error) {
    throw wrapBundledParseError(file, error);
  }
}

function readBundledLabelTree(assetsDir: string, mid: number): Record<string, BundledLabelRaw> {
  const file = path.join(assetsDir, `label_tree_map${mid}.json`);
  try {
    return parseBundledLabelTreeData(readJsonFile(file));
  } catch (error) {
    throw wrapBundledParseError(file, error);
  }
}

function buildBundledMarkerRows(mid: number, data: BundledMarkerRaw) {
  const offset = HOYOLAB_OFFSET[mid];
  return data.points.map((p) => ({
    map_id: mid,
    point_id: p.id,
    label_id: p.label_id,
    area_id: p.area_id,
    x: p.x_pos * 0.5 + offset[0],
    y: p.y_pos * 0.5 + offset[1],
    floor_id: p.point_group?.floor_id ?? null,
    group_id: p.point_group?.group_id ?? null,
    source: 'bundled',
  }));
}

function readBundledLabels(assetsDir: string, mid: number, data: BundledMarkerRaw) {
  const labelData = data.labels ?? readBundledLabelTree(assetsDir, mid);
  return Object.values(labelData).map((l) => ({ label_id: l.id, name: l.name, parent_id: l.parent, icon: l.icon, map_id: mid }));
}

function storeBundledMapData(assetsDir: string, mid: number): number {
  const data = readBundledMapData(assetsDir, mid);
  const rows = buildBundledMarkerRows(mid, data);
  const labels = readBundledLabels(assetsDir, mid, data);
  S.db.exec('BEGIN');
  try {
    S.persist.upsertMarkers(rows);
    S.markerTotals.clear();
    S.persist.upsertLabelMeta(labels);
    S.db.exec('COMMIT');
  } catch (error) {
    S.db.exec('ROLLBACK');
    throw error;
  }
  return rows.length;
}

export function loadAssetsIntoDb(): void {
  const assetsDir = path.join(S.APP_ROOT, 'assets');
  for (const mid of HOYOLAB_MAP_IDS) {
    try {
      const count = storeBundledMapData(assetsDir, mid);
      log(S.db, 'info', 'assets', `맵 ${mid} 마커 ${count}개 캐싱 완료`);
    } catch (error) {
      logFailure(S.db, 'warn', 'assets', `맵 ${mid} 마커 로딩 실패`, error);
    }
  }
}
