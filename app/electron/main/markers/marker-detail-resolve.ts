// 마커 말풍선 상세 조회(관리 창/숨김 지도 창 폴백)와 캐시.
import { logFailure } from '../../support/errorhandler';
import { DETAIL_CACHE_TTL_MS, MarkerDetail, normalizeDetailContent, normalizeDetailImageUrl, DETAIL_CACHE_MAX, type MarkerDetailResult } from '../../map/marker-detail';
import type { HoyolabDetailResponse } from '../../hoyolab/hoyolab';
import { HOYOLAB_MANAGER_NOT_READY_MESSAGE } from '../../hoyolab/hoyolab-manager';
import { hoyolabManagerOpen } from '../hoyolab/hoyolab-page-bridge';
import { fetchHoyolabDetailFromMapWindow } from '../hoyolab/hoyolab-detail-fetch';
import { hoyolabDetailSourceReady, hoyolabManagerDetailUnavailableMessage, hoyolabMapDetailPreparing } from '../hoyolab/hoyolab-detail-readiness';
import { waitForHoyolabManagerReady } from '../hoyolab/hoyolab-manager-state';
import { S } from '../../main-state';

interface ManagerAttempt {
  attempted: boolean;
  response: HoyolabDetailResponse | null;
}

async function fetchReadyManagerDetail(pointId: number): Promise<ManagerAttempt> {
  if (!hoyolabManagerOpen() || !S.hoyolabManagerReady) return { attempted: false, response: null };
  return { attempted: true, response: await S.sync.fetchDetail(pointId) };
}

async function fetchFallbackManagerDetail(pointId: number, managerAttempted: boolean): Promise<ManagerAttempt> {
  if (managerAttempted || !hoyolabManagerOpen()) return { attempted: managerAttempted, response: null };
  const win = S.hoyolabManagerShell ?? S.hoyolabMapWin;
  if (S.hoyolabManagerReady) {
    return { attempted: true, response: await S.sync.fetchDetail(pointId) };
  }
  if (!S.hoyolabManagerLoading || !win || win.isDestroyed()) return { attempted: false, response: null };
  if (!(await waitForHoyolabManagerReady(win, 4000))) return { attempted: false, response: null };
  return { attempted: true, response: await S.sync.fetchDetail(pointId) };
}

function isManagerResponseUsable(response: HoyolabDetailResponse | null): response is HoyolabDetailResponse {
  return Boolean(response) && !(response?.error === HOYOLAB_MANAGER_NOT_READY_MESSAGE && !response.ok);
}

function resolveDetailFailure(
  pointId: number,
  response: HoyolabDetailResponse | null,
): { ok: true; response: HoyolabDetailResponse } | { ok: false; result: MarkerDetailResult } {
  if (!response) {
    const message = hoyolabDetailSourceReady()
      ? 'HoYoLAB 지도 응답 시간 초과 — 잠시 후 다시 시도해야 합니다.'
      : hoyolabManagerDetailUnavailableMessage();
    logMarkerDetailIssue(pointId, message);
    return { ok: false, result: { ok: false, error: message } };
  }
  if (response.ok) return { ok: true, response };
  const error = response.error ?? 'HoYoLAB 마커 상세를 읽지 못했습니다.';
  if (error === HOYOLAB_MANAGER_NOT_READY_MESSAGE) {
    const message = hoyolabManagerDetailUnavailableMessage();
    logMarkerDetailIssue(pointId, message);
    return { ok: false, result: { ok: false, error: message } };
  }
  logMarkerDetailIssue(pointId, error);
  return { ok: false, result: { ok: false, error: error.slice(0, 300) } };
}

function resolveDetailLabelId(pointId: number, response: HoyolabDetailResponse): number | null {
  const row = S.db.prepare('SELECT label_id FROM marker_cache WHERE point_id=? LIMIT 1').get(pointId) as { label_id?: number } | undefined;
  if (Number.isSafeInteger(response.label_id) && Number(response.label_id) > 0) return Number(response.label_id);
  return Number.isSafeInteger(row?.label_id) && Number(row?.label_id) > 0 ? Number(row?.label_id) : null;
}

function rememberMarkerDetail(pointId: number, value: MarkerDetail): void {
  S.markerDetailCache.set(pointId, { at: value.fetched_at, value });
  if (S.markerDetailCache.size <= DETAIL_CACHE_MAX) return;
  const oldest = S.markerDetailCache.keys().next().value;
  if (oldest !== undefined) S.markerDetailCache.delete(oldest);
}

function buildMarkerDetailValue(pointId: number, response: HoyolabDetailResponse): MarkerDetail {
  const labelId = resolveDetailLabelId(pointId, response);
  return {
    point_id: pointId,
    label_id: labelId,
    label_name: labelId === null ? null : (S.persist.labelNames().get(labelId)?.name ?? null),
    content: normalizeDetailContent(response.content),
    image_url: normalizeDetailImageUrl(response.img),
    fetched_at: Date.now(),
  };
}

async function resolveMarkerDetailUncached(pointId: number): Promise<MarkerDetailResult> {
  // 호버는 우발적으로 발생할 수 있으므로 fixture 위반(앱 종료)으로 승격하지 않고
  // 원격 조회만 생략한다. fixture에는 HoYoLAB 관리 창도 열지 않는다.
  if (S.fixtureMode) return { ok: false, error: 'fixture 모드에서는 마커 상세를 읽지 않는다.' };
  let manager = await fetchReadyManagerDetail(pointId);
  let response = isManagerResponseUsable(manager.response) ? manager.response : null;
  if (!response) {
    // 관리 창을 한 번도 열지 않았어도 앱 시작 시 숨김 로딩된 지도 창이
    // 준비되어 있으면 그 페이지에서 공개 상세를 읽는다.
    response = await fetchHoyolabDetailFromMapWindowWhenReady(pointId);
  }
  if (!response) {
    const fallback = await fetchFallbackManagerDetail(pointId, manager.attempted);
    manager = fallback;
    response = fallback.response;
  }
  const resolved = resolveDetailFailure(pointId, response);
  if (!resolved.ok) return resolved.result;
  const value = buildMarkerDetailValue(pointId, resolved.response);
  rememberMarkerDetail(pointId, value);
  return { ok: true, ...value };
}

export async function resolveMarkerDetail(pointId: number): Promise<MarkerDetailResult> {
  if (!Number.isSafeInteger(pointId) || pointId <= 0) return { ok: false, error: '마커 ID 오류' };
  const now = Date.now();
  const cached = S.markerDetailCache.get(pointId);
  if (cached && now - cached.at < DETAIL_CACHE_TTL_MS) return { ok: true, ...cached.value };
  const pending = S.markerDetailInflight.get(pointId);
  if (pending) return pending;
  const task = resolveMarkerDetailUncached(pointId);
  S.markerDetailInflight.set(pointId, task);
  try { return await task; } finally { S.markerDetailInflight.delete(pointId); }
}

export function logMarkerDetailIssue(pointId: number, message: string): void {
  if (Date.now() - S.markerDetailErrorLogAt <= S.MARKER_DETAIL_LOG_INTERVAL_MS) return;
  S.markerDetailErrorLogAt = Date.now();
  try {
    logFailure(S.db, 'warn', 'hoyolab-map', `마커 상세 조회 실패 point=${pointId}: ${message.slice(0, 180)}`, message);
  } catch { /* ignore */ }
}

/** 지도 창 페이지가 아직 로딩 중이면 잠깐 기다렸다가 상세를 다시 읽는다. */
export async function fetchHoyolabDetailFromMapWindowWhenReady(
  pointId: number,
  waitMs = 4000,
): Promise<HoyolabDetailResponse | null> {
  let response = await fetchHoyolabDetailFromMapWindow(pointId);
  if (response || !hoyolabMapDetailPreparing()) return response;
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    response = await fetchHoyolabDetailFromMapWindow(pointId);
    if (response || !hoyolabMapDetailPreparing()) return response;
  }
  return response;
}
