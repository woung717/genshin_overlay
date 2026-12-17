// IPC 핸들러: 라벨 목록/로그/진행 기록 채널.
import fs from 'node:fs';
import path from 'node:path';
import { exportProgress, importProgress } from '../runtime/profiles-progress';
import { S } from '../../main-state';

interface RegionRow { map_id: number; area_id: number; name: string }
interface MarkerRegionRow { map_id: number; area_id: number; label_id: number }

function regionNameFor(names: RegionRow[], mapId: number, areaId: number): string {
  const match = names.find((n) => n.map_id === mapId && n.area_id === areaId);
  return match?.name ?? `기타 지역 (${areaId})`;
}

function markerRegionsForLabel(rows: MarkerRegionRow[], labelId: number, names: RegionRow[]): Array<{ map_id: number; area_id: number; name: string }> {
  const regions: Array<{ map_id: number; area_id: number; name: string }> = [];
  for (const row of rows) {
    if (row.label_id !== labelId) continue;
    regions.push({ map_id: row.map_id, area_id: row.area_id, name: regionNameFor(names, row.map_id, row.area_id) });
  }
  return regions;
}

function readLabelsList(): unknown {
  try {
    const names = JSON.parse(fs.readFileSync(path.join(S.APP_ROOT, 'assets', 'regions.json'), 'utf8')) as RegionRow[];
    const rows = S.db.prepare('SELECT DISTINCT map_id,area_id,label_id FROM marker_cache').all() as unknown as MarkerRegionRow[];
    const labels: Array<Record<string, unknown>> = [];
    for (const [label_id, meta] of S.persist.labelNames().entries()) {
      labels.push({ label_id, ...meta, regions: markerRegionsForLabel(rows, label_id, names) });
    }
    return labels;
  } catch (error) {
    return { error: `마커 지역 정보를 읽지 못했습니다: ${String(error)}` };
  }
}

export function buildLabelsLogsHandlers(): Record<string, (payload: unknown, sender?: Electron.WebContents) => Promise<unknown> | unknown> {
  return {
    'labels:list': readLabelsList,
    'logs:recent': (payload) => {
      // 진단용: 설정 창에서 최근 로그를 볼 수 있게 한다. 문제 보고 시 그대로 복사해 붙여넣는다.
      const limitRaw = Number((payload as { limit?: unknown } | null)?.limit);
      const limit = Number.isSafeInteger(limitRaw) && limitRaw > 0 && limitRaw <= S.MAX_RECENT_LOG_LIMIT ? limitRaw : 300;
      const rows = S.db
        .prepare('SELECT t, level, scope, message, detail FROM app_log ORDER BY rowid DESC LIMIT ?')
        .all(limit) as Array<{ t: number; level: string; scope: string; message: string; detail: string | null }>;
      return { ok: true, rows: rows.reverse() };
    },
    'import:progress': (payload) => {
      const p = payload as { json: string };
      try {
        return importProgress(JSON.parse(p.json));
      } catch {
        return { ok: false, reason: 'JSON 파싱 실패' };
      }
    },
    'export:progress': () => exportProgress(),
  };
}
