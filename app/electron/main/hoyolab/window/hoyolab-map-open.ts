// HoYoLAB 지도 페이지 중심/지역 선택과 상태 페이로드.
import { shouldCenterHoyolabMap, hoyolabMapTarget, findWholeMapArea, type HoyolabArea, parseHoyolabAreas } from '../../../hoyolab/hoyolab-map';
import type { FocusPoint } from '../../../hoyolab/browser-focus';
import { log } from '../../../data/db';
import { activeMarkerPose } from '../../minimap/minimap-pose-projection';
import { hoyolabPageBridge, hoyolabWebContents } from '../hoyolab-page-bridge';
import { broadcastHoyolabMapState, hoyolabMapFollowGame } from './hoyolab-map-state';
import { broadcast } from '../../overlay/broadcast';
import type { HoyolabAreaResult, HoyolabCenterResult, HoyolabMapCenterResult } from '../../../main-types';
import { logFailure } from '../../../support/errorhandler';
import { S } from '../../../main-state';

function missingHoyolabTargetResult(pose: ReturnType<typeof activeMarkerPose>, force: boolean): HoyolabMapCenterResult {
  if (pose) {
    S.hoyolabMapLastError = `지원하지 않는 지도/좌표입니다 (map ${pose.mapId})`;
    broadcastHoyolabMapState();
    if (force) return { ok: false, reason: S.hoyolabMapLastError };
  }
  if (force) return { ok: false, reason: '아직 위치가 인식되지 않았습니다. 미니맵 추적이 잡히거나 게임 지도를 열어 주세요.' };
  return { ok: false, reason: 'no-target' };
}

function recordHoyolabCenterSuccess(target: FocusPoint, after: number): HoyolabMapCenterResult {
  S.hoyolabMapLastSent = { mapId: target.mapId, x: target.x, y: target.y, at: after };
  S.hoyolabMapLastCenterAt = after;
  S.hoyolabMapPageReady = true;
  S.hoyolabMapLastError = null;
  S.hoyolabMapRetryAt = 0;
  broadcastHoyolabMapState();
  return { ok: true };
}

function recordHoyolabRouterSwitch(after: number): HoyolabMapCenterResult {
  // 라우트 전환 중에는 새 지도 컴포넌트가 준비될 때까지 잠시 쉰다.
  S.hoyolabMapLastSent = null;
  S.hoyolabMapPageReady = false;
  S.hoyolabMapLastError = 'HoYoLAB 지도 전환 중';
  S.hoyolabMapRetryAt = after + 800;
  broadcastHoyolabMapState(true);
  return { ok: true, skipped: true };
}

function recordHoyolabCenterFailure(reasonInput: string | undefined, after: number, force: boolean): HoyolabMapCenterResult {
  S.hoyolabMapPageReady = false;
  const reason = reasonInput ?? 'unknown';
  S.hoyolabMapLastError = reason === 'no-map' || reason === 'no-root' || reason === 'loading'
    ? 'HoYoLAB 지도 페이지 준비 중'
    : `지도 중심 이동 실패: ${reason}`;
  S.hoyolabMapRetryAt = after + 500;
  broadcastHoyolabMapState();
  if (force) return { ok: false, reason: S.hoyolabMapLastError };
  return { ok: false, reason };
}

export async function centerHoyolabMap(force = false): Promise<HoyolabMapCenterResult> {
  const win = S.hoyolabMapWin;
  if (!win || win.isDestroyed()) return { ok: false, reason: 'HoYoLAB 지도 창이 열려 있지 않습니다.' };
  const pose = activeMarkerPose();
  const target = hoyolabMapTargetFromPose(pose);
  const now = Date.now();
  if (!target) return missingHoyolabTargetResult(pose, force);
  S.hoyolabMapLastTargetAt = now;
  S.hoyolabMapLastMapId = target.mapId;
  S.hoyolabMapLastFloor = pose?.floor ?? null;
  // 지역 선택은 좌표로 자동 전환하지 않고 전체(티바트)로 고정한다(브리지에서
  // fitBounds는 잠시 막아 추적 중심/배율이 튀지 않게 한다). 그 뒤 중심을 보낸다.
  await syncHoyolabMapWholeArea(target.mapId);
  if (!force && !shouldCenterHoyolabMap(S.hoyolabMapLastSent, target, now)) {
    return { ok: true, skipped: true };
  }
  const result = await setHoyolabPageCenter(target.mapId, target.x, target.y);
  const after = Date.now();
  if (result.ok && result.paused) {
    S.hoyolabMapRetryAt = after + 250;
    broadcastHoyolabMapState();
    return { ok: true, paused: true };
  }
  if (result.ok && result.via === 'map') return recordHoyolabCenterSuccess(target, after);
  if (result.ok && result.via === 'router') return recordHoyolabRouterSwitch(after);
  return recordHoyolabCenterFailure(result.reason, after, force);
}

export function hoyolabMapTargetFromPose(pose: ReturnType<typeof activeMarkerPose>): FocusPoint | null {
  if (!pose) return null;
  return hoyolabMapTarget({
    mapId: pose.mapId,
    mode: pose.mode,
    player: pose.player ?? null,
    affine: pose.affine,
    playerCapture: pose.mode === 'map' ? (S.latestLocation?.player ?? null) : null,
    captureWidth: S.gameContent.width * S.gameScale.x,
    captureHeight: S.gameContent.height * S.gameScale.y,
  });
}

/**
 * HoYoLAB 지도 페이지의 지역 선택을 지도 전체(티바트)로 고정한다.
 * 좌표 기반 자동 전환은 하지 않는다. 조작 모드 중에는 건드리지 않고,
 * 끝나면 invalidate된 상태를 다시 읽어 전체로 고정한다.
 */
function prepareWholeAreaRefresh(mapId: number): boolean {
  const mapChanged = S.hoyolabMapLastAreaMapId !== mapId;
  if (mapChanged) {
    // 지도가 바뀌면 이전 지도의 지역 id를 비교 기준으로 쓰지 않는다.
    S.hoyolabMapLastAreaId = null;
    S.hoyolabMapLastAreaName = null;
    S.hoyolabMapLastAreaMapId = mapId;
  }
  return mapChanged || S.hoyolabMapLastAreaId === null;
}

function syncPageAreaWithoutWholeMap(areas: HoyolabArea[], mapId: number): void {
  // 전체 지역이 없는 지도: 페이지가 고른 지역을 표시 상태에만 반영한다.
  if (S.hoyolabMapPageAreaMapId !== mapId || S.hoyolabMapPageAreaId === null) return;
  const current = areas.find((a) => a.map_id === mapId && a.id === S.hoyolabMapPageAreaId);
  if (!current || (current.id === S.hoyolabMapLastAreaId && current.name === S.hoyolabMapLastAreaName)) return;
  S.hoyolabMapLastAreaId = current.id;
  S.hoyolabMapLastAreaName = current.name;
  broadcastHoyolabMapState();
}

function updateWholeAreaNameIfChanged(area: HoyolabArea): void {
  if (S.hoyolabMapLastAreaName === area.name) return;
  S.hoyolabMapLastAreaName = area.name;
  broadcastHoyolabMapState();
}

function logWholeAreaSetFailure(mapId: number, area: HoyolabArea, reason: string | undefined): void {
  // 지도 경로 전환 중이면 다음 tick에 다시 시도한다.
  if (reason === 'map-mismatch' || reason === 'loading' || Date.now() - S.hoyolabMapAreaErrorAt <= 10_000) return;
  S.hoyolabMapAreaErrorAt = Date.now();
  log(S.db, 'warn', 'hoyolab-map', `지역 전체 고정 실패 map=${mapId} area=${area.id}(${area.name}) reason=${reason ?? 'unknown'}`);
}

function logWholeAreaException(error: unknown): void {
  if (Date.now() - S.hoyolabMapAreaErrorAt <= 10_000) return;
  S.hoyolabMapAreaErrorAt = Date.now();
  logFailure(S.db, 'warn', 'hoyolab-map', '지역 전체 고정 실패', error);
}

function applyWholeAreaResult(mapId: number, area: HoyolabArea, result: HoyolabAreaResult): void {
  if (result.paused) return;
  S.hoyolabMapLastAreaId = area.id;
  S.hoyolabMapLastAreaName = area.name;
  S.hoyolabMapLastAreaMapId = mapId;
  if (result.changed) {
    log(S.db, 'info', 'hoyolab-map', `지역 선택을 전체로 고정 map=${mapId} area=${area.id}(${area.name})`);
  }
  broadcastHoyolabMapState();
}

export async function syncHoyolabMapWholeArea(mapId: number): Promise<void> {
  if (S.hoyolabMapAreaBusy || S.shuttingDown || S.fixtureMode) return;
  if (hoyolabWindowInteractive()) return;
  const wc = hoyolabWebContents();
  if (!wc || wc.isLoading()) return;
  S.hoyolabMapAreaBusy = true;
  try {
    const forceRefresh = prepareWholeAreaRefresh(mapId);
    const areas = await refreshHoyolabAreaList(forceRefresh);
    if (!areas.length) return;
    const area = findWholeMapArea(areas, mapId);
    if (!area) {
      syncPageAreaWithoutWholeMap(areas, mapId);
      return;
    }
    if (area.id === S.hoyolabMapLastAreaId) {
      updateWholeAreaNameIfChanged(area);
      return;
    }
    const result = await setHoyolabPageArea(area.id);
    if (!result.ok) {
      logWholeAreaSetFailure(mapId, area, result.reason);
      return;
    }
    applyWholeAreaResult(mapId, area, result);
  } catch (error) {
    logWholeAreaException(error);
  } finally {
    S.hoyolabMapAreaBusy = false;
  }
}

/** 지도 창이 조작 모드이거나 관리 창 모드로 열려 있는지 판정한다. */
export function hoyolabWindowInteractive(): boolean {
  return S.hoyolabMapInteraction || S.hoyolabManagerMode;
}

function rememberHoyolabAreaList(areas: HoyolabArea[], now: number): HoyolabArea[] | null {
  if (!areas.length) return null;
  S.hoyolabMapAreas = areas;
  S.hoyolabMapAreasAt = now;
  S.hoyolabMapAreasRetryAt = 0;
  return areas;
}

async function fetchHoyolabAreasFromPage(now: number): Promise<HoyolabArea[] | null> {
  const page = await hoyolabPageBridge.areas();
  if (!page) return null;
  S.hoyolabMapPageAreaId = page.currentId;
  S.hoyolabMapPageAreaMapId = page.currentMapId;
  return rememberHoyolabAreaList(page.areas, now);
}

function areaListCacheFresh(force: boolean, now: number): boolean {
  if (force) return false;
  if (!S.hoyolabMapAreas) return false;
  return now - S.hoyolabMapAreasAt < 300_000;
}

function areaListRetryBackoff(force: boolean, now: number): boolean {
  return !force && now < S.hoyolabMapAreasRetryAt;
}

function cachedHoyolabAreas(): HoyolabArea[] {
  return S.hoyolabMapAreas ?? [];
}

function markHoyolabAreaFetchFailed(now: number): HoyolabArea[] {
  S.hoyolabMapAreasRetryAt = now + S.HOYOLAB_AREA_RETRY_MS;
  return cachedHoyolabAreas();
}

/** 페이지의 실제 지역 경계 목록을 읽는다. 지도/지역 데이터가 아직 없으면 잠시 후 재시도. */
export async function refreshHoyolabAreaList(force = false): Promise<HoyolabArea[]> {
  const now = Date.now();
  if (areaListCacheFresh(force, now)) return cachedHoyolabAreas();
  if (areaListRetryBackoff(force, now)) return cachedHoyolabAreas();
  const wc = hoyolabWebContents();
  if (!wc || wc.isLoading()) return cachedHoyolabAreas();
  const fetchResult = await fetchHoyolabAreasFromPage(now);
  return fetchResult ?? markHoyolabAreaFetchFailed(now);
}

export function setHoyolabPageArea(areaId: number): Promise<HoyolabAreaResult> {
  return hoyolabPageBridge.setArea(areaId);
}

export function setHoyolabPageCenter(mapId: number, x: number, y: number): Promise<HoyolabCenterResult> {
  return hoyolabPageBridge.setCenter(mapId, x, y);
}
