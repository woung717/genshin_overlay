// 마커 말풍선 상세(인터랙티브 지도 팝업) 정규화.
// - 내용은 페이지가 준 텍스트를 그대로 쓰되 제어문자를 지우고 길이를 제한한다.
// - 이미지는 HoYoLAB/HoYoverse 공개 CDN의 HTTPS URL만 허용한다.
// - 순수 함수만 두어 tests/marker-detail.test.ts에서 검증한다.

export const DETAIL_CONTENT_MAX = 8000;
export const DETAIL_IMAGE_URL_MAX = 2048;
export const DETAIL_CACHE_TTL_MS = 10 * 60_000;
export const DETAIL_CACHE_MAX = 200;

const IMAGE_HOSTS = ['hoyoverse.com', 'hoyolab.com', 'mihoyo.com'];

export interface MarkerDetail {
  point_id: number;
  label_id: number | null;
  label_name: string | null;
  /** 팝업의 설명 텍스트(비어 있을 수 있음). */
  content: string;
  /** 팝업 상단 이미지 URL(없으면 null). */
  image_url: string | null;
  fetched_at: number;
}

export type MarkerDetailResult = ({ ok: true } & MarkerDetail) | { ok: false; error: string };

/** 팝업 설명(<pre> 텍스트)을 안전한 단일 문자열로 정규화한다. */
export function normalizeDetailContent(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) return '';
  const cleaned = value
    .replace(/\r\n?/g, '\n')
    // NUL과 C0 제어문자(탭/개행 제외)를 제거한다.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim();
  return cleaned.length > DETAIL_CONTENT_MAX ? cleaned.slice(0, DETAIL_CONTENT_MAX) : cleaned;
}

function imageHostAllowed(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return IMAGE_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

/** 공개 이미지 CDN의 HTTPS URL만 통과시킨다. 자격증명이 붙은 URL은 거부한다. */
export function normalizeDetailImageUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw || raw.length > DETAIL_IMAGE_URL_MAX) return null;
  let url: URL;
  try { url = new URL(raw); } catch { return null; }
  if (url.protocol !== 'https:' || !imageHostAllowed(url.hostname)) return null;
  if (url.username || url.password) return null;
  return url.toString();
}
