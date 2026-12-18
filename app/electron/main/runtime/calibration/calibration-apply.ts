// 지도 보정 아이콘 페어링과 캘리브레이션 필드 적용.
import type { LocationMessage } from '../../../data/protocol/protocol';
import { log } from '../../../data/db';
import { playerFromMinimapTrack } from '../../../map/minimap/pose';
import { affineScale } from '../../../map/projection';
import { centerAnchorAgrees } from '../../../map/minimap/place';
import { pairIcons, syntheticPointId, capturePointAtlas as calibrationCapturePointAtlas, KIND_LABELS, IconPair, buildField } from '../../../map/map-calibration';
import { Persist } from '../../../data/persist/persist';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { app } from 'electron';
import { bboxForPose, captureCenterAtlas, capturePointAtlas, minimapScaleFor } from '../../minimap/minimap-pose-projection';
import { broadcastCountsState } from '../../minimap/counts-floor-cache';
import { broadcastMinimapState, calibrationScopeKey, logMinimapDiagnostic } from '../../minimap/minimap-state-payload';
import { clearMinimapRoster, pushMarkers } from '../../minimap/minimap-roster-push';
import { maybeFocusBrowserMap, scheduleBrowserQuery } from '../../hoyolab/window/hoyolab-browser-focus';
import { notifyEngineMinimapAnchor } from '../../minimap/engine-anchor-sync';
import { broadcast } from '../../overlay/broadcast';
import type { CalibrationSynthetic } from '../../../main-types';
import { logFailure } from '../../../support/errorhandler';
import { HOYOLAB_MAP_IDS } from '../../../hoyolab/browser-focus';
import { S } from '../../../main-state';

function recordCalibrationIconStats(icons: NonNullable<LocationMessage['icons']>, mapId: number, floorId: number | null, now: number): void {
  const kinds: Record<string, number> = {};
  for (const icon of icons) kinds[icon.kind] = (kinds[icon.kind] ?? 0) + 1;
  S.lastCalibrationIcons = { at: now, count: icons.length, kinds };
  if (now - S.lastCalibrationDetectLogAt >= S.CALIBRATION_LOG_MIN_MS) {
    S.lastCalibrationDetectLogAt = now;
    const kindText = Object.entries(kinds).map(([kind, count]) => `${kind}:${count}`).join(',');
    log(S.db, 'info', 'calibration', `calibration icons map=${mapId} floor=${floorId ?? '-'} count=${icons.length} kinds=${kindText}`);
  }
}

function updateCalibrationSnapshots(pairs: IconPair[], now: number): void {
  for (const pair of pairs) {
    if (pair.confidence < .8) continue;
    // 같은 앵커가 이번 프레임에 HoYoLAB 점과 페어링됐다면 이전 synthetic은 더 이상 필요 없다.
    S.syntheticByKey.delete(syntheticPointId(pair.kind, pair.game.x, pair.game.y));
    const previous = S.snapByPointId.get(pair.pointId);
    const atlas = previous && now - previous.at <= S.CALIBRATION_SNAP_GRACE_MS
      ? {
          x: previous.atlas.x * .7 + pair.game.x * .3,
          y: previous.atlas.y * .7 + pair.game.y * .3,
        }
      : { x: pair.game.x, y: pair.game.y };
    S.snapByPointId.set(pair.pointId, { atlas, at: now, confidence: pair.confidence });
  }
}

function matchedIconKeys(pairs: IconPair[]): Set<string> {
  const keys = new Set<string>();
  for (const pair of pairs) keys.add(`${pair.kind}:${pair.game.x}:${pair.game.y}`);
  return keys;
}

function collectUnmatchedIcons(
  icons: NonNullable<LocationMessage['icons']>,
  affine: LocationMessage['affine'],
  pairs: IconPair[],
  now: number,
): CalibrationSynthetic[] {
  const matched = matchedIconKeys(pairs);
  const unmatched: CalibrationSynthetic[] = [];
  for (const icon of icons) {
    if (icon.confidence < .8) continue;
    const atlas = calibrationCapturePointAtlas(affine, icon.x, icon.y);
    if (!atlas || matched.has(`${icon.kind}:${atlas.x}:${atlas.y}`)) continue;
    const labelId = KIND_LABELS[icon.kind]?.[0];
    if (labelId === undefined) continue;
    unmatched.push({ atlas, label_id: labelId, kind: icon.kind, at: now });
  }
  return unmatched;
}

function trimSyntheticEntries(): void {
  if (S.syntheticByKey.size <= S.CALIBRATION_MAX_SYNTHETIC) return;
  const oldest = [...S.syntheticByKey.entries()].sort((a, b) => a[1].at - b[1].at);
  const excess = S.syntheticByKey.size - S.CALIBRATION_MAX_SYNTHETIC;
  for (const [key] of oldest.slice(0, excess)) S.syntheticByKey.delete(key);
}

function updateCalibrationRejectState(icons: NonNullable<LocationMessage['icons']>, pairs: IconPair[]): void {
  const allLowConfidence = icons.every((icon) => icon.confidence < .8);
  S.lastCalibrationReject = allLowConfidence ? 'low_confidence' : pairs.length === 0 ? 'no_match' : null;
}

export const LOCATION_MIN_INLIERS = 12;
export const LOCATION_MIN_SCORE = 0.45;

/** 위치 프레임이 보정/기준 계산에 쓸 만큼 신뢰할 수 있는지 판정한다. */
export function isAcceptedLocationFrame(
  msg: Pick<LocationMessage, 'inliers' | 'score' | 'layer_known'>,
): boolean {
  return msg.inliers >= LOCATION_MIN_INLIERS
    && msg.score >= LOCATION_MIN_SCORE
    && msg.layer_known !== false;
}

/** 현재 프레임의 아이콘을 HoYoLAB 점과 페어링하고 스냅/synthetic 캐시를 갱신한다. */
export function applyCalibrationIcons(msg: LocationMessage, mapId: number, floorId: number | null): void {
  if (!S.mapOpen || !S.mapLocated || !calibrationEnabled()) return;
  if (!isAcceptedLocationFrame(msg)) return;
  const icons = msg.icons;
  if (!Array.isArray(icons)) return;
  ensureCalibrationStamps();
  const now = Date.now();
  // 만료는 아이콘이 실린 location 프레임에서만 진행한다. 엔진은 지도가 정지해 있으면
  // location을 보내지 않으므로, 렌더러 재페인트(pushMarkers)로 캐시를 늙게 만들면 안 된다.
  expireCalibrationTracking(now);
  if (icons.length === 0) {
    S.lastCalibrationIcons = { at: now, count: 0, kinds: {} };
    S.lastCalibrationReject = null;
    return;
  }
  recordCalibrationIconStats(icons, mapId, floorId, now);
  const bbox = bboxForPose({ mode: 'map', mapId, floor: floorId, affine: msg.affine }, 0);
  // pushMarkers와 같은 키/bbox를 써서 단일 슬롯 SpatialCache를 공유한다(프레임당 SQL 1회).
  const candidates = S.candidateCache.get(
    `${S.persist.profileId}:${mapId}:${floorId}:map`,
    bbox,
    (bounds) => S.persist.markersInBBox(mapId, bounds),
  );
  const pairs = pairIcons(icons, msg.affine, floorId, candidates);
  updateCalibrationSnapshots(pairs, now);
  for (const entry of collectUnmatchedIcons(icons, msg.affine, pairs, now)) {
    S.syntheticByKey.set(syntheticPointId(entry.kind, entry.atlas.x, entry.atlas.y), entry);
  }
  trimSyntheticEntries();
  updateCalibrationRejectState(icons, pairs);
  persistCalibrationPairs(pairs, candidates, mapId, floorId);
}

export function expireCalibrationTracking(now: number): void {
  for (const [pointId, entry] of S.snapByPointId) {
    if (now - entry.at > S.CALIBRATION_SNAP_GRACE_MS) S.snapByPointId.delete(pointId);
  }
  for (const [key, entry] of S.syntheticByKey) {
    if (now - entry.at > S.CALIBRATION_SNAP_GRACE_MS) S.syntheticByKey.delete(key);
  }
}

function storeCalibrationPairLog(mapId: number, floorId: number | null, rows: Array<{ point_id: number; kind: string; hoyolab_x: number; hoyolab_y: number; game_x: number; game_y: number; confidence: number }>, now: number): void {
  if (now - S.lastCalibrationPairLogAt < S.CALIBRATION_LOG_MIN_MS) return;
  S.lastCalibrationPairLogAt = now;
  const detail = rows.slice(0, 20).map((row) => ({
    point: row.point_id,
    kind: row.kind,
    dx: Math.round((row.game_x - row.hoyolab_x) * 10) / 10,
    dy: Math.round((row.game_y - row.hoyolab_y) * 10) / 10,
    conf: Math.round(row.confidence * 100) / 100,
  }));
  log(S.db, 'info', 'calibration', `calibration pair map=${mapId} floor=${floorId ?? '-'} points=${rows.length} kinds=${[...new Set(rows.map((row) => row.kind))].join(',')}`, detail);
}

export function persistCalibrationPairs(pairs: IconPair[], candidates: ReturnType<Persist['markersInBBox']>, mapId: number, floorId: number | null): void {
  const now = Date.now();
  if (!pairs.length || now - S.lastCalibrationPersistAt < S.CALIBRATION_PERSIST_MIN_MS) return;
  S.lastCalibrationPersistAt = now;
  const areaByPoint = new Map(candidates.map((row) => [row.point_id, row.area_id]));
  const rows = pairs
    .filter((pair) => pair.confidence >= .8 && pair.distance <= 12)
    .map((pair) => ({
      map_id: mapId,
      floor_key: floorId ?? -1,
      point_id: pair.pointId,
      area_id: areaByPoint.get(pair.pointId) ?? null,
      kind: pair.kind,
      hoyolab_x: pair.hoyolab.x,
      hoyolab_y: pair.hoyolab.y,
      game_x: pair.game.x,
      game_y: pair.game.y,
      confidence: pair.confidence,
      updated_at: now,
    }));
  if (!rows.length) return;
  S.persist.upsertCalibrationPairs(rows);
  ensureCalibrationStamps();
  if (S.calibrationStamps) {
    S.persist.setCalibrationMeta('atlas_stamp', S.calibrationStamps.atlas);
    S.persist.setCalibrationMeta('points_stamp', S.calibrationStamps.points);
  }
  S.persist.setCalibrationMeta('calibration_version', S.CALIBRATION_VERSION);
  S.persist.setCalibrationMeta('updated_at', String(now));
  // 저장된 페어(현재 화면 밖 포함)로 필드를 다시 만든다.
  rebuildCalibrationField(true);
  storeCalibrationPairLog(mapId, floorId, rows, now);
}

function pointsBundleHash(): string {
  const hash = crypto.createHash('sha1');
  for (const mid of HOYOLAB_MAP_IDS) {
    try {
      hash.update(`map${mid}:`);
      hash.update(fs.readFileSync(path.join(S.APP_ROOT, 'assets', `points_map${mid}.json`)));
    } catch {
      // 번들 일부가 없으면 그 파일만 해시에서 빠진다(개발 트리 진단용).
    }
  }
  return hash.digest('hex');
}

function readCalibrationStamps(): { atlas: string; points: string } {
  const file = path.join(S.APP_ROOT, 'engine', 'map_regions.json');
  let regions: { surface_index_stamp?: unknown };
  try {
    regions = JSON.parse(fs.readFileSync(file, 'utf8')) as { surface_index_stamp?: unknown };
  } catch (error) {
    throw new Error(`map_regions.json 파싱 실패: ${String(error)}`, { cause: error });
  }
  return { atlas: JSON.stringify(regions.surface_index_stamp ?? null), points: pointsBundleHash() };
}

function invalidateStaleCalibration(atlas: string, points: string): void {
  const storedAtlas = S.persist.getCalibrationMeta('atlas_stamp');
  const storedPoints = S.persist.getCalibrationMeta('points_stamp');
  const storedVersion = S.persist.getCalibrationMeta('calibration_version');
  const hasStored = storedAtlas !== null || storedPoints !== null || storedVersion !== null;
  if (!hasStored || (storedAtlas === atlas && storedPoints === points && storedVersion === S.CALIBRATION_VERSION)) return;
  const reasons = [
    storedAtlas !== atlas ? 'atlas' : '',
    storedPoints !== points ? 'points' : '',
    storedVersion !== S.CALIBRATION_VERSION ? 'version' : '',
  ].filter(Boolean).join(',');
  S.persist.clearCalibration();
  clearCalibrationCaches();
  log(S.db, 'info', 'calibration', `calibration invalidate reason=${reasons || 'stamp'}`);
}

function writeCalibrationStamps(atlas: string, points: string): void {
  S.persist.setCalibrationMeta('atlas_stamp', atlas);
  S.persist.setCalibrationMeta('points_stamp', points);
  S.persist.setCalibrationMeta('calibration_version', S.CALIBRATION_VERSION);
}

/** map_regions/points 번들 스탬프를 확인하고, 바뀌었으면 저장된 페어를 한 번 비운다. */
export function ensureCalibrationStamps(): void {
  if (S.calibrationStampsReady) return;
  S.calibrationStampsReady = true;
  try {
    const stamps = readCalibrationStamps();
    S.calibrationStamps = stamps;
    invalidateStaleCalibration(stamps.atlas, stamps.points);
    writeCalibrationStamps(stamps.atlas, stamps.points);
  } catch (error) {
    calibrationErrorOnce('stamps', error);
  }
}

export function calibrationErrorOnce(kind: string, error: unknown): void {
  if (S.calibrationErrorLogged.has(kind)) return;
  S.calibrationErrorLogged.add(kind);
  logFailure(S.db, 'warn', 'calibration', `calibration ${kind} 실패`, error);
}

/** (map,floor) 스코프의 저장 페어로 필드를 다시 만든다. 매 프레임 DB를 읽지 않는다. */
export function rebuildCalibrationField(force = false): void {
  if (S.currentMapId === null) {
    S.calibrationField = null;
    S.calibrationFieldKey = '';
    S.calibrationFieldStats = null;
    return;
  }
  const key = calibrationScopeKey(S.currentMapId, S.lastFloor);
  if (!force && key === S.calibrationFieldKey) return;
  S.calibrationFieldKey = key;
  if (!calibrationEnabled()) {
    S.calibrationField = null;
    S.calibrationFieldStats = { pairs: 0, mode: null, coverage: 0 };
    return;
  }
  const rows = S.persist.calibrationPairs(S.currentMapId, S.lastFloor);
  S.calibrationField = buildField(rows.map((row) => ({
    hoyolab: { x: row.hoyolab_x, y: row.hoyolab_y },
    game: { x: row.game_x, y: row.game_y },
    confidence: row.confidence,
  })));
  S.calibrationFieldStats = S.calibrationField.stats();
  log(S.db, 'info', 'calibration', `calibration field map=${S.currentMapId} floor=${S.lastFloor ?? '-'} pairs=${S.calibrationFieldStats.pairs} mode=${S.calibrationFieldStats.mode ?? '-'} coverage=${S.calibrationFieldStats.coverage.toFixed(2)}`);
}

export function calibrationEnabled(): boolean {
  const stored = S.persist.getSettingValidated<boolean | null>(S.CALIBRATION_ENABLED_KEY, null, (value): value is boolean | null => value === null || typeof value === 'boolean');
  return typeof stored === 'boolean' ? stored : !app.isPackaged;
}

export function clearCalibrationCaches(): void {
  clearCalibrationTracking();
  S.calibrationField = null;
  S.calibrationFieldKey = '';
  S.calibrationFieldStats = null;
}

export function clearCalibrationTracking(): void {
  S.snapByPointId = new Map();
  S.syntheticByKey = new Map();
}
