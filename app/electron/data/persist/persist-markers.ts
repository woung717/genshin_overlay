// 마커 캐시와 라벨 메타데이터 저장.
import { PersistSync } from './persist-sync';

export class PersistMarkers extends PersistSync {
  /** 캐시된 마커 총 개수(지도별) — 패널 수집 카운트 표시용. */
  markerCountByMap(mapId: number): number {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM marker_cache WHERE map_id=?').get(mapId) as { n: number };
    return row?.n ?? 0;
  }

  // ---- marker cache ----
  upsertMarkers(rows: Array<{ map_id: number; point_id: number; label_id: number; area_id: number; x: number; y: number; floor_id: number | null; group_id: number | null; source?: string }>): void {
    const ins = this.db
      .prepare(`
        INSERT INTO marker_cache (map_id, point_id, label_id, area_id, x, y, floor_id, group_id, source, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(map_id, point_id) DO UPDATE SET label_id=excluded.label_id, area_id=excluded.area_id,
          x=excluded.x, y=excluded.y, floor_id=excluded.floor_id, group_id=excluded.group_id,
          source=excluded.source, updated_at=excluded.updated_at
          WHERE excluded.source != 'bundled' OR marker_cache.source = 'bundled'
      `);
    const now = Date.now();
    // 같은 이유로 한 트랜잭션에 묶는다 — bbox 갱신은 수천 행을 한 번에 쓴다.
    this.atomic(() => {
      for (const r of rows) ins.run(r.map_id, r.point_id, r.label_id, r.area_id, r.x, r.y, r.floor_id, r.group_id, r.source ?? 'bundled', now);
    });
  }

  markersInBBox(mapId: number, bbox: { x0: number; y0: number; x1: number; y1: number }): Array<{
    point_id: number;
    label_id: number;
    area_id: number;
    x: number;
    y: number;
    floor_id: number | null;
  }> {
    return this.db
      .prepare(`
        SELECT point_id, label_id, area_id, x, y, floor_id FROM marker_cache
        WHERE map_id=? AND x BETWEEN ? AND ? AND y BETWEEN ? AND ?
      `)
      .all(mapId, bbox.x0, bbox.x1, bbox.y0, bbox.y1) as Array<{
      point_id: number;
      label_id: number;
      area_id: number;
      x: number;
      y: number;
      floor_id: number | null;
    }>;
  }

  markerById(mapId: number, pointId: number): { label_id: number; x: number; y: number } | null {
    const row = this.db
      .prepare('SELECT label_id, x, y FROM marker_cache WHERE map_id=? AND point_id=?')
      .get(mapId, pointId) as { label_id: number; x: number; y: number } | undefined;
    return row ?? null;
  }

  upsertLabelMeta(rows: Array<{ label_id: number; name: string; parent_id: number; icon?: string; map_id?: number }>): void {
    const ins = this.db
      .prepare(`
        INSERT INTO label_meta (label_id, name, parent_id, icon, map_id)
        VALUES (?,?,?,?,?)
        ON CONFLICT(label_id) DO UPDATE SET name=excluded.name, parent_id=excluded.parent_id,
          icon=excluded.icon, map_id=excluded.map_id
      `);
    this.atomic(() => {
      for (const r of rows) ins.run(r.label_id, r.name, r.parent_id, r.icon ?? null, r.map_id ?? null);
    });
  }

  labelNames(): Map<number, { name: string; parent_id: number; icon?: string }> {
    const rows = this.db.prepare('SELECT label_id, name, parent_id, icon FROM label_meta').all() as Array<{
      label_id: number;
      name: string;
      parent_id: number;
      icon: string | null;
    }>;
    return new Map(rows.map((r) => [r.label_id, { name: r.name, parent_id: r.parent_id, icon: r.icon ?? undefined }]));
  }

}
