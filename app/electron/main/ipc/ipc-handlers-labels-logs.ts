// IPC 핸들러: 라벨 목록/로그/진행 기록 채널.
import { isRecord, nonNegativeInt, positiveInt } from '../../data/number-guards';
import { shell } from 'electron';
import { isControlSender } from '../panel/panel-preferences';
import fs from 'node:fs';
import path from 'node:path';
import { exportProgress, importProgress } from '../runtime/profiles-progress';
import { logIpcFailure } from '../../support/errorhandler';
import { S } from '../../main-state';

interface RegionRow { map_id: number; area_id: number; name: string }
interface MarkerRegionRow { map_id: number; area_id: number; label_id: number }

function isRegionRow(value: unknown): value is RegionRow {
  if (!isRecord(value)) return false;
  return positiveInt(value.map_id)
    && nonNegativeInt(value.area_id)
    && typeof value.name === 'string';
}

function parseRegionRows(value: unknown): RegionRow[] {
  if (!Array.isArray(value) || !value.every(isRegionRow)) throw new Error('지역 목록 형식 오류');
  return value;
}

function isMarkerRegionRow(value: unknown): value is MarkerRegionRow {
  if (!isRecord(value)) return false;
  return positiveInt(value.map_id)
    && nonNegativeInt(value.area_id)
    && positiveInt(value.label_id);
}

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
    const parsedRegions: unknown = JSON.parse(fs.readFileSync(path.join(S.APP_ROOT, 'assets', 'regions.json'), 'utf8'));
    const names = parseRegionRows(parsedRegions);
    const rawRows: unknown = S.db.prepare('SELECT DISTINCT map_id,area_id,label_id FROM marker_cache').all();
    if (!Array.isArray(rawRows) || !rawRows.every(isMarkerRegionRow)) throw new Error('마커 지역 행 형식 오류');
    const rows = rawRows;
    const labels: Array<Record<string, unknown>> = [];
    for (const [label_id, meta] of S.persist.labelNames().entries()) {
      labels.push({ label_id, ...meta, regions: markerRegionsForLabel(rows, label_id, names) });
    }
    return labels;
  } catch (error) {
    logIpcFailure(S.db, 'ipc', 'labels:list', error);
    return { error: `마커 지역 정보를 읽지 못했습니다: ${String(error)}` };
  }
}

export function buildLabelsLogsHandlers(): Record<string, (payload: unknown, sender?: Electron.WebContents) => Promise<unknown> | unknown> {
  return {
    'labels:list': readLabelsList,
    'logs:open_folder': async (_payload, sender) => {
      if (!isControlSender(sender)) return { ok: false, error: '설정 창에서만 열 수 있습니다.' };
      const result = await shell.openPath(S.userDataDir);
      return result ? { ok: false, error: result } : { ok: true };
    },
    'logs:recent': (payload) => {
      // 진단용: 설정 창에서 최근 로그를 볼 수 있게 한다. 문제 보고 시 그대로 복사해 붙여넣는다.
      const limitRaw = Number(isRecord(payload) ? payload.limit : undefined);
      const limit = positiveInt(limitRaw) && limitRaw <= S.MAX_RECENT_LOG_LIMIT ? limitRaw : 300;
      const rows = S.db
        .prepare('SELECT t, level, scope, message, detail FROM app_log ORDER BY rowid DESC LIMIT ?')
        .all(limit) as Array<{ t: number; level: string; scope: string; message: string; detail: string | null }>;
      return { ok: true, rows: rows.reverse() };
    },
    'import:progress': (payload) => {
      if (!isRecord(payload) || typeof payload.json !== 'string') return { ok: false, reason: 'JSON 파싱 실패' };
      try {
        return importProgress(JSON.parse(payload.json));
      } catch (error) {
        logIpcFailure(S.db, 'ipc', 'import:progress', error);
        return { ok: false, reason: 'JSON 파싱 실패' };
      }
    },
    'export:progress': () => exportProgress(),
  };
}
