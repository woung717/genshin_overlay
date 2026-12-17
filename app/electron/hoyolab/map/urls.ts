// HoYoLAB 지도/로그인 창에서 허용할 URL 도메인 검증.

const MAX_HOYOLAB_URL_LENGTH = 4096;
const HOYOLAB_HOST_PATTERN = /(^|\.)(hoyolab\.com|hoyoverse\.com|mihoyo\.com)$/i;
const HOYOLAB_AUTH_HOST_PATTERN = /(^|\.)(google\.com|googleusercontent\.com|apple\.com|facebook\.com|twitter\.com|x\.com)$/i;

function isAllowedHttpsHost(value: unknown, hostPattern: RegExp): boolean {
  if (typeof value !== 'string' || value.length > MAX_HOYOLAB_URL_LENGTH) return false;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:') return false;
    return hostPattern.test(url.hostname);
  } catch {
    return false;
  }
}

/** HoYoLAB 로그인/지도 페이지에서 허용할 HTTPS 도메인. */
export function isAllowedHoyolabUrl(value: unknown): boolean {
  return isAllowedHttpsHost(value, HOYOLAB_HOST_PATTERN);
}

/** HoYoLAB 로그인 페이지가 여는 외부 OAuth 제공자. 지도/관리 창의 로그인 팝업에만 쓴다. */
export function isAllowedHoyolabAuthUrl(value: unknown): boolean {
  return isAllowedHttpsHost(value, HOYOLAB_AUTH_HOST_PATTERN);
}
