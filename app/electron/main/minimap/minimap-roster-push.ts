// 미니맵 로스터 구성/전체 마커 투영/클리어.
import { log } from '../../data/db';
import { projectMarkerDip } from '../../map/projection';
import { minimapMarkerMetrics, markerMetrics } from '../../map/marker-sizing';
import { gameHudExclusions, markerFloorVisible, markerVisible } from '../../map/marker-visibility';
import { regionLabelEnabled } from '../../map/region-filters';
import { isCollectibleLabel } from '../../map/map-calibration';
import { minimapCircleToDip, minimapMarkerShift } from '../../map/minimap/pose';
import type { MinimapCircle } from '../../map/minimap/types';
import { broadcast } from '../overlay/broadcast';
import { activeMarkerPose, bboxForPose } from './minimap-pose-projection';
import { isMarkerLogDue, markMarkerLogEmitted, broadcastCountsState, loadFloorRects } from './counts-floor-cache';
import { broadcastMinimapState, calibrationScopeKey, calibrationSnapAtlas, refreshMinimapMarkerCount } from './minimap-state-payload';
import { hoyolabMapSuppressesMinimapMarkers } from '../hoyolab/window/hoyolab-map-flags';
import { sendOverlayHoverMove } from '../overlay/overlay-input';
import type { MarkerPose, MarkerRow, MinimapRoster } from '../../main-types';
import { panelPreferences } from '../panel/panel-preferences';
import { S } from '../../main-state';

type MarkerZones = ReturnType<typeof gameHudExclusions>;
type CandidateRow = {
  map_id: number;
  point_id: number;
  label_id: number;
  area_id: number;
  x: number;
  y: number;
  floor_id: number | null;
};

interface MarkerFilterContext {
  hideDone: boolean;
  collectedIds: Set<number>;
  favoriteIds: Set<number>;
  globalFilters: Record<string, boolean>;
  regionalFilters: Record<string, boolean>;
}

interface MarkerViewportContext {
  width: number;
  height: number;
  viewport: { width: number; height: number };
  zones: MarkerZones;
  half: number;
}

interface MarkerProjectionContext {
  pose: MarkerPose;
  minimap: boolean;
  rosterReachDip: number;
  circleDip: ReturnType<typeof minimapCircleToDip>;
  calibrationField: typeof S.calibrationField;
}

interface MarkerPushContext {
  filters: MarkerFilterContext;
  view: MarkerViewportContext;
  projection: MarkerProjectionContext;
}

interface MarkerScanResult {
  list: MarkerRow[];
  skippedFloor: number;
  skippedFilter: number;
  skippedDone: number;
  skippedProject: number;
  skippedClip: number;
  sample: string;
}

function ensureMarkerStateCache(pose: MarkerPose): NonNullable<typeof S.markerStateCache> {
  if (!S.markerStateCache) {
    S.markerStateCache = {
      filters: S.persist.getLabelFilters(),
      hideDone: panelPreferences().hideCollected,
      collected: S.persist.getCollected(pose.mapId),
      favorites: S.persist.getFavorites(pose.mapId),
    };
  }
  return S.markerStateCache;
}

function buildMarkerZones(width: number, height: number, minimap: boolean): MarkerZones {
  if (minimap) return [];
  // 지도 화면 오른쪽에 열리는 게임 상세 패널과 오버레이 패널 영역에는
  // 마커를 표시/히트 등록하지 않는다. MotionGate가 패널 변화를 무시하므로
  // 패널 열림/닫힘이 지도 이동이나 마커 페이드로 오인되지 않는다.
  return [
    ...gameHudExclusions({ width, height }),
    ...(S.gamePanelRect ? [S.gamePanelRect] : []),
    ...S.overlayOcclusions.map((occlusion) => ({ x: occlusion.x * width, y: occlusion.y * height, width: occlusion.width * width, height: occlusion.height * height })),
  ];
}

function resolveCandidateAtlas(m: CandidateRow, ctx: MarkerPushContext): { x: number; y: number } {
  // 표시용 atlas: 구조물 스냅 > 수집품 국소 필드 > 원본 HoYoLAB 좌표.
  if (ctx.projection.minimap) return { x: m.x, y: m.y };
  const snap = calibrationSnapAtlas(m.point_id);
  if (snap) return snap;
  const field = ctx.projection.calibrationField;
  if (field && isCollectibleLabel(m.label_id)) {
    const offset = field.offsetAt(m.x, m.y);
    if (offset) return { x: m.x + offset.dx, y: m.y + offset.dy };
  }
  return { x: m.x, y: m.y };
}

function minimapSampleFor(m: CandidateRow, pose: MarkerPose): string {
  const sp = projectMarkerDip({ x: m.x, y: m.y }, pose.affine, S.gameScale);
  const projected = sp ? `${Math.round(sp.x)},${Math.round(sp.y)}` : 'null';
  return `${m.label_id}/${m.area_id}@${Math.round(m.x)},${Math.round(m.y)}->${projected}`;
}

function projectedCandidateVisibility(p: { x: number; y: number }, ctx: MarkerPushContext): 'visible' | 'clip' | 'hidden' {
  if (ctx.projection.minimap) {
    const circle = ctx.projection.circleDip;
    if (!circle) return 'clip';
    // 가장자리에서 곧 보일 마커까지 미리 담는다. 실제 표시/클릭은 renderer가
    // 같은 visibleLimit 규칙으로 visibility를 토글한다.
    if (Math.hypot(p.x - circle.x, p.y - circle.y) > ctx.projection.rosterReachDip) return 'clip';
    return 'visible';
  }
  return markerVisible(p, ctx.view.viewport, ctx.view.zones, ctx.view.half) ? 'visible' : 'hidden';
}

function candidateRowFor(m: CandidateRow, ctx: MarkerPushContext, atlas: { x: number; y: number }, p: { x: number; y: number }, collected: boolean): MarkerRow {
  return {
    map_id: m.map_id,
    point_id: m.point_id,
    label_id: m.label_id,
    atlas_x: atlas.x,
    atlas_y: atlas.y,
    x: p.x,
    y: p.y,
    collected,
    favorite: ctx.filters.favoriteIds.has(m.point_id),
  };
}

function collectMarkerRows(candidates: CandidateRow[], ctx: MarkerPushContext): MarkerScanResult {
  const result: MarkerScanResult = { list: [], skippedFloor: 0, skippedFilter: 0, skippedDone: 0, skippedProject: 0, skippedClip: 0, sample: '' };
  for (const m of candidates) {
    if (!markerFloorVisible(m.floor_id, ctx.projection.pose.floor, ctx.projection.pose.player ?? null, m, loadFloorRects())) { result.skippedFloor++; continue; }
    if (!regionLabelEnabled(ctx.filters.globalFilters, ctx.filters.regionalFilters, m)) { result.skippedFilter++; continue; }
    if (ctx.projection.minimap && !result.sample) result.sample = minimapSampleFor(m, ctx.projection.pose);
    const collected = ctx.filters.collectedIds.has(m.point_id);
    if (collected && ctx.filters.hideDone) { result.skippedDone++; continue; }
    const atlas = resolveCandidateAtlas(m, ctx);
    const p = projectMarkerDip(atlas, ctx.projection.pose.affine, S.gameScale);
    if (!p) { result.skippedProject++; continue; }
    const visibility = projectedCandidateVisibility(p, ctx);
    if (visibility === 'hidden') continue;
    if (visibility === 'clip') { result.skippedClip++; continue; }
    result.list.push(candidateRowFor(m, ctx, atlas, p, collected));
  }
  return result;
}

function appendSyntheticRows(list: MarkerRow[], ctx: MarkerPushContext): void {
  // 게임에만 있는 구조물 아이콘(예: 도시 중앙 신상)은 음수 ID의 임시 마커로 추가한다.
  // DB에 저장하지 않고 1.5초 grace 안에서만 유지하며, 수집/즐겨찾기 대상이 아니다.
  if (ctx.projection.minimap) return;
  for (const [pointId, entry] of S.syntheticByKey) {
    if (!regionLabelEnabled(ctx.filters.globalFilters, ctx.filters.regionalFilters, { map_id: ctx.projection.pose.mapId, area_id: 0, label_id: entry.label_id })) continue;
    const p = projectMarkerDip(entry.atlas, ctx.projection.pose.affine, S.gameScale);
    if (!p || !markerVisible(p, ctx.view.viewport, ctx.view.zones, ctx.view.half)) continue;
    list.push({
      map_id: ctx.projection.pose.mapId,
      point_id: pointId,
      label_id: entry.label_id,
      atlas_x: entry.atlas.x,
      atlas_y: entry.atlas.y,
      x: p.x,
      y: p.y,
      collected: false,
      favorite: false,
      synthetic: true,
    });
  }
}

function tryMinimapShiftFastPath(pose: MarkerPose, markerSize: number, metrics: { radius: number; hitHalf: number }, circleDip: ReturnType<typeof minimapCircleToDip>): boolean {
  // 미니맵 fast path: 로스터가 유효하면 마커 목록을 다시 만들지 않고 로스터
  // 전체를 평행 이동하는 shift만 보낸다. 지도/배율/원/해상도/마커 크기가 그대로이고
  // 플레이어가 최근접 여유 안에 있으면 마커별 재투영이 필요 없다.
  if (!S.markerStateCache || !circleDip || !pose.player) return false;
  const roster = S.minimapRoster;
  const scale = pose.minimapScale ?? 1;
  if (!roster || !minimapRosterMatches(roster, pose, scale, markerSize, metrics)) return false;
  const shift = minimapMarkerShift(roster.origin, pose.player, roster.scale, roster.gameScale);
  if (!shift || Math.hypot(shift.x, shift.y) > S.MINIMAP_ROSTER_RECENTER_DIP) return false;
  S.minimapRosterShift = shift;
  const previousMinimapCount = S.minimapMarkerCount;
  refreshMinimapMarkerCount();
  broadcast('markers:shift', shift);
  if (S.minimapMarkerCount !== previousMinimapCount) broadcastMinimapState();
  return true;
}

function markerSignature(list: MarkerRow[], minimap: boolean): string {
  return list.map((m) => `${m.map_id}:${m.point_id}:${m.label_id}:${m.atlas_x}:${m.atlas_y}:${m.collected}:${m.favorite}${minimap ? '' : `:${Math.round(m.x)}:${Math.round(m.y)}`}`).join('|');
}

function storeMinimapRosterForPose(
  pose: MarkerPose,
  minimap: boolean,
  circleDip: ReturnType<typeof minimapCircleToDip>,
  scale: number,
  markerSize: number,
  metrics: { radius: number; hitHalf: number },
  list: MarkerRow[],
  signature: string,
): void {
  if (minimap && circleDip && pose.player && pose.circle) {
    S.minimapRoster = {
      mapId: pose.mapId, floor: pose.floor, scale, circle: pose.circle, circleDip,
      gameScale: { x: S.gameScale.x, y: S.gameScale.y },
      origin: { x: pose.player.x, y: pose.player.y },
      markers: list, markerSize,
      half: Math.max(metrics.radius, metrics.hitHalf) + 1,
      hitHalf: metrics.hitHalf,
      signature, builtAt: Date.now(),
    };
    S.minimapRosterShift = { x: 0, y: 0 };
    refreshMinimapMarkerCount();
    return;
  }
  clearMinimapRoster();
  S.minimapMarkerCount = 0;
}

function minimapMarkersLogLine(pose: MarkerPose, candidatesCount: number, scan: MarkerScanResult, hideDone: boolean): string {
  const circleDip = S.minimapCircleDip;
  const circleInfo = circleDip ? `${Math.round(circleDip.x)},${Math.round(circleDip.y)},${Math.round(circleDip.radius)}` : 'null';
  const anchorX = Math.round(pose.player?.x ?? 0);
  const anchorY = Math.round(pose.player?.y ?? 0);
  return `마커 ${S.minimapMarkerCount}개 표시 (map=${pose.mapId} anchor=${anchorX},${anchorY} scale=${(pose.minimapScale ?? 1).toFixed(2)} circle=${Math.round(pose.circle?.radius ?? 0)} candidates=${candidatesCount} roster=${scan.list.length} skipFloor=${scan.skippedFloor} skipFilter=${scan.skippedFilter} skipDone=${scan.skippedDone} skipProj=${scan.skippedProject} skipClip=${scan.skippedClip} hideDone=${hideDone} circleDip=${circleInfo} gameScale=${S.gameScale.x.toFixed(3)},${S.gameScale.y.toFixed(3)} sample=${scan.sample || '-'})`;
}

function logMinimapPush(
  pose: MarkerPose,
  candidatesCount: number,
  scan: MarkerScanResult,
  hideDone: boolean,
): void {
  // 보정 중에는 마커가 0개인지, 앵커/배율 문제인지 로그로 확인할 수 있게 한다.
  const logSig = `${pose.mapId}:${Math.round(pose.player?.x ?? 0)}:${Math.round(pose.player?.y ?? 0)}:${S.minimapMarkerCount}`;
  if (logSig === S.lastMinimapMarkerLog || Date.now() - S.lastMinimapMarkerLogAt < S.MINIMAP_LOG_MIN_INTERVAL_MS) return;
  S.lastMinimapMarkerLog = logSig;
  S.lastMinimapMarkerLogAt = Date.now();
  log(S.db, 'info', 'minimap', minimapMarkersLogLine(pose, candidatesCount, scan, hideDone));
}

function clearMarkersForEmptyPose(broadcastChanges: boolean): void {
  clearMinimapRoster(broadcastChanges);
  if (broadcastChanges) clearBroadcastMarkers();
  else clearCurrentMarkers();
}

function hideSuppressedMinimapMarkers(broadcastChanges: boolean): void {
  clearMinimapRoster(broadcastChanges);
  if (S.currentMarkers.length === 0 && S.rosterSignature === '') return;
  if (broadcastChanges) clearBroadcastMarkers();
  else clearCurrentMarkers();
}

function calibrationFieldForPush(pose: MarkerPose, minimap: boolean): typeof S.calibrationField {
  if (minimap || !S.calibrationField || S.calibrationFieldKey !== calibrationScopeKey(pose.mapId, pose.floor)) return null;
  return S.calibrationField;
}

function loadMarkerCandidates(pose: MarkerPose, rosterReachDip: number) {
  return S.candidateCache.get(
    `${S.persist.profileId}:${pose.mapId}:${pose.floor}:${pose.mode}`,
    bboxForPose(pose, rosterReachDip),
    (bounds) => S.persist.markersInBBox(pose.mapId, bounds),
  ).map((m) => ({ ...m, map_id: pose.mapId }));
}

function createPushContext(
  pose: MarkerPose,
  minimap: boolean,
  metrics: { radius: number; hitHalf: number },
  circleDip: ReturnType<typeof minimapCircleToDip>,
  rosterReachDip: number,
  calibrationField: typeof S.calibrationField,
  state: NonNullable<typeof S.markerStateCache>,
): MarkerPushContext {
  const { width, height } = S.gameContent;
  return {
    filters: {
      hideDone: state.hideDone,
      collectedIds: state.collected,
      favoriteIds: state.favorites,
      globalFilters: Object.fromEntries(state.filters),
      regionalFilters: panelPreferences().regionFilters ?? {},
    },
    view: {
      width,
      height,
      viewport: { width, height },
      zones: buildMarkerZones(width, height, minimap),
      half: metrics.hitHalf + 2,
    },
    projection: {
      pose,
      minimap,
      rosterReachDip,
      circleDip,
      calibrationField,
    },
  };
}

function publishMarkerPush(
  pose: MarkerPose,
  minimap: boolean,
  refresh: boolean,
  scan: MarkerScanResult,
  hideDone: boolean,
  candidatesCount: number,
  previousMinimapCount: number,
  broadcastChanges: boolean,
): void {
  S.currentMarkers = scan.list;
  const signature = markerSignature(scan.list, minimap);
  const shouldBroadcast = broadcastChanges && (minimap || refresh || signature !== S.rosterSignature);
  S.rosterSignature = signature;
  if (shouldBroadcast) {
    broadcast('markers:set', scan.list);
    // 마커가 커서 아래 새로 나타난 경우에도 이동 없이 말풍선이 뜨도록 호버를 다시 주입한다.
    if (!minimap) sendOverlayHoverMove(true);
  }
  if (!minimap && scan.list.length > 0 && isMarkerLogDue()) {
    markMarkerLogEmitted();
    log(S.db, 'info', 'overlay', `마커 ${scan.list.length}개 표시`);
  }
  if (!minimap) return;
  logMinimapPush(pose, candidatesCount, scan, hideDone);
  if (broadcastChanges && S.minimapMarkerCount !== previousMinimapCount) broadcastMinimapState();
}

interface MarkerPushPreparation {
  markerSize: number;
  metrics: { radius: number; hitHalf: number };
  scale: number;
  circleDip: ReturnType<typeof minimapCircleToDip>;
  calibrationField: typeof S.calibrationField;
  state: NonNullable<typeof S.markerStateCache>;
  candidates: ReturnType<typeof loadMarkerCandidates>;
  ctx: MarkerPushContext;
}

function resolvePushGeometry(pose: MarkerPose, minimap: boolean): { markerSize: number; metrics: { radius: number; hitHalf: number }; scale: number; circleDip: ReturnType<typeof minimapCircleToDip> } {
  const markerSize = panelPreferences().markerSize;
  const metrics = minimap ? minimapMarkerMetrics(markerSize) : markerMetrics(markerSize, S.markerZoomScale);
  const scale = minimap ? (pose.minimapScale ?? 1) : 1;
  const circleDip = minimap && pose.circle ? minimapCircleToDip(pose.circle, S.gameScale) : null;
  return { markerSize, metrics, scale, circleDip };
}

function resolvePushReachDip(minimap: boolean, metrics: { radius: number; hitHalf: number }, circleDip: ReturnType<typeof minimapCircleToDip>): number {
  if (!minimap || !circleDip) return 0;
  return minimapRosterReachDip(metrics, circleDip);
}

function prepareMarkerPush(pose: MarkerPose, minimap: boolean, refresh: boolean): MarkerPushPreparation | null {
  const { markerSize, metrics, scale, circleDip } = resolvePushGeometry(pose, minimap);
  if (minimap && !refresh && tryMinimapShiftFastPath(pose, markerSize, metrics, circleDip)) return null;
  if (!minimap) clearMinimapRoster();
  const state = ensureMarkerStateCache(pose);
  const rosterReachDip = resolvePushReachDip(minimap, metrics, circleDip);
  const calibrationField = calibrationFieldForPush(pose, minimap);
  const candidates = loadMarkerCandidates(pose, rosterReachDip);
  const ctx = createPushContext(pose, minimap, metrics, circleDip, rosterReachDip, calibrationField, state);
  return { markerSize, metrics, scale, circleDip, calibrationField, state, candidates, ctx };
}

function syncPushCaches(refresh: boolean, broadcastChanges: boolean): void {
  if (refresh) invalidateMarkerDataCaches();
  if (broadcastChanges && (refresh || !S.markerStateCache)) broadcastCountsState();
}

function hideSuppressedMinimapIfNeeded(pose: MarkerPose, broadcastChanges: boolean): boolean {
  if (pose.mode !== 'minimap' || !hoyolabMapSuppressesMinimapMarkers()) return false;
  hideSuppressedMinimapMarkers(broadcastChanges);
  return true;
}

/** 마커 로스터/표시 상태를 갱신한다. broadcastChanges=false면 호출자가 이후에 단일 스냅샷으로 브로드캐스트한다. */
export function pushMarkers(refresh = true, broadcastChanges = true): void {
  syncPushCaches(refresh, broadcastChanges);
  const pose = activeMarkerPose();
  if (!pose) { clearMarkersForEmptyPose(broadcastChanges); return; }
  // HoYoLAB 지도 창이 떠 있는 동안에는 미니맵 위 마커를 그리지 않는다.
  // 추적 좌표 자체(activeMarkerPose)는 계속 살아 있어 지도 창 중심 이동에 쓴다.
  if (hideSuppressedMinimapIfNeeded(pose, broadcastChanges)) return;
  const minimap = pose.mode === 'minimap';
  const prepared = prepareMarkerPush(pose, minimap, refresh);
  if (!prepared) return;
  const { markerSize, metrics, scale, circleDip, calibrationField, state, candidates, ctx } = prepared;
  const scan = collectMarkerRows(candidates, ctx);
  appendSyntheticRows(scan.list, ctx);
  if (calibrationField) S.calibrationFieldStats = calibrationField.stats();
  const previousMinimapCount = S.minimapMarkerCount;
  storeMinimapRosterForPose(pose, minimap, circleDip, scale, markerSize, metrics, scan.list, markerSignature(scan.list, minimap));
  publishMarkerPush(pose, minimap, refresh, scan, state.hideDone, candidates.length, previousMinimapCount, broadcastChanges);
  if (broadcastChanges && S.minimapRoster) broadcast('markers:shift', { x: 0, y: 0 });
}


/** 마커 후보/수집 상태 캐시만 비운다. 로스터/렌더러 표시는 유지된다. */
export function invalidateMarkerDataCaches(): void {
  S.candidateCache.clear();
  S.markerStateCache = null;
}

/** 마커 투영 캐시/로스터/서명을 함께 초기화한다. */
export function resetMarkerPresentationCaches(): void {
  invalidateMarkerDataCaches();
  clearMinimapRoster();
  S.rosterSignature = '';
}

/** 렌더러 브로드캐스트 없이 현재 마커 목록/서명만 비운다. */
export function clearCurrentMarkers(): void {
  S.currentMarkers = [];
  S.rosterSignature = '';
}

/** 렌더러 마커 목록을 비우고 변경을 브로드캐스트한다. */
export function clearBroadcastMarkers(): void {
  clearCurrentMarkers();
  broadcast('markers:set', []);
}

export function clearMinimapRoster(notify = true): void {
  const hadRoster = S.minimapRoster !== null;
  S.minimapRoster = null;
  S.minimapRosterShift = { x: 0, y: 0 };
  S.minimapMarkerCount = 0;
  // 로스터가 사라진 뒤에도 renderer의 마지막 shift가 남지 않게 0을 보낸다.
  if (notify && hadRoster) broadcast('markers:shift', { x: 0, y: 0 });
}

/** 로스터에 담을 반경(DIP). 지금 보이는 한계 + 재구성 여유 + 슬랙. */
export function minimapRosterReachDip(metrics: { radius: number; hitHalf: number }, circleDip: MinimapCircle): number {
  return minimapVisibleLimit(metrics, circleDip) + S.MINIMAP_ROSTER_RECENTER_DIP + S.MINIMAP_ROSTER_SLACK_DIP;
}

/** 마커 중심이 이 반경(DIP) 안이면 완전히 보이는 것으로 취급한다(기존 클리핑 규칙). */
export function minimapVisibleLimit(metrics: { radius: number; hitHalf: number }, circleDip: MinimapCircle): number {
  return Math.max(0, circleDip.radius - Math.max(metrics.radius, metrics.hitHalf) - 2);
}

export function minimapRosterMatches(
  roster: MinimapRoster,
  pose: MarkerPose,
  scale: number,
  markerSize: number,
  metrics: { radius: number; hitHalf: number },
): boolean {
  const circle = pose.circle;
  const circleDip = S.minimapCircleDip;
  if (!circle || !circleDip) return false;
  return roster.mapId === pose.mapId
    && roster.floor === pose.floor
    && roster.markerSize === markerSize
    && roster.hitHalf === metrics.hitHalf
    && Math.abs(roster.scale - scale) <= 1e-9
    && Math.abs(roster.circle.x - circle.x) <= 1e-3
    && Math.abs(roster.circle.y - circle.y) <= 1e-3
    && Math.abs(roster.circle.radius - circle.radius) <= 1e-3
    && Math.abs(roster.circleDip.x - circleDip.x) <= 1e-3
    && Math.abs(roster.circleDip.y - circleDip.y) <= 1e-3
    && Math.abs(roster.circleDip.radius - circleDip.radius) <= 1e-3
    && Math.abs(roster.gameScale.x - S.gameScale.x) <= 1e-9
    && Math.abs(roster.gameScale.y - S.gameScale.y) <= 1e-9;
}
