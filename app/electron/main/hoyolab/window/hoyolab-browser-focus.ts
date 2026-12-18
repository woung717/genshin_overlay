// 게임 지도 위치를 HoYoLAB 지도 중심 이동으로 연계한다.
import type { HoyolabFocusResponse } from '../../../hoyolab/hoyolab';
import { FocusPoint, focusPointFromPose, pickStaleFocus, shouldFocus, HOYOLAB_ATLAS_OFFSETS as HOYOLAB_OFFSET } from '../../../hoyolab/browser-focus';
import { log } from '../../../data/db';
import { logFailure } from '../../../support/errorhandler';
import { viewBBox } from '../../../map/projection';
import { pushMarkers } from '../../minimap/minimap-roster-push';
import { isBooleanSetting } from '../../../data/persist/persist-base';
import { S } from '../../../main-state';

function resolveCurrentMapFocusPoint(now: number): { point: FocusPoint | null; failed: boolean } {
  if (!(S.mapOpen && S.mapLocated && S.currentMapId != null && S.latestLocation)) return { point: null, failed: false };
  const captureWidth = S.lastCaptureRaster.width > 0 ? S.lastCaptureRaster.width : S.gameContent.width * S.gameScale.x;
  const captureHeight = S.lastCaptureRaster.height > 0 ? S.lastCaptureRaster.height : S.gameContent.height * S.gameScale.y;
  const point = focusPointFromPose(S.currentMapId, S.latestLocation.affine, captureWidth, captureHeight);
  if (!point) return { point: null, failed: true };
  S.lastFocusPoint = { mapId: point.mapId, x: point.x, y: point.y, at: now };
  return { point, failed: false };
}

export function maybeFocusBrowserMap(opts: { force?: boolean; requireSetting?: boolean; wait?: boolean } = {}): { ok: boolean; reason?: string; skipped?: boolean; stale?: boolean; focus?: Promise<HoyolabFocusResponse | null> } {
  const force = opts.force === true;
  if (S.fixtureMode) return { ok: false, reason: 'fixture 모드에서는 지도 이동을 보내지 않습니다.' };
  const follow = S.persist.getSettingValidated<boolean>('browser.follow_game', false, isBooleanSetting);
  const now = Date.now();
  // 현재 게임 지도·위치가 확인되면 항상 마지막 인식 지점을 갱신한다.
  // 자동 반영이 꺼져 있어도 수동 '현재 위치로 이동'은 이 값을 사용할 수 있다.
  const current = resolveCurrentMapFocusPoint(now);
  if (current.failed) return { ok: false, reason: '지원하지 않는 지도이거나 좌표를 계산할 수 없습니다.' };
  if (opts.requireSetting && !follow) return { ok: false, reason: '게임 위치 추적이 꺼져 있습니다.' };
  if (!force && !follow) return { ok: false, reason: '게임 위치 추적이 꺼져 있습니다.' };
  // 수동 이동은 게임 지도를 닫은 뒤에도 최근 인식 위치로 한 번 이동할 수 있다.
  let point: FocusPoint | null = current.point;
  let stale = false;
  if (!point && force) {
    point = pickStaleFocus(S.lastFocusPoint, now);
    stale = point !== null;
  }
  if (!point) {
    return { ok: false, reason: '게임 지도 위치가 아직 확인되지 않았습니다. 게임 지도를 연 뒤 다시 시도해 주세요.' };
  }
  if (!force && !shouldFocus(S.lastBrowserFocus, point, now)) return { ok: true, skipped: true };
  const focus = S.sync.focusRemote(point.mapId, point.x, point.y);
  if (!focus) {
    return { ok: false, reason: 'HoYoLAB 관리 창이 준비되지 않았습니다.' };
  }
  S.lastBrowserFocus = { mapId: point.mapId, x: point.x, y: point.y, at: now };
  return opts.wait ? { ok: true, stale, focus } : { ok: true, stale };
}

export function scheduleBrowserQuery(): void {
  if (S.fixtureMode) {
    log(S.db, 'info', 'guard', 'fixture 모드: 원격 조회 계획 자체 없음(브라우저 쿼리 스케줄 안 함)'); // 설계 차단 — 위반 아님
    return;
  }
  if (S.browserQueryTimer) return;
  S.browserQueryTimer = setTimeout(() => {
    S.browserQueryTimer = undefined;
    void runBrowserQuery().catch((error) => {
      logFailure(S.db, 'warn', 'sync', '원격 조회 실패', error);
    });
  }, 1200);
}

type AtlasBBox = ReturnType<typeof viewBBox>;

function collectBrowserQueryCandidateMaps(atlasBBox: AtlasBBox): Set<number> {
  const candidateMaps = new Set<number>();
  if (S.currentMapId) {
    candidateMaps.add(S.currentMapId);
    return candidateMaps;
  }
  for (const mid of Object.keys(HOYOLAB_OFFSET)) {
    const [ox, oy] = HOYOLAB_OFFSET[Number(mid)];
    const rx = (atlasBBox.x0 - ox) * 2;
    const ry = (atlasBBox.y0 - oy) * 2;
    if (Math.abs(rx) < S.BROWSER_QUERY_COORD_LIMIT && Math.abs(ry) < S.BROWSER_QUERY_COORD_LIMIT) candidateMaps.add(Number(mid));
  }
  return candidateMaps;
}

function hoyolabQueryBBox(atlasBBox: AtlasBBox, ox: number, oy: number): AtlasBBox {
  // 세계 좌표계 명시: bbox는 HoYoLAB remote(x_pos,y_pos) 좌표로 전달한다.
  return {
    x0: (atlasBBox.x0 - ox) * 2, y0: (atlasBBox.y0 - oy) * 2,
    x1: (atlasBBox.x1 - ox) * 2, y1: (atlasBBox.y1 - oy) * 2,
  };
}

function browserRemoteFloorId(floorId: number | null | undefined): number | null {
  if (!Number.isSafeInteger(floorId) || Number(floorId) <= 0) return null;
  return Number(floorId);
}

function applyBrowserRemoteResult(mid: number, ox: number, oy: number, remoteResult: Awaited<ReturnType<typeof S.sync.refreshRemote>>): void {
  if (!remoteResult?.ok || !Array.isArray(remoteResult.markers)) return;
  const rows = remoteResult.markers.map((mk) => ({
    map_id: mid,
    point_id: mk.point_id,
    label_id: mk.label_id,
    area_id: mk.area_id,
    x: mk.x * 0.5 + ox,
    y: mk.y * 0.5 + oy,
    floor_id: browserRemoteFloorId(mk.floor_id),
    group_id: null as number | null,
    source: 'browser',
  }));
  if (remoteResult.markers_truncated) {
    log(S.db, 'warn', 'sync', `지도 ${mid} 원격 좌표가 응답 크기 제한으로 일부 생략됨`);
  } else if (rows.length) {
    S.persist.upsertMarkers(rows);
    S.markerTotals.clear();
  }
  pushMarkers();
}

export async function runBrowserQuery(): Promise<void> {
  if (S.fixtureGuard.denyRemote('runBrowserQuery')) return;
  if (!S.latestLocation) return;
  const atlasBBox = viewBBox(S.gameContent, S.latestLocation.affine, S.gameScale, 64);
  const candidateMaps = collectBrowserQueryCandidateMaps(atlasBBox);
  for (const mid of candidateMaps) {
    const [ox, oy] = HOYOLAB_OFFSET[mid];
    const remoteResult = await S.sync.refreshRemote(mid, hoyolabQueryBBox(atlasBBox, ox, oy), null, 'location_changed');
    applyBrowserRemoteResult(mid, ox, oy, remoteResult);
  }
}


