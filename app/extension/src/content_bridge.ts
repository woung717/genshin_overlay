// Content bridge (ISOLATED world): MAIN world 어댑터와 Service Worker 사이의 중개.
// - origin/발신 window 검증.
// - 페이지에 주입한 어댑터만 알 수 있는 bridge token으로 요청·응답을 결속한다.
// - 어댑터 준비 전 요청은 잠시 보관했다가 준비되면 전달한다.
(() => {
  const ALLOWED_ORIGIN = 'https://act.hoyolab.com';
  const V = 1;
  const BRIDGE_TOKEN = Math.random().toString(36).slice(2) + Date.now().toString(36);

  if (window.top !== window) return;
  if (location.origin !== ALLOWED_ORIGIN) return;

  type Request = { _bridge: true; v: number; type: string; query_id?: string; request_id?: string; nonce?: string };
  const queue: Request[] = [];
  let adapterReady = false;

  chrome.runtime.onMessage.addListener((msg: unknown, _sender, sendResponse) => {
    const request = msg as Request;
    if (typeof msg !== 'object' || msg === null || request._bridge !== true || request.v !== V) return false;
    if (request.type !== 'hoyolab.query' && request.type !== 'hoyolab.write' && request.type !== 'hoyolab.account' && request.type !== 'hoyolab.focus' && request.type !== 'hoyolab.labels' && request.type !== 'hoyolab.labels_write' && request.type !== 'hoyolab.detail') return false;
    if (typeof request.nonce !== 'string' || request.nonce.length < 8) return false;
    const id = request.type === 'hoyolab.write' || request.type === 'hoyolab.focus' || request.type === 'hoyolab.labels_write' ? request.request_id : request.query_id;
    if (typeof id !== 'string' || !id) return false;

    if (adapterReady) {
      forward(request);
    } else {
      queue.push(request);
      if (queue.length > 32) queue.shift();
      setTimeout(flush, 3000);
    }
    sendResponse({ ok: true, queued: !adapterReady });
    return false;
  });

  window.addEventListener('message', (ev: MessageEvent) => {
    if (ev.origin !== ALLOWED_ORIGIN || ev.source !== window) return;
    const msg = ev.data as Record<string, unknown>;
    if (typeof msg !== 'object' || msg === null) return;
    if (msg.genshin_overlay_bridge_token !== BRIDGE_TOKEN) return;

    if (msg.type === 'genshinoverlay.adapter_ready') {
      adapterReady = true;
      flush();
      return;
    }
    if (msg.type === 'hoyolab.labels_changed') {
      // 비요청 이벤트: 요청 ID가 없다. 상세 검증은 Service Worker가 한다.
      if (msg.v !== V || !Array.isArray(msg.labels)) return;
      void chrome.runtime.sendMessage({ _bridge: true, v: V, ...strip(msg, ['genshin_overlay_bridge_token']) })
        .catch((error: unknown) => console.warn('[genshin-overlay-bridge] Service Worker 전송 실패', error));
      return;
    }
    if (msg.type !== 'hoyolab.query_response' && msg.type !== 'hoyolab.write_response' && msg.type !== 'hoyolab.account_response' && msg.type !== 'hoyolab.focus_response' && msg.type !== 'hoyolab.labels_response' && msg.type !== 'hoyolab.labels_write_response' && msg.type !== 'hoyolab.detail_response') return;
    if (msg.v !== V) return;
    const id = msg.type === 'hoyolab.write_response' || msg.type === 'hoyolab.focus_response' || msg.type === 'hoyolab.labels_write_response' ? msg.request_id : msg.query_id;
    if (typeof id !== 'string' || !id) return;
    void chrome.runtime.sendMessage({ _bridge: true, v: V, ...strip(msg, ['genshin_overlay_bridge_token']) })
      .catch((error: unknown) => console.warn('[genshin-overlay-bridge] Service Worker 전송 실패', error));
  });

  injectAdapter();
  sendHello();

  function forward(request: Request): void {
    const payload = { ...request, genshin_overlay_bridge_token: BRIDGE_TOKEN };
    delete (payload as { _bridge?: boolean })._bridge;
    window.postMessage(payload, ALLOWED_ORIGIN);
  }

  function flush(): void {
    if (!adapterReady) return;
    while (queue.length) forward(queue.shift()!);
  }

  function injectAdapter(): void {
    try {
      const base = chrome.runtime.getURL('page_adapter.js');
      const url = new URL(base);
      url.searchParams.set('bridge', BRIDGE_TOKEN);
      const script = document.createElement('script');
      script.src = url.toString();
      script.async = false;
      (document.head ?? document.documentElement).appendChild(script);
    } catch (error) {
      console.warn('[genshin-overlay-bridge] MAIN world 어댑터 주입 실패', error);
    }
  }

  function sendHello(): void {
    void chrome.runtime.sendMessage({ _bridge: true, v: V, type: 'genshinoverlay.hello', bridge: true })
      .catch(() => undefined);
  }

  function strip(src: Record<string, unknown>, keys: string[]): Record<string, unknown> {
    const out = { ...src };
    for (const key of keys) delete out[key];
    return out;
  }
})();
