// 오프라인 번들 마커/라벨 에셋을 SQLite 캐시에 적재한다.
import path from 'node:path';
import fs from 'node:fs';
import { log } from './db';
import { HOYOLAB_ATLAS_OFFSETS as HOYOLAB_OFFSET } from '../hoyolab/browser-focus';
import { S } from '../main-state';

interface BundledMarkerRaw {
  labels: Record<string, { id: number; name: string; parent: number; icon?: string }>;
  points: Array<{ id: number; label_id: number; x_pos: number; y_pos: number; area_id: number; point_group?: { group_id: number; floor_id: number } | null }>;
}

function parseBundledJson<T>(file: string): T {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch (error) {
    throw new Error(`번들 에셋 파싱 실패(${file}): ${String(error)}`, { cause: error });
  }
}

function readBundledMapData(assetsDir: string, mid: number): BundledMarkerRaw {
  return parseBundledJson<BundledMarkerRaw>(path.join(assetsDir, `points_map${mid}.json`));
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
  const labelData = data.labels ?? parseBundledJson<{ labels: BundledMarkerRaw['labels'] }>(path.join(assetsDir, `label_tree_map${mid}.json`)).labels;
  return Object.values(labelData as BundledMarkerRaw['labels']).map((l) => ({ label_id: l.id, name: l.name, parent_id: l.parent, icon: l.icon, map_id: mid }));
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
  for (const mid of [2, 7, 9, 34]) {
    try {
      const count = storeBundledMapData(assetsDir, mid);
      log(S.db, 'info', 'assets', `맵 ${mid} 마커 ${count}개 캐싱 완료`);
    } catch (e) {
      log(S.db, 'warn', 'assets', `맵 ${mid} 마커 로딩 실패: ${String(e)}`);
    }
  }
}
