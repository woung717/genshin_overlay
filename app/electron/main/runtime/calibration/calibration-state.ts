// 캘리브레이션 상태 페이로드 조회.
import { calibrationScopeKey } from '../../minimap/minimap-state-payload';
import { calibrationEnabled } from './calibration-apply';
import { S } from '../../../main-state';

export function calibrationStatePayload(): {
  enabled: boolean;
  pairs: number;
  maps: Array<{ mapId: number; floorId: number | null; pairs: number; updatedAt: number }>;
  current: { mapId: number; floorId: number | null; pairs: number; mode: 'affine' | 'idw' | null; coverage: number } | null;
  lastIcons: { at: number; count: number; kinds: Record<string, number> } | null;
  lastReject: string | null;
} {
  const summary = S.persist.calibrationSummary();
  let current: { mapId: number; floorId: number | null; pairs: number; mode: 'affine' | 'idw' | null; coverage: number } | null = null;
  if (S.currentMapId !== null) {
    const scope = calibrationScopeKey(S.currentMapId, S.lastFloor);
    const stats = S.calibrationField && S.calibrationFieldKey === scope
      ? (S.calibrationFieldStats ?? S.calibrationField.stats())
      : null;
    current = {
      mapId: S.currentMapId,
      floorId: S.lastFloor,
      pairs: S.persist.calibrationPairs(S.currentMapId, S.lastFloor).length,
      mode: stats?.mode ?? null,
      coverage: stats?.coverage ?? 0,
    };
  }
  return {
    enabled: calibrationEnabled(),
    pairs: summary.pairs,
    maps: summary.maps,
    current,
    lastIcons: S.lastCalibrationIcons,
    lastReject: S.lastCalibrationReject,
  };
}
