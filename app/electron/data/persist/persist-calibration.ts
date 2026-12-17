// 지도 아이콘 캘리브레이션 페어 저장(전역: 프로필과 무관).
import { finiteInteger, isFiniteNumber } from '../number-guards';
import { PersistBase } from './persist-base';

/** 지도 아이콘 캘리브레이션 페어. 프로필과 무관한 전역 데이터다. */
export interface CalibrationRow {
  map_id: number;
  floor_key: number;
  point_id: number;
  area_id: number | null;
  kind: string;
  hoyolab_x: number;
  hoyolab_y: number;
  game_x: number;
  game_y: number;
  confidence: number;
  updated_at: number;
}

export class PersistCalibration extends PersistBase {
  // ---- map calibration (전역: 지도 정합 데이터는 프로필과 무관) ----
  upsertCalibrationPairs(rows: Array<Omit<CalibrationRow, 'updated_at'> & { updated_at?: number }>): void {
    const ins = this.db.prepare(`
      INSERT INTO map_calibration (
        map_id, floor_key, point_id, area_id, kind,
        hoyolab_x, hoyolab_y, game_x, game_y, confidence, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(map_id,floor_key,point_id) DO UPDATE SET
        area_id=excluded.area_id, kind=excluded.kind,
        hoyolab_x=excluded.hoyolab_x, hoyolab_y=excluded.hoyolab_y,
        game_x=excluded.game_x, game_y=excluded.game_y,
        confidence=excluded.confidence, updated_at=excluded.updated_at
    `);
    const fallbackNow = Date.now();
    this.atomic(() => {
      for (const r of rows) {
        if (!r) continue;
        const mapId = finiteInteger(r.map_id);
        const pointId = finiteInteger(r.point_id);
        // floor_id는 null 대신 -1로 저장해 PK의 NULL 중복 문제를 피한다.
        const floorKey = r.floor_key == null ? -1 : finiteInteger(r.floor_key);
        const areaId = r.area_id == null ? null : finiteInteger(r.area_id);
        const kind = typeof r.kind === 'string' ? r.kind.trim() : '';
        if (mapId === null || pointId === null || floorKey === null || kind.length === 0) continue;
        if (r.area_id != null && areaId === null) continue;
        if (!isFiniteNumber(r.hoyolab_x) || !isFiniteNumber(r.hoyolab_y)) continue;
        if (!isFiniteNumber(r.game_x) || !isFiniteNumber(r.game_y)) continue;
        if (!isFiniteNumber(r.confidence)) continue;
        const updatedAt = isFiniteNumber(r.updated_at) ? Math.trunc(r.updated_at) : fallbackNow;
        const confidence = Math.min(1, Math.max(0, r.confidence));
        ins.run(
          mapId, floorKey, pointId, areaId, kind,
          r.hoyolab_x, r.hoyolab_y, r.game_x, r.game_y, confidence, updatedAt,
        );
      }
    });
  }

  /** floorId null은 저장 키 -1(지표)로 조회한다. */
  calibrationPairs(mapId: number, floorId: number | null): CalibrationRow[] {
    return this.db.prepare(`
      SELECT map_id, floor_key, point_id, area_id, kind,
             hoyolab_x, hoyolab_y, game_x, game_y, confidence, updated_at
      FROM map_calibration WHERE map_id=? AND floor_key=?
      ORDER BY point_id
    `).all(mapId, floorId ?? -1) as unknown as CalibrationRow[];
  }

  allCalibrationPairs(): CalibrationRow[] {
    return this.db.prepare(`
      SELECT map_id, floor_key, point_id, area_id, kind,
             hoyolab_x, hoyolab_y, game_x, game_y, confidence, updated_at
      FROM map_calibration ORDER BY map_id, floor_key, point_id
    `).all() as unknown as CalibrationRow[];
  }

  calibrationSummary(): {
    pairs: number;
    maps: Array<{ mapId: number; floorId: number | null; pairs: number; updatedAt: number }>;
  } {
    const rows = this.db.prepare(`
      SELECT map_id, floor_key, COUNT(*) AS pairs, MAX(updated_at) AS updated_at
      FROM map_calibration GROUP BY map_id, floor_key ORDER BY map_id, floor_key
    `).all() as Array<{ map_id: number; floor_key: number; pairs: number; updated_at: number }>;
    const maps = rows.map((r) => ({
      mapId: r.map_id,
      floorId: r.floor_key === -1 ? null : r.floor_key,
      pairs: r.pairs,
      updatedAt: r.updated_at,
    }));
    return { pairs: maps.reduce((sum, m) => sum + m.pairs, 0), maps };
  }

  /** mapId가 없으면 전체 페어+메타를 지운다. 맵별 초기화는 전역 스탬프를 보존한다. */
  clearCalibration(mapId?: number): number {
    return this.atomic(() => {
      if (mapId === undefined) {
        const info = this.db.prepare('DELETE FROM map_calibration').run();
        this.db.prepare('DELETE FROM map_calibration_meta').run();
        return Number(info.changes ?? 0);
      }
      const info = this.db.prepare('DELETE FROM map_calibration WHERE map_id=?').run(mapId);
      return Number(info.changes ?? 0);
    });
  }

  getCalibrationMeta(name: string): string | null {
    const row = this.db.prepare('SELECT value FROM map_calibration_meta WHERE name=?').get(name) as
      | { value: string }
      | undefined;
    return row?.value ?? null;
  }

  setCalibrationMeta(name: string, value: string): void {
    this.db.prepare(`
      INSERT INTO map_calibration_meta (name, value) VALUES (?,?)
      ON CONFLICT(name) DO UPDATE SET value=excluded.value
    `).run(name, value);
  }

}
