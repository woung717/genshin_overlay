// 페이지 어댑터 공용 상수, 요청 헬퍼, 런타임 공유 상태.

export const HOYOLAB_ORIGIN = 'https://act.hoyolab.com';
export const APP_SN = 'ys_obc';
export const LANG = 'ko-kr';
export const BASE = 'https://sg-public-api-static.hoyolab.com/common/map_user/ys_obc';
export const USER_BASE = 'https://sg-public-api.hoyolab.com/common/map_user/ys_obc';
export const CACHE_TTL_MS = 15 * 60_000;
export const MARKED_TTL_MS = 15_000;
export const ACCOUNT_TTL_MS = 60_000;
export const DETAIL_TTL_MS = 5 * 60_000;
export const DETAIL_CACHE_MAX = 300;
export const MAX_MARKERS = 8000;
// 사이트가 쓰기 직후 서버 목록을 다시 읽어 로컬 변경을 덮어쓰는 경우가 있다.
// 쓰기가 잠잠해진 뒤 한 번 더 서버 목록으로 아이콘을 맞춘다.
export const PAGE_RESYNC_MS = 900;

export const RECENT_INPUT_WINDOW_MS = 15_000;
export const FILTER_ENSURE_THROTTLE_MS = 300;

/** 같은 창에 지도 브리지(__genshinOverlayHoyolab)가 먼저 설치되어 있는지 여부. */
let mapBridgePresent = false;
let lastUserInputAt = 0;

export function configureRuntime(options: { mapBridgePresent: boolean }): void {
  mapBridgePresent = options.mapBridgePresent;
}

export function isMapBridgePresent(): boolean {
  return mapBridgePresent;
}

export function markUserInput(): void {
  lastUserInputAt = Date.now();
}

export function hasRecentUserInput(): boolean {
  return lastUserInputAt > 0 && Date.now() - lastUserInputAt < RECENT_INPUT_WINDOW_MS;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function summarizePayload(payload: unknown): string {
  if (!isRecord(payload)) return typeof payload;
  const code = payload.retcode ?? payload.code ?? payload.message;
  const keys = Object.keys(payload).slice(0, 8).join(',');
  return `keys=${keys};retcode=${String(code ?? '').slice(0, 40)}`;
}

export async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(url, { credentials: 'include', signal: controller.signal, ...(init ?? {}) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return (await response.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

export function post(payload: Record<string, unknown>): void {
  try { window.postMessage({ __genshinOverlayHoyolab: true, ...payload }, location.origin); } catch { /* ignore */ }
}

/** 표면(0)은 층 없음으로 정규화한다. 앱 응답 스키마가 0을 거부하기 때문이다. */
export function normalizeFloorId(value: unknown): number | null {
  return Number.isSafeInteger(value) && Number(value) > 0 ? Number(value) : null;
}
