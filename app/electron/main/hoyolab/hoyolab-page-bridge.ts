// HoYoLAB 공유 WebContentsView/브리지/접기 상태 통신.
import { buildHoyolabPageBridgeScript, isAllowedHoyolabUrl, parseHoyolabAreas, type HoyolabArea } from '../../hoyolab/hoyolab-map';
import type { HoyolabLabelVisibility } from '../../hoyolab/hoyolab-filter-sync';
import type { HoyolabDetailResponse, HoyolabLabelsWriteResponse } from '../../hoyolab/hoyolab-types';
import { validateManagerDetailResponse, validateManagerLabelsWriteResponse } from '../../hoyolab/hoyolab-manager';
import type { HoyolabAreaResult, HoyolabCenterResult } from '../../main-types';
import { isRecord, nonNegativeInt, positiveInt } from '../../data/number-guards';
import { logFailure } from '../../support/errorhandler';
import { S } from '../../main-state';

export function hoyolabWebContents(): Electron.WebContents | null {
  const wc = S.hoyolabView?.webContents;
  return wc && !wc.isDestroyed() ? wc : null;
}

export function hoyolabManagerOpen(): boolean {
  // 관리 창은 오버레이 지도 창과 같은 HoYoLAB 페이지(view)를 쓴다.
  return Boolean(S.hoyolabView && !S.hoyolabView.webContents.isDestroyed());
}

function hasAllowedHoyolabUrl(wc: Electron.WebContents): boolean {
  try {
    return isAllowedHoyolabUrl(wc.getURL());
  } catch {
    return false;
  }
}

export async function ensureHoyolabPageBridge(): Promise<boolean> {
  const wc = hoyolabWebContents();
  if (!wc || !hasAllowedHoyolabUrl(wc)) return false;
  if (S.hoyolabMapBridgeReady) return true;
  const installed = await wc.executeJavaScript(
    `Boolean(window.__genshinOverlayHoyolab && window.__genshinOverlayHoyolab.version === 21)`,
    true,
  );
  if (!installed) await wc.executeJavaScript(buildHoyolabPageBridgeScript(), true);
  S.hoyolabMapBridgeReady = true;
  sendHoyolabCollapseState();
  return true;
}

/** 페이지의 접기/펼치기 버튼 상태(아이콘/표시 여부)를 공유 preload를 통해 갱신한다. */
export function sendHoyolabCollapseState(): void {
  const wc = hoyolabWebContents();
  if (!wc || wc.isDestroyed() || wc.isLoading()) return;
  try {
    wc.send('hoyolab_map:collapse_state', {
      type: 'collapse_state',
      collapsed: S.hoyolabMapCollapsed,
      hidden: S.hoyolabManagerMode,
    });
  } catch { /* page may be navigating */ }
}

export interface HoyolabPageAreaList {
  areas: HoyolabArea[];
  currentId: number | null;
  currentMapId: number | null;
}

export interface HoyolabPlayerMarkerResult {
  ok: boolean;
  paused: boolean;
}

const AREA_FETCH_FAILURE_LOG_INTERVAL_MS = 10_000;
let lastAreaFetchFailureLogAt = 0;

function logAreaFetchFailure(error: unknown): void {
  const now = Date.now();
  if (now - lastAreaFetchFailureLogAt < AREA_FETCH_FAILURE_LOG_INTERVAL_MS) return;
  lastAreaFetchFailureLogAt = now;
  logFailure(S.db, 'warn', 'hoyolab-map', '지역 목록 조회 실패', error);
}

const LABEL_FILTER_APPLY_FAILURE_LOG_INTERVAL_MS = 5_000;
let lastLabelFilterApplyFailureLogAt = 0;

function logLabelFilterApplyFailure(error: unknown): void {
  const now = Date.now();
  if (now - lastLabelFilterApplyFailureLogAt < LABEL_FILTER_APPLY_FAILURE_LOG_INTERVAL_MS) return;
  lastLabelFilterApplyFailureLogAt = now;
  logFailure(S.db, 'warn', 'hoyolab-map', '지도 창 타입 필터 적용 실패', error);
}

let lastPlayerMarkerFailureLogAt = 0;

function playerMarkerFailure(error: unknown): HoyolabPlayerMarkerResult {
  const now = Date.now();
  if (now - lastPlayerMarkerFailureLogAt >= S.MARKER_LOG_THROTTLE_MS) {
    lastPlayerMarkerFailureLogAt = now;
    logFailure(S.db, 'warn', 'hoyolab-map', '지도 페이지 플레이어 마커 갱신 실패', error);
  }
  return { ok: false, paused: false };
}

function readyBridgeWebContents(): Electron.WebContents | null {
  const wc = hoyolabWebContents();
  return wc && !wc.isLoading() ? wc : null;
}

function parseAreasPageResult(result: unknown): HoyolabPageAreaList | null {
  if (!isRecord(result) || result.ok !== true) return null;
  const current = isRecord(result.current) ? result.current : null;
  const currentId = Number(current?.id);
  const currentMapId = Number(current?.map_id);
  return {
    areas: parseHoyolabAreas(result.areas),
    currentId: nonNegativeInt(currentId) ? currentId : null,
    currentMapId: positiveInt(currentMapId) ? currentMapId : null,
  };
}

function parseSetAreaPageResult(result: unknown): HoyolabAreaResult {
  if (!isRecord(result)) return { ok: false, reason: 'bad-result' };
  if (result.ok !== true) {
    return { ok: false, reason: typeof result.reason === 'string' ? result.reason : 'page-rejected' };
  }
  const area = isRecord(result.area)
    ? result.area as { id?: unknown; name?: unknown; map_id?: unknown }
    : undefined;
  return {
    ok: true,
    changed: result.changed === true,
    paused: result.paused === true,
    area,
  };
}

function parseCenterPageResult(result: unknown): HoyolabCenterResult {
  if (!isRecord(result)) return { ok: false, reason: 'bad-result' };
  if (result.ok !== true) {
    return { ok: false, reason: typeof result.reason === 'string' ? result.reason : 'page-rejected' };
  }
  return {
    ok: true,
    via: result.via === 'router' ? 'router' : 'map',
    paused: result.paused === true,
  };
}

/** 공유 HoYoLAB 페이지의 지도 브리지 메서드를 타입/검증된 단일 경로로 호출한다. */
export const hoyolabPageBridge = {
  async areas(): Promise<HoyolabPageAreaList | null> {
    const wc = readyBridgeWebContents();
    if (!wc) return null;
    try {
      if (!(await ensureHoyolabPageBridge())) return null;
      const result = await wc.executeJavaScript(`window.__genshinOverlayHoyolab.areas()`, true);
      return parseAreasPageResult(result);
    } catch (error) {
      S.hoyolabMapBridgeReady = false;
      logAreaFetchFailure(error);
      return null;
    }
  },

  async setArea(areaId: number): Promise<HoyolabAreaResult> {
    const wc = hoyolabWebContents();
    if (!wc) return { ok: false, reason: 'window-closed' };
    if (wc.isLoading()) return { ok: false, reason: 'loading' };
    try {
      if (!(await ensureHoyolabPageBridge())) return { ok: false, reason: 'loading' };
      const result = await wc.executeJavaScript(
        `window.__genshinOverlayHoyolab.setArea(${Math.round(areaId)})`,
        true,
      );
      return parseSetAreaPageResult(result);
    } catch (error) {
      S.hoyolabMapBridgeReady = false;
      logFailure(S.db, 'warn', 'hoyolab-map', '지역 선택 실패', error);
      return { ok: false, reason: String(error).slice(0, 180) };
    }
  },

  async setCenter(mapId: number, x: number, y: number): Promise<HoyolabCenterResult> {
    const wc = hoyolabWebContents();
    if (!wc) return { ok: false, reason: 'window-closed' };
    if (wc.isLoading()) return { ok: false, reason: 'loading' };
    try {
      if (!(await ensureHoyolabPageBridge())) return { ok: false, reason: 'loading' };
      const result = await wc.executeJavaScript(
        `window.__genshinOverlayHoyolab.setCenter(${Math.round(mapId)}, ${Number(x)}, ${Number(y)})`,
        true,
      );
      return parseCenterPageResult(result);
    } catch (error) {
      S.hoyolabMapBridgeReady = false;
      logFailure(S.db, 'warn', 'hoyolab-map', '지도 중심 이동 실패', error);
      return { ok: false, reason: String(error).slice(0, 180) };
    }
  },

  async setPlayerMarker(heading: number, visible: boolean): Promise<HoyolabPlayerMarkerResult> {
    const wc = readyBridgeWebContents();
    if (!wc) return { ok: false, paused: false };
    try {
      if (!(await ensureHoyolabPageBridge())) return { ok: false, paused: false };
      const result = await wc.executeJavaScript(
        `window.__genshinOverlayHoyolab.setPlayerMarker(${Number(heading).toFixed(1)}, ${visible ? 'true' : 'false'})`,
        true,
      );
      return {
        ok: isRecord(result) && result.ok === true,
        paused: isRecord(result) && result.paused === true,
      };
    } catch (error) {
      S.hoyolabMapBridgeReady = false;
      return playerMarkerFailure(error);
    }
  },

  async detail(pointId: number): Promise<HoyolabDetailResponse | null> {
    const wc = readyBridgeWebContents();
    if (!wc) return null;
    try {
      if (!(await ensureHoyolabPageBridge())) return null;
      const raw = await wc.executeJavaScript(
        `(() => { const b = window.__genshinOverlayHoyolab; return b && typeof b.detail === 'function' ? b.detail(${pointId}) : null; })()`,
        true,
      );
      if (raw === null || raw === undefined) return null;
      const validated = validateManagerDetailResponse(raw);
      if (validated) return validated;
      return { ok: false, point_id: pointId, content: '', img: null, error: 'HoYoLAB 지도 응답 형식 오류' };
    } catch (error) {
      S.hoyolabMapBridgeReady = false;
      logFailure(S.db, 'warn', 'hoyolab-map', 'HoYoLAB 지도 상세 호출 실패', error);
      return S.detailFailure(pointId, `HoYoLAB 지도 호출 실패: ${String(error).slice(0, 180)}`);
    }
  },

  async setLabels(rows: HoyolabLabelVisibility[]): Promise<HoyolabLabelsWriteResponse | null> {
    const wc = readyBridgeWebContents();
    if (!wc) return null;
    try {
      if (!(await ensureHoyolabPageBridge())) return null;
      const raw = await wc.executeJavaScript(
        `window.__genshinOverlayHoyolab.setLabels(${JSON.stringify(rows)})`,
        true,
      );
      return validateManagerLabelsWriteResponse(raw);
    } catch (error) {
      S.hoyolabMapBridgeReady = false;
      logLabelFilterApplyFailure(error);
      return null;
    }
  },
};
