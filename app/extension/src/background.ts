// Service Worker (MV3): Native Messaging(앱) ↔ content bridge(페이지) 라우팅.
// - 서비스 워커가 시작될 때 Native Host에 먼저 연결한다. 연결은 포트가 끊기면 지수 백오프로 재시도한다.
// - 앱의 bridge.ping에 pong으로 응답하고, 핑이 끊긴 포트는 스스로 버리고 재연결한다.
// - 앱 요청 ID(query_id/request_id)별로 응답을 한 번만 Native Host에 전달한다.
// - 페이지 응답은 같은 지도 탭에서 온 것만 인정한다.
import {
  V, NM_HOST, MAP_URL_PATTERN, MAP_ORIGIN, BRIDGE_PING, BRIDGE_PONG,
  HEARTBEAT_INTERVAL_MS, HEARTBEAT_TIMEOUT_MS,
  isRecord, isResponseType, validateRequest, validateResponse, validateLabelsChanged, responseTypeFor, idKeyFor,
  requestId, type HoyolabRequest, type RequestType, type ResponseType,
} from './shared';

/** 설치된 확장 버전. 앱이 번들 버전과 비교해 일치 여부를 표시하는 데 쓴다. */
const EXT_VERSION: string | null = (() => {
  try { return chrome.runtime.getManifest().version || null; } catch { return null; }
})();

const KEEPALIVE_ALARM = 'genshin-overlay-native-keepalive';
const RECONNECT_ALARM = 'genshin-overlay-native-reconnect';
const SESSION_COOKIE_URL = 'https://act.hoyolab.com/ys/app/interactive-map/';
/** 지도 창 로그인에 필요한 HoYoLAB 인증 쿠키만 전달한다(분석/광고 쿠키 제외). */
const AUTH_COOKIE_NAME = /^(ltoken|ltuid|ltmid|cookie_token|account_id|account_mid|login_ticket|stoken|stuid)(_v2)?$/i;
const AUTH_COOKIE_DOMAIN = /(^|\.)(hoyolab\.com|hoyoverse\.com|mihoyo\.com)$/i;
const AUTH_COOKIE_MAX = 64;

let nativePort: chrome.runtime.Port | null = null;
let mapTabId: number | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
let reconnectDelay = 1000;
let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
let lastNativeAt = 0;
/** 앱이 bridge.ping을 보낸 뒤에만 heartbeat를 강제한다(구버전 앱과의 호환). */
let heartbeatArmed = false;

interface Pending {
  type: RequestType;
  expected: ResponseType;
  id: string;
  tabId: number;
  timer: ReturnType<typeof setTimeout>;
}

const pending = new Map<string, Pending>();
const outbox: Array<Record<string, unknown>> = [];
const MAX_OUTBOX = 32;
const RESPONSE_TIMEOUT_MS = 25000;
const WRITE_TIMEOUT_MS = 90000;

function ensureNative(): chrome.runtime.Port | null {
  if (nativePort) return nativePort;
  try {
    const port = chrome.runtime.connectNative(NM_HOST);
    if (!port) return null;
    nativePort = port;
    startHeartbeat(port);
    port.onMessage.addListener(handleNativeMessage);
    port.onDisconnect.addListener(() => {
      if (nativePort !== port) return;
      nativePort = null;
      stopHeartbeat();
      heartbeatArmed = false;
      const message = chrome.runtime.lastError?.message ?? 'native host 연결 종료';
      console.warn('[genshin-overlay-bg]', message);
      failPending('앱과의 연결이 끊겼습니다. Genshin Overlay 앱이 실행 중인지 확인해 주세요.');
      scheduleReconnect();
    });
    reconnectDelay = 1000;
    flushOutbox();
    return port;
  } catch (error) {
    console.warn('[genshin-overlay-bg] native host 연결 실패', error);
    scheduleReconnect();
    return null;
  }
}

function scheduleReconnect(): void {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = undefined;
    void ensureNative();
  }, reconnectDelay);
  reconnectDelay = Math.min(30000, reconnectDelay * 2);
  // MV3 Service Worker는 setTimeout이 사라질 수 있다. 알람으로도 재시도한다.
  // (Chrome 120+는 30초, 그 이전 버전은 1분으로 올림 적용한다.)
  try {
    chrome.alarms.create(RECONNECT_ALARM, { delayInMinutes: 0.5 });
  } catch {
    // 알람 API가 없어도 setTimeout/keepalive 알람으로 재시도한다.
  }
}

function startHeartbeat(port: chrome.runtime.Port): void {
  stopHeartbeat();
  lastNativeAt = Date.now();
  heartbeatArmed = false;
  heartbeatTimer = setInterval(() => {
    if (nativePort !== port) {
      stopHeartbeat();
      return;
    }
    checkHeartbeat();
  }, HEARTBEAT_INTERVAL_MS);
}

function stopHeartbeat(): void {
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  heartbeatTimer = undefined;
}

/** 앱 핑이 끊긴 연결을 버리고 새 Native Host 연결을 준비한다. */
function checkHeartbeat(): void {
  const port = nativePort;
  if (!port || !heartbeatArmed) return;
  if (Date.now() - lastNativeAt <= HEARTBEAT_TIMEOUT_MS) return;
  console.warn('[genshin-overlay-bg] 앱 핑 시간 초과 — Native Host 재연결');
  resetNative(port, '앱 핑이 끊겨 Native Host를 재연결합니다.');
}

function resetNative(port: chrome.runtime.Port, reason: string): void {
  if (nativePort !== port) return;
  // onDisconnect가 다시 resetNative를 호출하지 않도록 먼저 비운다.
  nativePort = null;
  stopHeartbeat();
  heartbeatArmed = false;
  try {
    port.disconnect();
  } catch {
    // 이미 종료된 포트
  }
  failPending(reason);
  reconnectDelay = 1000;
  scheduleReconnect();
}

/** 앱 생존 확인 메시지에 즉시 응답한다. outbox에 넣지 않는다. */
function postPong(seq: unknown): void {
  const port = nativePort;
  if (!port) return;
  try {
    port.postMessage({
      v: V,
      type: BRIDGE_PONG,
      seq: typeof seq === 'number' && Number.isSafeInteger(seq) ? seq : null,
      at: Date.now(),
      ...(EXT_VERSION ? { ext_version: EXT_VERSION } : {}),
    });
  } catch {
    // onDisconnect/다음 요청 실패 경로에서 정리된다.
  }
}

function postNative(message: Record<string, unknown>): boolean {
  const port = ensureNative();
  if (!port) {
    if (outbox.length < MAX_OUTBOX) outbox.push(message);
    return false;
  }
  try {
    port.postMessage(message);
    return true;
  } catch (error) {
    console.warn('[genshin-overlay-bg] native post 실패', error);
    nativePort = null;
    stopHeartbeat();
    heartbeatArmed = false;
    if (outbox.length < MAX_OUTBOX) outbox.push(message);
    scheduleReconnect();
    return false;
  }
}

function flushOutbox(): void {
  if (!nativePort) return;
  while (outbox.length) {
    const message = outbox.shift()!;
    try {
      nativePort.postMessage(message);
    } catch {
      outbox.unshift(message);
      return;
    }
  }
}

function failPending(reason: string): void {
  for (const [key, item] of pending) {
    clearTimeout(item.timer);
    pending.delete(key);
    postNative(errorResponse(item.type, item.id, reason));
  }
}

/** 앱의 HoYoLAB 지도 창이 같은 계정으로 로그인할 수 있도록 최소 인증 쿠키만 전달한다. */
async function handleHoyolabSessionRequest(raw: Record<string, unknown>): Promise<void> {
  const queryId = typeof raw.query_id === 'string' && raw.query_id.length > 0 && raw.query_id.length <= 128 ? raw.query_id : '';
  if (!queryId) return;
  try {
    if (!chrome.cookies?.getAll) throw new Error('쿠키 권한이 없습니다. 확장을 다시 로드해 주세요.');
    const rows = await chrome.cookies.getAll({ url: SESSION_COOKIE_URL });
    const cookies = rows
      .filter((cookie) => AUTH_COOKIE_NAME.test(cookie.name) && AUTH_COOKIE_DOMAIN.test(cookie.domain))
      .slice(0, AUTH_COOKIE_MAX)
      .map((cookie) => ({
        name: cookie.name,
        value: cookie.value,
        domain: cookie.domain,
        path: cookie.path || '/',
        secure: cookie.secure === true,
        httpOnly: cookie.httpOnly === true,
        ...(typeof cookie.expirationDate === 'number' && Number.isFinite(cookie.expirationDate)
          ? { expirationDate: cookie.expirationDate }
          : {}),
        ...(cookie.sameSite ? { sameSite: cookie.sameSite } : {}),
      }));
    if (!cookies.length) {
      throw new Error('HoYoLAB 로그인 쿠키를 찾지 못했습니다. 지도 페이지에서 로그인한 뒤 다시 시도해 주세요.');
    }
    const account = cookies.find((cookie) => cookie.name === 'ltuid_v2')?.value
      ?? cookies.find((cookie) => cookie.name === 'ltuid')?.value
      ?? cookies.find((cookie) => cookie.name === 'account_id_v2')?.value
      ?? cookies.find((cookie) => cookie.name === 'account_id')?.value
      ?? null;
    postNative({ v: V, type: 'hoyolab.session_response', query_id: queryId, ok: true, cookies, account });
  } catch (error) {
    postNative({ v: V, type: 'hoyolab.session_response', query_id: queryId, ok: false, error: String(error).slice(0, 300) });
  }
}

function handleNativeMessage(raw: unknown): void {
  // 앱에서 온 모든 메시지는 생존 신호로 본다. bridge.ping이 오면 즉시 pong.
  lastNativeAt = Date.now();
  if (isRecord(raw) && raw.v === V && raw.type === BRIDGE_PING) {
    heartbeatArmed = true;
    postPong(raw.seq);
    return;
  }
  if (isRecord(raw) && raw.v === V && raw.type === 'hoyolab.session') {
    void handleHoyolabSessionRequest(raw);
    return;
  }
  const validated = validateRequest(raw);
  if (!validated.ok) {
    // 요청 형식이 깨졌더라도 ID를 알 수 있으면 앱이 기다리지 않도록 오류를 돌려준다.
    if (isRecord(raw) && (raw.type === 'hoyolab.query' || raw.type === 'hoyolab.write' || raw.type === 'hoyolab.account' || raw.type === 'hoyolab.focus' || raw.type === 'hoyolab.labels' || raw.type === 'hoyolab.labels_write' || raw.type === 'hoyolab.detail') && raw.v === V) {
      const type = raw.type as RequestType;
      const id = raw.type === 'hoyolab.write' || raw.type === 'hoyolab.focus' || raw.type === 'hoyolab.labels_write' ? raw.request_id : raw.query_id;
      if (typeof id === 'string' && id) postNative(errorResponse(type, id, validated.error));
    }
    return;
  }
  void routeToPage(validated.value);
}

async function routeToPage(msg: HoyolabRequest): Promise<void> {
  const id = requestId(msg);
  if (!id) return;
  const tabId = await findMapTab();
  if (tabId === null) {
    postNative(errorResponse(msg.type, id, 'HoYoLAB 인터랙티브 지도 탭을 찾지 못했습니다. 지도 페이지를 연 뒤 다시 시도해 주세요.'));
    return;
  }
  const key = `${msg.type}:${id}`;
  const previous = pending.get(key);
  if (previous) {
    clearTimeout(previous.timer);
    pending.delete(key);
  }
  const expected = responseTypeFor(msg.type);
  const timer = setTimeout(() => {
    pending.delete(key);
    postNative(errorResponse(msg.type, id, 'HoYoLAB 페이지 응답 시간 초과'));
  }, msg.type === 'hoyolab.write' || msg.type === 'hoyolab.labels_write' ? WRITE_TIMEOUT_MS : RESPONSE_TIMEOUT_MS);
  pending.set(key, { type: msg.type, expected, id, tabId, timer });
  try {
    await chrome.tabs.sendMessage(tabId, { _bridge: true, ...msg });
  } catch (error) {
    const item = pending.get(key);
    if (!item) return;
    clearTimeout(item.timer);
    pending.delete(key);
    const detail = String(error);
    const hint = /Receiving end does not exist|Could not establish connection/i.test(detail)
      ? 'HoYoLAB 지도 탭이 확장 브릿지에 연결되어 있지 않습니다. 지도 탭을 새로고침해 주세요.'
      : `HoYoLAB 페이지 브릿지 전달 실패: ${detail}`;
    postNative(errorResponse(msg.type, id, hint));
  }
}

function errorResponse(type: RequestType, id: string, error: string): Record<string, unknown> {
  const key = idKeyFor(type);
  const expected = responseTypeFor(type);
  const base: Record<string, unknown> = { v: V, type: expected, [key]: id, ok: false, error };
  if (type === 'hoyolab.write') base.verified = false;
  if (type === 'hoyolab.query') {
    base.markers = [];
    base.collected = [];
    base.complete = false;
    base.account = null;
  }
  if (type !== 'hoyolab.write') base.account = null;
  return base;
}

async function findMapTab(): Promise<number | null> {
  try {
    const tabs = await chrome.tabs.query({ url: MAP_URL_PATTERN });
    const usable = tabs.filter(isMapTab);
    // 사용자가 보고 있는 활성 지도 탭을 우선한다. 이전에 hello를 보낸 백그라운드 탭이
    // mapTabId로 고정되어 지도 이동이 다른 탭에서 일어나는 문제를 막는다.
    const chosen = usable.find((t) => t.active)
      ?? usable.find((t) => t.id === mapTabId)
      ?? usable[0];
    mapTabId = chosen?.id ?? null;
    return mapTabId;
  } catch {
    return null;
  }
}

function isMapTab(tab: chrome.tabs.Tab): boolean {
  if (typeof tab.id !== 'number' || tab.discarded) return false;
  return (tab.url ?? '').startsWith(MAP_ORIGIN + '/ys/app/interactive-map/');
}

chrome.runtime.onMessage.addListener((raw: unknown, sender, sendResponse) => {
  if (!isRecord(raw) || raw._bridge !== true || raw.v !== V) return false;

  const tabUrl = sender.tab?.url ?? '';
  if (!tabUrl.startsWith(MAP_ORIGIN + '/')) return false;

  if (raw.type === 'genshinoverlay.hello') {
    const id = sender.tab?.id;
    if (typeof id === 'number') {
      mapTabId = id;
      checkHeartbeat();
      const native = Boolean(ensureNative());
      if (native) postNative({ v: 1, type: 'hoyolab.tab_ready', at: Date.now() });
      sendResponse({ ok: true, native });
    } else {
      sendResponse({ ok: false });
    }
    return false;
  }

  if (raw.type === 'hoyolab.labels_changed') {
    // 페이지 훅의 비요청 이벤트: 상관 pending 없이 검증 후 앱에 그대로 전달한다.
    const validated = validateLabelsChanged(raw);
    if (!validated) {
      sendResponse({ ok: false, error: '표시 선택 변경 이벤트 형식 오류' });
      return false;
    }
    postNative({ v: V, type: 'hoyolab.labels_changed', ...validated });
    sendResponse({ ok: true });
    return false;
  }

  if (!isResponseType(raw.type)) return false;
  const response = raw as unknown as Record<string, unknown>;
  const id = raw.type === 'hoyolab.write_response' || raw.type === 'hoyolab.focus_response' || raw.type === 'hoyolab.labels_write_response' ? response.request_id : response.query_id;
  if (typeof id !== 'string' || !id) return false;
  const type: RequestType = raw.type === 'hoyolab.query_response'
    ? 'hoyolab.query'
    : raw.type === 'hoyolab.write_response'
      ? 'hoyolab.write'
      : raw.type === 'hoyolab.focus_response'
        ? 'hoyolab.focus'
        : raw.type === 'hoyolab.labels_response'
          ? 'hoyolab.labels'
          : raw.type === 'hoyolab.labels_write_response'
            ? 'hoyolab.labels_write'
            : raw.type === 'hoyolab.detail_response'
              ? 'hoyolab.detail'
              : 'hoyolab.account';
  const key = `${type}:${id}`;
  const item = pending.get(key);
  if (!item) {
    sendResponse({ ok: false, error: '알 수 없는 요청 응답' });
    return false;
  }
  if (sender.tab?.id !== item.tabId) {
    sendResponse({ ok: false, error: '다른 탭의 응답' });
    return false;
  }
  clearTimeout(item.timer);
  pending.delete(key);
  if (!validateResponse(response, item.expected, id)) {
    postNative(errorResponse(type, id, 'HoYoLAB 페이지 응답 형식 오류'));
  } else {
    postNative(response);
  }
  sendResponse({ ok: true });
  return false;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  if (tabId === mapTabId) mapTabId = null;
  for (const [key, item] of pending) {
    if (item.tabId !== tabId) continue;
    clearTimeout(item.timer);
    pending.delete(key);
    postNative(errorResponse(item.type, item.id, 'HoYoLAB 지도 탭이 닫혔습니다.'));
  }
});

chrome.runtime.onInstalled.addListener(() => {
  installKeepalive();
  void ensureNative();
});
chrome.runtime.onStartup.addListener(() => {
  installKeepalive();
  void ensureNative();
});
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== KEEPALIVE_ALARM && alarm.name !== RECONNECT_ALARM) return;
  // Service Worker가 잠들었다 깨어난 경우에도 끊긴 연결을 먼저 정리한다.
  if (!nativePort) void ensureNative();
  else checkHeartbeat();
});

function installKeepalive(): void {
  chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 1 });
}

// MV3 service worker가 다시 깨어날 때마다 먼저 연결한다. (최초 설치 직후 포함)
installKeepalive();
void ensureNative();
