// Chrome MV3 확장의 실제 번들을 가짜 chrome/window API에서 실행한다.
// - Service Worker 시작 시 connectNative가 호출되는지
// - Native 명령 → 지도 탭 → 페이지 응답 → Native 응답 correlation
// - 잘못된 탭/형식 응답 차단
// - MAIN world 어댑터의 계정 확인·읽기·쓰기 차단
// - Content bridge의 어댑터 준비 handshake와 token 결속
import { describe, expect, it, vi } from 'vitest';
import { buildSync } from 'esbuild';
import vm from 'node:vm';
import path from 'node:path';
import { readFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import { DEFAULT_EXTENSION_ID, EXTENSION_PUBLIC_KEY, extensionIdFromPublicKey } from '../electron/extension-id';

const ROOT = path.resolve(__dirname, '..');
const ENTRY = (name: string): string => path.join(ROOT, 'extension', 'src', `${name}.ts`);

function bundle(name: string): string {
  const result = buildSync({
    entryPoints: [ENTRY(name)],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: ['chrome116'],
    logLevel: 'silent',
  });
  return result.outputFiles[0].text;
}

function run(code: string, context: Record<string, unknown>): void {
  vm.runInNewContext(code, context, { filename: 'extension-test.js' });
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 15));

class Hook<T> {
  readonly listeners: Array<(value: T) => void> = [];
  addListener(listener: (value: T) => void): void { this.listeners.push(listener); }
  emit(value: T): void { for (const listener of [...this.listeners]) listener(value); }
}

class FakePort {
  readonly onMessage = new Hook<unknown>();
  readonly onDisconnect = new Hook<void>();
  readonly posted: unknown[] = [];
  disconnected = false;
  postMessage(message: unknown): void { this.posted.push(message); }
  disconnect(): void {
    this.disconnected = true;
    this.onDisconnect.emit();
  }
}

function fakeChrome(tabs: Array<Record<string, unknown>> = []) {
  const ports: FakePort[] = [];
  const onMessage = new Hook<{ message: unknown; sender: Record<string, unknown>; response: (v: unknown) => void }>();
  const onStartup = new Hook<void>();
  const onInstalled = new Hook<unknown>();
  const onAlarm = new Hook<{ name: string }>();
  const onRemoved = new Hook<number>();
  const sendMessage = vi.fn(async (_tabId: number, _message: unknown) => ({ ok: true }));
  const connectNative = vi.fn(() => {
    const port = new FakePort();
    ports.push(port);
    return port;
  });
  const tabsApi = {
    query: vi.fn(async () => tabs),
    get: vi.fn(async (id: number) => tabs.find((tab) => tab.id === id) ?? null),
    sendMessage,
    onRemoved,
  };
  const runtime = {
    connectNative,
    onMessage: {
      addListener: (listener: (message: unknown, sender: Record<string, unknown>, sendResponse: (v: unknown) => void) => void) =>
        onMessage.addListener((v) => listener(v.message, v.sender, v.response)),
    },
    onStartup,
    onInstalled,
    get lastError() { return undefined; },
  };
  const chrome = {
    runtime,
    tabs: tabsApi,
    alarms: { create: vi.fn(), onAlarm },
    cookies: {
      getAll: vi.fn(async () => [] as Array<Record<string, unknown>>),
    },
  };
  return { chrome, tabs, ports, onMessage, onStartup, onInstalled, onAlarm, onRemoved, sendMessage, connectNative };
}

describe('extension identity', () => {
  it('manifest key에서 고정 Chrome extension ID를 계산한다', () => {
    const manifest = JSON.parse(readFileSync(path.join(ROOT, 'extension', 'manifest.json'), 'utf8')) as { key: string };
    expect(manifest.key).toBe(EXTENSION_PUBLIC_KEY);
    expect(extensionIdFromPublicKey(manifest.key)).toBe('fdgcidppnbibgobbkichjfhljilnpkpa');
    expect(DEFAULT_EXTENSION_ID).toBe('fdgcidppnbibgobbkichjfhljilnpkpa');
  });

  it('fresh npm ci가 ext:typecheck용 Chrome 타입을 설치한다', () => {
    // @types/chrome은 extension/node_modules에만 두면 CI의 루트 npm ci에서 빠진다.
    const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
      devDependencies?: Record<string, string>;
    };
    expect(pkg.devDependencies?.['@types/chrome']).toBeTruthy();
    const lock = JSON.parse(readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8')) as {
      packages?: Record<string, unknown>;
    };
    expect(lock.packages?.['node_modules/@types/chrome']).toBeTruthy();
  });
});

describe('native host installer', () => {
  it.skipIf(process.platform === 'win32')('고정 ID를 allowlist로 사용해 브라우저별 manifest를 등록한다', () => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'genshin-overlay-ext-install-'));
    try {
      execFileSync(process.execPath, [path.join(ROOT, 'electron/native-host/install.mjs')], {
        env: { ...process.env, HOME: home, GENSHIN_OVERLAY_USER_DATA: path.join(home, 'user'), GENSHIN_OVERLAY_EXT_IDS: '' },
        stdio: 'pipe',
      });
      const local = JSON.parse(readFileSync(path.join(home, 'user/nmh/app.genshinoverlay.overlay.json'), 'utf8')) as {
        path: string; allowed_origins: string[];
      };
      expect(local.allowed_origins).toEqual(['chrome-extension://fdgcidppnbibgobbkichjfhljilnpkpa/']);
      expect(existsSync(local.path)).toBe(true);
      const chromeManifest = path.join(home, 'Library/Application Support/Google/Chrome/NativeMessagingHosts/app.genshinoverlay.overlay.json');
      expect(JSON.parse(readFileSync(chromeManifest, 'utf8')).allowed_origins).toEqual(local.allowed_origins);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('MV3 service worker', () => {
  it('시작 시 Native Host에 연결하고, 응답을 요청 ID별로 한 번만 전달한다', async () => {
    const tab = { id: 7, active: true, discarded: false, url: 'https://act.hoyolab.com/ys/app/interactive-map/index.html' };
    const h = fakeChrome([tab]);
    run(bundle('background'), { chrome: h.chrome, setTimeout, clearTimeout, setInterval, clearInterval, console, URL });

    expect(h.connectNative).toHaveBeenCalledTimes(1);
    expect(h.chrome.alarms.create).toHaveBeenCalledWith('genshin-overlay-native-keepalive', { periodInMinutes: 1 });
    const port = h.ports[0];

    port.onMessage.emit({
      v: 1, type: 'hoyolab.query', query_id: 'q1', map_id: 2,
      bbox: { x0: 0, y0: 0, x1: 10, y1: 10 }, nonce: 'abcdefgh',
    });
    await tick();
    expect(h.sendMessage).toHaveBeenCalledWith(7, expect.objectContaining({
      _bridge: true, type: 'hoyolab.query', query_id: 'q1', nonce: 'abcdefgh',
    }));

    const response = {
      _bridge: true, v: 1, type: 'hoyolab.query_response', query_id: 'q1',
      ok: true,
      markers: [{ point_id: 107135, label_id: 46, x: 100, y: 100, floor_id: 0, area_id: 16 }],
      collected: [107135], complete: true, account: '123', account_name: '여행자', page_map_id: 2,
    };
    h.onMessage.emit({
      message: response,
      sender: { tab: { id: 7, url: tab.url } },
      response: vi.fn(),
    });
    await tick();
    expect(port.posted.filter((m) => (m as { type?: string }).type === 'hoyolab.query_response')).toHaveLength(1);
    expect(port.posted.at(-1)).toMatchObject({ query_id: 'q1', collected: [107135], account: '123', page_map_id: 2 });

    // 같은 응답이 다시 와도 중복 전달하지 않는다.
    h.onMessage.emit({ message: response, sender: { tab: { id: 7, url: tab.url } }, response: vi.fn() });
    await tick();
    expect(port.posted.filter((m) => (m as { type?: string }).type === 'hoyolab.query_response')).toHaveLength(1);
  });

  it('여러 HoYoLAB 지도 탭이 있으면 활성 탭으로 요청을 보낸다', async () => {
    const inactive = { id: 11, active: false, discarded: false, url: 'https://act.hoyolab.com/ys/app/interactive-map/index.html#/map/2' };
    const active = { id: 12, active: true, discarded: false, url: 'https://act.hoyolab.com/ys/app/interactive-map/index.html#/map/7' };
    const h = fakeChrome([inactive, active]);
    run(bundle('background'), { chrome: h.chrome, setTimeout, clearTimeout, setInterval, clearInterval, console, URL });
    const port = h.ports[0];
    port.onMessage.emit({ v: 1, type: 'hoyolab.account', query_id: 'a-active', nonce: 'abcdefgh' });
    await tick();
    expect(h.sendMessage).toHaveBeenCalledWith(12, expect.objectContaining({ type: 'hoyolab.account' }));
    expect(h.sendMessage).not.toHaveBeenCalledWith(11, expect.anything());
  });

  it('다른 탭의 응답은 거부하고 지도 탭이 없으면 오류 응답을 보낸다', async () => {
    const tab = { id: 7, active: true, discarded: false, url: 'https://act.hoyolab.com/ys/app/interactive-map/index.html' };
    const h = fakeChrome([]);
    run(bundle('background'), { chrome: h.chrome, setTimeout, clearTimeout, setInterval, clearInterval, console, URL });
    const port = h.ports[0];
    port.onMessage.emit({ v: 1, type: 'hoyolab.query', query_id: 'q-missing', map_id: 2, bbox: null, nonce: 'abcdefgh' });
    await tick();
    expect(port.posted.at(-1)).toMatchObject({ type: 'hoyolab.query_response', query_id: 'q-missing', ok: false });
    expect(h.sendMessage).not.toHaveBeenCalled();

    // 지도 탭을 알려주고 정상 요청을 보낸 뒤, 다른 탭의 응답은 correlation을 소비하지 않는다.
    h.tabs.push(tab);
    h.onMessage.emit({
      message: { _bridge: true, v: 1, type: 'genshinoverlay.hello' },
      sender: { tab: { id: 7, url: tab.url } },
      response: vi.fn(),
    });
    port.onMessage.emit({ v: 1, type: 'hoyolab.account', query_id: 'a1', nonce: 'abcdefgh' });
    await tick();
    expect(h.sendMessage).toHaveBeenCalledWith(7, expect.objectContaining({ type: 'hoyolab.account' }));
    h.onMessage.emit({
      message: { _bridge: true, v: 1, type: 'hoyolab.account_response', query_id: 'a1', ok: true, account: '1' },
      sender: { tab: { id: 99, url: tab.url } },
      response: vi.fn(),
    });
    await tick();
    expect(port.posted.filter((m) => (m as { type?: string }).type === 'hoyolab.account_response')).toHaveLength(0);
    h.onMessage.emit({
      message: { _bridge: true, v: 1, type: 'hoyolab.account_response', query_id: 'a1', ok: true, account: '1' },
      sender: { tab: { id: 7, url: tab.url } },
      response: vi.fn(),
    });
    await tick();
    expect(port.posted.at(-1)).toMatchObject({ type: 'hoyolab.account_response', query_id: 'a1', account: '1' });
  });

  it('확장 세션 요청은 HoYoLAB 인증 쿠키만 골라 앱에 전달한다', async () => {
    const h = fakeChrome([]);
    (h.chrome.cookies.getAll as unknown as { mockResolvedValue: (v: unknown) => void }).mockResolvedValue([
      { name: 'ltoken_v2', value: 'token-value', domain: '.hoyolab.com', path: '/', secure: true, httpOnly: true, sameSite: 'no_restriction', expirationDate: 1893456000 },
      { name: 'ltuid_v2', value: '12345', domain: '.hoyolab.com', path: '/', secure: true, httpOnly: true },
      { name: '_ga', value: 'analytics', domain: '.hoyolab.com', path: '/', secure: false, httpOnly: false },
      { name: 'ltoken', value: 'wrong-domain', domain: '.example.com', path: '/', secure: true, httpOnly: true },
    ]);
    run(bundle('background'), { chrome: h.chrome, setTimeout, clearTimeout, setInterval, clearInterval, console, URL });
    const port = h.ports[0];
    port.onMessage.emit({ v: 1, type: 'hoyolab.session', query_id: 's1', nonce: 'abcdefgh' });
    await tick();
    const response = port.posted.find((m) => (m as { type?: string }).type === 'hoyolab.session_response') as {
      ok?: boolean;
      account?: string;
      cookies?: Array<{ name: string; value: string; domain: string }>;
      error?: string;
    } | undefined;
    expect(response?.ok).toBe(true);
    expect(response?.account).toBe('12345');
    expect(response?.cookies?.map((c) => c.name)).toEqual(['ltoken_v2', 'ltuid_v2']);
    expect(JSON.stringify(response)).not.toContain('analytics');
    expect(h.sendMessage).not.toHaveBeenCalled();
  });

  it('focus 요청과 응답을 같은 지도 탭에 상관시킨다', async () => {
    const tab = { id: 7, active: true, discarded: false, url: 'https://act.hoyolab.com/ys/app/interactive-map/index.html' };
    const h = fakeChrome([tab]);
    run(bundle('background'), { chrome: h.chrome, setTimeout, clearTimeout, setInterval, clearInterval, console, URL });
    const port = h.ports[0];
    port.onMessage.emit({ v: 1, type: 'hoyolab.focus', request_id: 'f1', map_id: 2, x: 10, y: 20, nonce: 'abcdefgh' });
    await tick();
    expect(h.sendMessage).toHaveBeenCalledWith(7, expect.objectContaining({ type: 'hoyolab.focus', request_id: 'f1' }));
    h.onMessage.emit({
      message: { _bridge: true, v: 1, type: 'hoyolab.focus_response', request_id: 'f1', ok: true, via: 'map' },
      sender: { tab: { id: 7, url: tab.url } },
      response: vi.fn(),
    });
    await tick();
    expect(port.posted.at(-1)).toMatchObject({ type: 'hoyolab.focus_response', request_id: 'f1', ok: true });
  });

  it('지도 표시 항목(labels) 요청도 지도 탭으로 상관시키고, 깨진 filters는 오류로 즉시 끝낸다', async () => {
    const tab = { id: 7, active: true, discarded: false, url: 'https://act.hoyolab.com/ys/app/interactive-map/index.html' };
    const h = fakeChrome([tab]);
    run(bundle('background'), { chrome: h.chrome, setTimeout, clearTimeout, setInterval, clearInterval, console, URL });
    const port = h.ports[0];

    port.onMessage.emit({ v: 1, type: 'hoyolab.labels', query_id: 'l1', nonce: 'abcdefgh' });
    await tick();
    expect(h.sendMessage).toHaveBeenCalledWith(7, expect.objectContaining({ _bridge: true, type: 'hoyolab.labels', query_id: 'l1' }));
    h.onMessage.emit({
      message: { _bridge: true, v: 1, type: 'hoyolab.labels_response', query_id: 'l1', ok: true, labels: [{ label_id: 46, visible: true }], groups: [{ label_id: 4, visible: false }] },
      sender: { tab: { id: 7, url: tab.url } },
      response: vi.fn(),
    });
    await tick();
    expect(port.posted.at(-1)).toMatchObject({ type: 'hoyolab.labels_response', query_id: 'l1', ok: true });

    // 형식이 깨진 labels_write는 오류 응답으로 즉시 끝낸다(앱이 무한 대기하지 않게).
    port.onMessage.emit({ v: 1, type: 'hoyolab.labels_write', request_id: 'lw1', filters: [{ label_id: -1, visible: true }], nonce: 'abcdefgh' });
    await tick();
    expect(port.posted.at(-1)).toMatchObject({ type: 'hoyolab.labels_write_response', request_id: 'lw1', ok: false });
    expect(String((port.posted.at(-1) as { error?: string }).error)).toContain('표시 항목');
  });

  it('표시 선택 변경 이벤트(labels_changed)는 상관 없이 앱에 전달하고 깨진 형식은 버린다', async () => {
    const tab = { id: 7, active: true, discarded: false, url: 'https://act.hoyolab.com/ys/app/interactive-map/index.html' };
    const h = fakeChrome([tab]);
    run(bundle('background'), { chrome: h.chrome, setTimeout, clearTimeout, setInterval, clearInterval, console, URL });
    const port = h.ports[0];

    const okResponse = vi.fn();
    h.onMessage.emit({
      message: {
        _bridge: true, v: 1, type: 'hoyolab.labels_changed', baseline: true,
        labels: [{ label_id: 46, visible: false, name: '상자' }],
        groups: [{ label_id: 4, visible: false }],
        page_map_id: 2,
        extra_secret: 'drop-me',
      },
      sender: { tab: { id: 7, url: tab.url } },
      response: okResponse,
    });
    await tick();
    const forwarded = port.posted.find((m) => (m as { type?: string }).type === 'hoyolab.labels_changed') as Record<string, unknown>;
    expect(forwarded).toMatchObject({
      v: 1, type: 'hoyolab.labels_changed', baseline: true,
      labels: [{ label_id: 46, visible: false, name: '상자' }], page_map_id: 2,
    });
    expect(forwarded.extra_secret).toBeUndefined();
    expect(okResponse).toHaveBeenCalledWith({ ok: true });

    // 깨진 행이 섞인 이벤트는 전달하지 않는다.
    h.onMessage.emit({
      message: { _bridge: true, v: 1, type: 'hoyolab.labels_changed', labels: [{ label_id: -1, visible: true }], page_map_id: 2 },
      sender: { tab: { id: 7, url: tab.url } },
      response: vi.fn(),
    });
    await tick();
    expect(port.posted.filter((m) => (m as { type?: string }).type === 'hoyolab.labels_changed')).toHaveLength(1);
  });

  it('마커 상세(detail) 요청을 지도 탭으로 상관시키고 이미지·설명 응답을 돌려준다', async () => {
    const tab = { id: 7, active: true, discarded: false, url: 'https://act.hoyolab.com/ys/app/interactive-map/index.html' };
    const h = fakeChrome([tab]);
    run(bundle('background'), { chrome: h.chrome, setTimeout, clearTimeout, setInterval, clearInterval, console, URL });
    const port = h.ports[0];
    port.onMessage.emit({ v: 1, type: 'hoyolab.detail', query_id: 'd1', point_id: 4482, nonce: 'abcdefgh' });
    await tick();
    expect(h.sendMessage).toHaveBeenCalledWith(7, expect.objectContaining({
      _bridge: true, type: 'hoyolab.detail', query_id: 'd1', point_id: 4482,
    }));
    h.onMessage.emit({
      message: {
        _bridge: true, v: 1, type: 'hoyolab.detail_response', query_id: 'd1', ok: true,
        point_id: 4482, label_id: 79, content: '바위 슬라임 처치시 평범한 보물상자 획득',
        img: 'https://upload-static.hoyoverse.com/wiki-ys-map/example.png',
      },
      sender: { tab: { id: 7, url: tab.url } },
      response: vi.fn(),
    });
    await tick();
    expect(port.posted.at(-1)).toMatchObject({
      type: 'hoyolab.detail_response', query_id: 'd1', ok: true, point_id: 4482, label_id: 79,
    });

    // 포인트 ID가 없으면 페이지로 보내지 않고 즉시 오류로 끝낸다.
    port.onMessage.emit({ v: 1, type: 'hoyolab.detail', query_id: 'd-bad', nonce: 'abcdefgh' });
    await tick();
    expect(port.posted.at(-1)).toMatchObject({ type: 'hoyolab.detail_response', query_id: 'd-bad', ok: false });
    expect(h.sendMessage).not.toHaveBeenCalledWith(7, expect.objectContaining({ query_id: 'd-bad' }));
  });

  it('포트가 끊기면 onStartup에서 다시 연결한다', async () => {
    const h = fakeChrome([]);
    run(bundle('background'), { chrome: h.chrome, setTimeout, clearTimeout, setInterval, clearInterval, console, URL });
    expect(h.connectNative).toHaveBeenCalledTimes(1);
    h.ports[0].onDisconnect.emit();
    h.onStartup.emit();
    expect(h.connectNative).toHaveBeenCalledTimes(2);
  });

  it('앱 핑에 pong으로 응답하고, 핑이 끊기면 Native Host를 스스로 재연결한다', async () => {
    vi.useFakeTimers();
    try {
      const h = fakeChrome([]);
      run(bundle('background'), {
        chrome: h.chrome, setTimeout, clearTimeout, setInterval, clearInterval, Date, console, URL,
      });
      expect(h.connectNative).toHaveBeenCalledTimes(1);
      const port = h.ports[0];

      // 앱 ping → outbox를 거치지 않고 즉시 pong.
      port.onMessage.emit({ v: 1, type: 'bridge.ping', seq: 9, at: Date.now() });
      expect(port.posted.at(-1)).toMatchObject({ v: 1, type: 'bridge.pong', seq: 9 });

      // 15초가 지나도록 ping이 없으면 포트를 끊고 재연결을 예약한다.
      vi.advanceTimersByTime(20000);
      expect(port.disconnected).toBe(true);
      expect(h.connectNative).toHaveBeenCalledTimes(1);
      expect(h.chrome.alarms.create).toHaveBeenCalledWith(
        'genshin-overlay-native-reconnect', { delayInMinutes: 0.5 },
      );

      vi.advanceTimersByTime(1000);
      expect(h.connectNative).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

function pageContext(options: { account?: unknown; accountSequence?: unknown[]; vueRoot?: Record<string, unknown> | null; marked?: number[] } = {}) {
  const listeners: Array<(event: Record<string, unknown>) => void> = [];
  const posted: Array<Record<string, unknown>> = [];
  const token = 'testbridge123';
  const accountQueue = [...(options.accountSequence ?? [])];
  const marked = new Set<number>(options.marked ?? [101]);
  const windowObject: Record<string, unknown> = {
    top: null,
    postMessage: vi.fn((message: Record<string, unknown>) => { posted.push(message); }),
    addEventListener: vi.fn((type: string, listener: (event: Record<string, unknown>) => void) => {
      if (type === 'message') listeners.push(listener);
    }),
    communityInit: {
      getUserInfo: vi.fn(async () => accountQueue.length
        ? accountQueue.shift()
        : (options.account ?? { user_info: { uid: 12345, nickname: '여행자' } })),
    },
  };
  windowObject.top = windowObject;
  const documentObject = {
    currentScript: { src: `chrome-extension://id/page_adapter.js?bridge=${token}` },
    querySelector: vi.fn((selector: string) => selector === '#root' ? options.vueRoot ?? null : null),
  };
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes('/v1/map/label/tree')) {
      return { ok: true, json: async () => ({ retcode: 0, data: { tree: [{ id: 1, name: '상자', children: [] }] } }) };
    }
    if (url.includes('/v3/map/point/list')) {
      return { ok: true, json: async () => ({ retcode: 0, data: { point_list: [
        { id: 101, label_id: 1, area_id: 16, x_pos: 10, y_pos: 20, point_group: { group_id: 1, floor_id: 0 } },
        { id: 102, label_id: 1, area_id: 16, x_pos: 999, y_pos: 999, point_group: null },
      ] } }) };
    }
    if (url.includes('/v1/map/point/mark_map_point_list')) {
      return {
        ok: true,
        json: async () => ({
          retcode: 0,
          data: {
            list: [...marked].map((pointId) => ({ point_id: pointId, label_id: 1, id: pointId + 1000 })),
          },
        }),
      };
    }
    if (url.includes('/v1/map/point/info')) {
      const pointId = Number(new URL(url).searchParams.get('point_id'));
      if (pointId === 404) return { ok: true, json: async () => ({ retcode: -1, data: null }) };
      return {
        ok: true,
        json: async () => ({
          retcode: 0,
          data: {
            info: {
              id: pointId,
              label_id: 79,
              content: '바위 슬라임 처치시 평범한 보물상자 획득',
              img: 'https://upload-static.hoyoverse.com/wiki-ys-map/example.png',
            },
            last_update_time: '2026-12-09 12:00:00',
          },
        }),
      };
    }
    if (url.includes('/add_mark_map_point') || url.includes('/new_del_mark_map_point')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as { point_id?: number };
      const pointId = Number(body.point_id);
      if (url.includes('/add_mark_map_point')) marked.add(pointId);
      else marked.delete(pointId);
      return { ok: true, json: async () => ({ retcode: 0, data: { id: pointId + 1000 } }) };
    }
    if (url.includes('/v1/user/info')) {
      return { ok: true, json: async () => ({ retcode: -2004, data: null }) };
    }
    return { ok: true, json: async () => ({ retcode: 0, data: {} }) };
  });
  const context = {
    window: windowObject,
    document: documentObject,
    location: { origin: 'https://act.hoyolab.com', href: 'https://act.hoyolab.com/ys/app/interactive-map/index.html' },
    fetch,
    setTimeout,
    clearTimeout,
    AbortController,
    URL,
    console,
  };
  return { context, windowObject, posted, token, fetch, listeners };
}

function dispatch(ctx: ReturnType<typeof pageContext>, data: Record<string, unknown>): void {
  for (const listener of ctx.listeners) {
    listener({ origin: 'https://act.hoyolab.com', source: ctx.windowObject, data });
  }
}

describe('MAIN world page adapter', () => {
  it('SDK 계정을 안정적인 ID로 반환하고, bbox 쿼리는 공개 목록을 공간 필터링한다', async () => {
    const ctx = pageContext({ vueRoot: { __vue__: {
      $router: { currentRoute: { params: { mapId: '2' }, query: {} }, replace: vi.fn() },
    } } });
    run(bundle('page_adapter'), ctx.context);
    dispatch(ctx, { v: 1, type: 'hoyolab.account', query_id: 'a1', genshin_overlay_bridge_token: ctx.token });
    await tick();
    expect(ctx.posted.at(-1)).toMatchObject({
      type: 'hoyolab.account_response', query_id: 'a1', ok: true, account: '12345', account_name: '여행자',
      page_map_id: 2,
    });

    dispatch(ctx, {
      v: 1, type: 'hoyolab.query', query_id: 'q1', map_id: 2, bbox: { x0: 0, y0: 0, x1: 100, y1: 100 },
      buyolji_bridge_token: ctx.token, genshin_overlay_bridge_token: ctx.token,
    });
    await tick();
    const response = ctx.posted.at(-1) as {
      type: string; markers: Array<{ point_id: number; floor_id: number | null }>; collected: number[]; complete: boolean; account: string; page_map_id: number;
    };
    expect(response).toMatchObject({ type: 'hoyolab.query_response', complete: true, account: '12345', page_map_id: 2 });
    expect(response.markers).toEqual([
      { point_id: 101, label_id: 1, x: 10, y: 20, floor_id: null, area_id: 16 },
    ]);
    expect(response.collected).toEqual([101]);
  });

  it('include_markers=false 조회는 공개 포인트 목록을 내려받지 않고 수집 목록만 돌려준다', async () => {
    const ctx = pageContext({});
    run(bundle('page_adapter'), ctx.context);
    dispatch(ctx, {
      v: 1, type: 'hoyolab.query', query_id: 'q-light', map_id: 2, include_markers: false,
      genshin_overlay_bridge_token: ctx.token,
    });
    await tick();
    const response = ctx.posted.at(-1) as {
      type: string; markers: unknown[]; markers_truncated: boolean; collected: number[]; complete: boolean; account: string;
    };
    expect(response).toMatchObject({ type: 'hoyolab.query_response', ok: true, complete: true, account: '12345' });
    expect(response.markers).toEqual([]);
    expect(response.markers_truncated).toBe(false);
    expect(response.collected).toEqual([101]);
    // 원격 상태 읽기·덮어쓰기 비교 경로는 지도 전체 포인트 목록(수천 건)을 받지 않는다.
    const urls = ctx.fetch.mock.calls.map((call) => String(call[0]));
    expect(urls.some((url) => url.includes('/v3/map/point/list'))).toBe(false);
    expect(urls.some((url) => url.includes('/v1/map/label/tree'))).toBe(false);
  });

  it('페이지 초기화 직후 계정이 비면 짧게 재시도해 로그인 계정을 찾는다', async () => {
    const ctx = pageContext({ accountSequence: [null, { user_info: { uid: 777, nickname: '재시도' } }] });
    run(bundle('page_adapter'), ctx.context);
    dispatch(ctx, { v: 1, type: 'hoyolab.account', query_id: 'a-retry', genshin_overlay_bridge_token: ctx.token });
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(ctx.posted.at(-1)).toMatchObject({
      type: 'hoyolab.account_response', query_id: 'a-retry', ok: true, account: '777', account_name: '재시도',
    });
  });

  it('게임 위치 focus 요청을 Leaflet 지도 중심 이동으로 처리한다', async () => {
    const setView = vi.fn();
    const map = { setView, getZoom: () => -2 };
    const ctx = pageContext({ vueRoot: { __vue__: { $children: [{ currentMapId: 2, map }] } } });
    run(bundle('page_adapter'), ctx.context);
    dispatch(ctx, {
      v: 1, type: 'hoyolab.focus', request_id: 'f1', map_id: 2, x: 123.5, y: -456.25,
      genshin_overlay_bridge_token: ctx.token,
    });
    await tick();
    expect(setView).toHaveBeenCalledWith([-456.25, 123.5], -2, { animate: true });
    expect(ctx.posted.at(-1)).toMatchObject({
      type: 'hoyolab.focus_response', request_id: 'f1', ok: true, via: 'map',
    });
  });

  it('지도 컴포넌트가 여러 개면 currentMapId가 일치하는 지도를 고른다', async () => {
    const outerSetView = vi.fn();
    const innerSetView = vi.fn();
    const outerMap = { setView: outerSetView, getZoom: () => -1 };
    const innerMap = { setView: innerSetView, getZoom: () => -2.5 };
    const ctx = pageContext({ vueRoot: { __vue__: {
      $router: { currentRoute: { params: { mapId: '2' }, query: {} }, replace: vi.fn() },
      $children: [
        { $options: { name: 'MhyGameGis' }, map: outerMap, $children: [{ currentMapId: 2, map: innerMap }] },
      ],
    } } });
    run(bundle('page_adapter'), ctx.context);
    dispatch(ctx, {
      v: 1, type: 'hoyolab.focus', request_id: 'f2', map_id: 2, x: 10, y: 20,
      genshin_overlay_bridge_token: ctx.token,
    });
    await tick();
    expect(innerSetView).toHaveBeenCalledWith([20, 10], -2.5, { animate: true });
    expect(outerSetView).not.toHaveBeenCalled();
    expect(ctx.posted.at(-1)).toMatchObject({ type: 'hoyolab.focus_response', request_id: 'f2', ok: true, via: 'map' });
  });

  it('쓰기 성공 후 현재 지도 탭의 마커 아이콘을 새로고침 없이 갱신한다', async () => {
    const state: { markPointList: Array<{ point_id: number; label_id?: number; id?: number }> } = {
      markPointList: [{ point_id: 101, label_id: 1, id: 1101 }],
    };
    const markerA = {
      marked: true,
      options: { opacity: 0.3, state: 'default' },
      setMarkedState: vi.fn((kind: string) => { markerA.marked = kind === 'marked'; }),
    };
    const markerB = {
      marked: false,
      options: { opacity: 1, state: 'default' },
      setMarkedState: vi.fn((kind: string) => { markerB.marked = kind === 'marked'; }),
    };
    const commit = vi.fn((type: string, payload: unknown) => {
      if (type === 'updateMarkPointList') state.markPointList = payload as typeof state.markPointList;
    });
    const component = {
      $route: { params: { mapId: '2' } },
      $store: { state, commit },
      markerList: [
        { id: 101, label_id: 1, marker: markerA },
        { id: 102, label_id: 1, marker: markerB },
      ],
      ciLayer: { throttleReset: vi.fn() },
      refreshMarkStatus: vi.fn(),
      $gemit: vi.fn(),
    };
    const ctx = pageContext({ vueRoot: { __vue__: { $children: [component] } } });
    run(bundle('page_adapter'), ctx.context);

    dispatch(ctx, {
      v: 1, type: 'hoyolab.write', request_id: 'w-mark', map_id: 2,
      ops: [{ point_id: 102, action: 'mark' }], genshin_overlay_bridge_token: ctx.token,
    });
    await tick();
    expect(state.markPointList.map((row) => row.point_id).sort()).toEqual([101, 102]);
    expect(markerB.setMarkedState).toHaveBeenCalledWith('marked', 1102);
    expect(ctx.posted.at(-1)).toMatchObject({
      type: 'hoyolab.write_response', request_id: 'w-mark', ok: true, verified: true, page_synced: true,
    });

    dispatch(ctx, {
      v: 1, type: 'hoyolab.write', request_id: 'w-unmark', map_id: 2,
      ops: [{ point_id: 101, action: 'unmark' }], genshin_overlay_bridge_token: ctx.token,
    });
    await tick();
    expect(state.markPointList.map((row) => row.point_id)).toEqual([102]);
    expect(markerA.setMarkedState).toHaveBeenCalledWith('default');
    expect(markerA.marked).toBe(false);
    expect(ctx.posted.at(-1)).toMatchObject({
      type: 'hoyolab.write_response', request_id: 'w-unmark', ok: true, verified: true, page_synced: true,
    });
  });

  it('같은 포인트의 mark/unmark가 한 요청에 있어도 마지막 의도만 서버에 보낸다', async () => {
    const state: { markPointList: Array<{ point_id: number; label_id?: number; id?: number }> } = {
      markPointList: [{ point_id: 101, label_id: 1, id: 1101 }],
    };
    const markerA = {
      marked: true,
      options: { opacity: 0.3, state: 'default' },
      setMarkedState: vi.fn((kind: string) => { markerA.marked = kind === 'marked'; }),
    };
    const markerB = {
      marked: false,
      options: { opacity: 1, state: 'default' },
      setMarkedState: vi.fn((kind: string) => { markerB.marked = kind === 'marked'; }),
    };
    const commit = vi.fn((type: string, payload: unknown) => {
      if (type === 'updateMarkPointList') state.markPointList = payload as typeof state.markPointList;
    });
    const component = {
      currentMapId: 2,
      $route: { params: { mapId: '2' } },
      $store: { state, commit },
      markerList: [
        { id: 101, label_id: 1, marker: markerA },
        { id: 102, label_id: 1, marker: markerB },
      ],
      ciLayer: { throttleReset: vi.fn() },
      refreshMarkStatus: vi.fn(),
      $gemit: vi.fn(),
    };
    const ctx = pageContext({ vueRoot: { __vue__: { $children: [component] } } });
    run(bundle('page_adapter'), ctx.context);

    dispatch(ctx, {
      v: 1, type: 'hoyolab.write', request_id: 'w-dedupe', map_id: 2,
      ops: [{ point_id: 102, action: 'mark' }, { point_id: 102, action: 'unmark' }],
      genshin_overlay_bridge_token: ctx.token,
    });
    await tick();
    const writeUrls = ctx.fetch.mock.calls.map((call) => String(call[0]));
    expect(writeUrls.filter((url) => url.includes('/add_mark_map_point'))).toHaveLength(0);
    expect(writeUrls.filter((url) => url.includes('/new_del_mark_map_point'))).toHaveLength(1);
    expect(markerB.setMarkedState).not.toHaveBeenCalled();
    expect(ctx.posted.at(-1)).toMatchObject({
      type: 'hoyolab.write_response', request_id: 'w-dedupe', ok: true, verified: true, page_synced: true,
      results: [{ point_id: 102, action: 'unmark', ok: true }],
    });
  });

  it('활성 지도 컴포넌트를 골라 아이콘을 갱신하고, 페이지 동기화 실패 이유를 응답에 남긴다', async () => {
    const state: { markPointList: Array<{ point_id: number; label_id?: number; id?: number }> } = {
      markPointList: [{ point_id: 101, label_id: 1, id: 1101 }],
    };
    const wrongMarker = { marked: false, setMarkedState: vi.fn() };
    const rightMarker = {
      marked: false,
      setMarkedState: vi.fn((kind: string) => { rightMarker.marked = kind === 'marked'; }),
    };
    const commit = vi.fn((type: string, payload: unknown) => {
      if (type === 'updateMarkPointList') state.markPointList = payload as typeof state.markPointList;
    });
    const inactive = {
      currentMapId: 7,
      $route: { params: { mapId: '2' } },
      $store: { state, commit },
      markerList: [{ id: 999, label_id: 1, marker: wrongMarker }],
      ciLayer: { throttleReset: vi.fn() },
      refreshMarkStatus: vi.fn(),
      $gemit: vi.fn(),
    };
    const active = {
      currentMapId: 2,
      $route: { params: { mapId: '2' } },
      $store: { state, commit },
      markerList: [{ id: 102, label_id: 1, marker: rightMarker }],
      ciLayer: { throttleReset: vi.fn() },
      refreshMarkStatus: vi.fn(),
      $gemit: vi.fn(),
    };
    const ctx = pageContext({ vueRoot: { __vue__: { $children: [inactive, active] } } });
    run(bundle('page_adapter'), ctx.context);

    dispatch(ctx, {
      v: 1, type: 'hoyolab.write', request_id: 'w-active', map_id: 2,
      ops: [{ point_id: 102, action: 'mark' }], genshin_overlay_bridge_token: ctx.token,
    });
    await tick();
    expect(rightMarker.setMarkedState).toHaveBeenCalledWith('marked', 1102);
    expect(wrongMarker.setMarkedState).not.toHaveBeenCalled();
    expect(ctx.posted.at(-1)).toMatchObject({ type: 'hoyolab.write_response', request_id: 'w-active', verified: true, page_synced: true });

    // 페이지 상태를 갱신할 컴포넌트가 없으면 verified와 별개로 이유를 남긴다.
    const noVue = pageContext();
    run(bundle('page_adapter'), noVue.context);
    dispatch(noVue, {
      v: 1, type: 'hoyolab.write', request_id: 'w-no-vue', map_id: 2,
      ops: [{ point_id: 102, action: 'mark' }], genshin_overlay_bridge_token: noVue.token,
    });
    await tick();
    expect(noVue.posted.at(-1)).toMatchObject({
      type: 'hoyolab.write_response', request_id: 'w-no-vue', verified: true, page_synced: false,
    });
    expect(String((noVue.posted.at(-1) as { page_sync_reason?: string }).page_sync_reason)).toContain('Vue 루트');
  });

  it('현재 탭이 다른 지도를 보고 있으면 아이콘 상태를 건드리지 않는다', async () => {
    const state: { markPointList: Array<{ point_id: number; label_id?: number; id?: number }> } = {
      markPointList: [{ point_id: 101, label_id: 1, id: 1101 }],
    };
    const markerB = {
      marked: false,
      options: { opacity: 1, state: 'default' },
      setMarkedState: vi.fn(),
    };
    const commit = vi.fn();
    const component = {
      $route: { params: { mapId: '7' } },
      $store: { state, commit },
      markerList: [{ id: 102, label_id: 1, marker: markerB }],
      ciLayer: { throttleReset: vi.fn() },
      refreshMarkStatus: vi.fn(),
      $gemit: vi.fn(),
    };
    const ctx = pageContext({ vueRoot: { __vue__: { $children: [component] } } });
    run(bundle('page_adapter'), ctx.context);

    dispatch(ctx, {
      v: 1, type: 'hoyolab.write', request_id: 'w-other-map', map_id: 2,
      ops: [{ point_id: 102, action: 'mark' }], genshin_overlay_bridge_token: ctx.token,
    });
    await tick();
    expect(commit).not.toHaveBeenCalled();
    expect(markerB.setMarkedState).not.toHaveBeenCalled();
    expect(ctx.posted.at(-1)).toMatchObject({
      type: 'hoyolab.write_response', request_id: 'w-other-map', ok: true, verified: true, page_synced: false,
    });
  });

  it('계정을 확인하지 못하면 원격 쓰기를 보내지 않는다', async () => {
    const ctx = pageContext({ account: {} });
    run(bundle('page_adapter'), ctx.context);
    dispatch(ctx, {
      v: 1, type: 'hoyolab.write', request_id: 'w1', map_id: 2,
      ops: [{ point_id: 101, action: 'mark' }], genshin_overlay_bridge_token: ctx.token,
    });
    await tick();
    expect(ctx.posted.at(-1)).toMatchObject({
      type: 'hoyolab.write_response', request_id: 'w1', ok: false, verified: false, account: null,
    });
  });

  it('지도 표시 항목 읽기: filterPanel 체크 상태(leaf layerVisible + 그룹 AND)를 그대로 돌려준다', async () => {
    // 사이트 filterPanel 구조: filteredMarkerTypesData(그룹→children) + leaf의 layerVisible.
    const panel = {
      filteredMarkerTypesData: [
        { id: 3, name: '전사', children: [
          { id: 31, name: '상자', parent_id: 3, point_count: 5, layerVisible: true },
          { id: 32, name: '신상', parent_id: 3, point_count: 2, layerVisible: false },
        ] },
        { id: 8, name: '월드', children: [
          { id: 81, name: '월드 퀘스트', parent_id: 8, point_count: 7, layerVisible: true },
        ] },
      ],
      toggleLayer: vi.fn(async () => undefined),
    };
    const ctx = pageContext({ vueRoot: { __vue__: {
      $router: { currentRoute: { params: { mapId: '2' }, query: {} }, replace: vi.fn() },
      $children: [panel],
    } } });
    run(bundle('page_adapter'), ctx.context);
    dispatch(ctx, { v: 1, type: 'hoyolab.labels', query_id: 'l1', genshin_overlay_bridge_token: ctx.token });
    await tick();
    const read = ctx.posted.at(-1) as {
      labels: Array<{ label_id: number; visible: boolean; name: string | null }>;
      groups: Array<{ label_id: number; visible: boolean; name: string | null }>;
    };
    expect(read).toMatchObject({ type: 'hoyolab.labels_response', query_id: 'l1', ok: true, page_map_id: 2 });
    expect(read.labels).toEqual([
      { label_id: 31, visible: true, name: '상자' },
      { label_id: 32, visible: false, name: '신상' },
      { label_id: 81, visible: true, name: '월드 퀘스트' },
    ]);
    // 그룹(부모)은 자식이 전부 켜져 있을 때만 true다.
    expect(read.groups).toEqual([
      { label_id: 3, visible: false, name: '전사' },
      { label_id: 8, visible: true, name: '월드' },
    ]);
  });

  it('지도 표시 항목 적용: 다른 값만 toggleLayer로 바꾸고 앱이 모르는 종류는 건드리지 않는다', async () => {
    const toggleLayer = vi.fn(async (node: { layerVisible?: boolean }, visible: boolean) => { node.layerVisible = visible; });
    const panel = {
      filteredMarkerTypesData: [
        { id: 3, name: '전사', children: [
          { id: 31, name: '상자', parent_id: 3, point_count: 5, layerVisible: true },
          { id: 32, name: '신상', parent_id: 3, point_count: 2, layerVisible: false },
          { id: 33, name: '별풍선', parent_id: 3, point_count: 9, layerVisible: true },
        ] },
      ],
      toggleLayer,
    };
    const ctx = pageContext({ vueRoot: { __vue__: { $children: [panel] } } });
    run(bundle('page_adapter'), ctx.context);
    dispatch(ctx, {
      v: 1, type: 'hoyolab.labels_write', request_id: 'lw1',
      filters: [
        { label_id: 31, visible: false }, // 켜짐→끔: 변경
        { label_id: 32, visible: true },  // 끔→켬: 변경
        { label_id: 99, visible: false }, // 지도에 없는 종류: 무시
      ],
      genshin_overlay_bridge_token: ctx.token,
    });
    await tick();
    // 33은 앱이 보내지 않았으므로 그대로 둔다(사용자가 페이지에서 설정한 값 보존).
    const write = ctx.posted.at(-1) as { considered: number; changed: number };
    expect(write).toMatchObject({ type: 'hoyolab.labels_write_response', request_id: 'lw1', ok: true, considered: 2, changed: 2 });
    expect(toggleLayer).toHaveBeenCalledTimes(2);
    expect(toggleLayer).toHaveBeenNthCalledWith(1, expect.objectContaining({ id: 31 }), false);
    expect(toggleLayer).toHaveBeenNthCalledWith(2, expect.objectContaining({ id: 32 }), true);
  });

  it('표시 선택 변경 훅: 베이스라인을 보내고 toggle 후 변경만 다시 보낸다', async () => {
    const toggleLayer = vi.fn(async (node: { layerVisible?: boolean }, visible: boolean) => { node.layerVisible = visible; });
    const panel = {
      filteredMarkerTypesData: [
        { id: 3, name: '전사', children: [
          { id: 31, name: '상자', parent_id: 3, point_count: 5, layerVisible: true },
          { id: 32, name: '신상', parent_id: 3, point_count: 2, layerVisible: false },
        ] },
      ],
      toggleLayer,
    };
    const ctx = pageContext({ vueRoot: { __vue__: {
      $router: { currentRoute: { params: { mapId: '2' }, query: {} }, replace: vi.fn() },
      $children: [panel],
    } } });
    run(bundle('page_adapter'), ctx.context);
    const changedPosts = () => ctx.posted.filter((m) => m.type === 'hoyolab.labels_changed') as Array<Record<string, unknown>>;
    expect(changedPosts()).toHaveLength(1);
    expect(changedPosts()[0]).toMatchObject({
      type: 'hoyolab.labels_changed', baseline: true, page_map_id: 2,
      labels: [
        { label_id: 31, visible: true, name: '상자' },
        { label_id: 32, visible: false, name: '신상' },
      ],
    });
    expect(changedPosts()[0]!.genshin_overlay_bridge_token).toBe(ctx.token);

    // 실제 토글(감싼 toggleLayer 경유) 후에만 변경 이벤트가 온다.
    await panel.toggleLayer(panel.filteredMarkerTypesData[0]!.children[0]!, false);
    await new Promise((resolve) => setTimeout(resolve, 160));
    expect(changedPosts()).toHaveLength(2);
    expect(changedPosts()[1]).toMatchObject({
      type: 'hoyolab.labels_changed',
      labels: [
        { label_id: 31, visible: false, name: '상자' },
        { label_id: 32, visible: false, name: '신상' },
      ],
    });
    expect(changedPosts()[1]!.baseline).toBeUndefined();

    // 같은 값으로 토글하면 서명이 같아 더 보내지 않는다.
    await panel.toggleLayer(panel.filteredMarkerTypesData[0]!.children[0]!, false);
    await new Promise((resolve) => setTimeout(resolve, 160));
    expect(changedPosts()).toHaveLength(2);
  });

  it('표시 선택 변경 훅: $watch deep은 쓰지 않고 토글 메서드 래핑으로 감지한다', async () => {
    // leaf 노드의 group2(Leaflet 마커 배열)까지 deep traverse하면 Vue 스케줄러가
    // 멈춰 사이트 팝업 렌더링이 끊기므로, 감지 경로는 토글 래핑만 쓴다.
    const panel = {
      filteredMarkerTypesData: [
        { id: 3, name: '전사', children: [
          { id: 31, name: '상자', parent_id: 3, layerVisible: true },
        ] },
      ],
      toggleLayer: vi.fn(async (node: { layerVisible?: boolean }, visible: boolean) => { node.layerVisible = visible; }),
      toggleLayerWithoutChangingQuery: vi.fn((node: { layerVisible?: boolean }, visible: boolean) => { node.layerVisible = visible; }),
      $watch: vi.fn(),
    };
    const originalToggle = panel.toggleLayer;
    const ctx = pageContext({ vueRoot: { __vue__: {
      $router: { currentRoute: { params: { mapId: '2' }, query: {} }, replace: vi.fn() },
      $children: [panel],
    } } });
    run(bundle('page_adapter'), ctx.context);
    expect(panel.$watch).not.toHaveBeenCalled();
    expect(panel.toggleLayer).not.toBe(originalToggle);

    const changedPosts = () => ctx.posted.filter((m) => m.type === 'hoyolab.labels_changed');
    await panel.toggleLayerWithoutChangingQuery(panel.filteredMarkerTypesData[0]!.children[0]!, false);
    await new Promise((resolve) => setTimeout(resolve, 160));
    expect(changedPosts()).toHaveLength(2);
    expect(changedPosts()[1]).toMatchObject({ labels: [{ label_id: 31, visible: false, name: '상자' }] });
  });

  it('표시 선택 훅 탐색이 예외를 던져도 어댑터 준비 완료 신호는 나간다', async () => {
    const thrower: Record<string, unknown> = {};
    Object.defineProperty(thrower, '$children', { get() { throw new Error('사이클 getter 오류'); } });
    const panel = {
      filteredMarkerTypesData: [
        { id: 3, name: '전사', children: [{ id: 31, name: '상자', parent_id: 3, layerVisible: true }] },
      ],
      toggleLayer: vi.fn(async () => undefined),
    };
    const ctx = pageContext({ vueRoot: { __vue__: {
      $router: { currentRoute: { params: { mapId: '2' }, query: {} }, replace: vi.fn() },
      $children: [thrower, panel],
    } } });
    run(bundle('page_adapter'), ctx.context);
    // 훅 설치 중 탐색이 던져도 준비 완료는 게시돼야 브리지가 요청을 전달한다.
    expect(ctx.posted.some((m) => m.type === 'genshinoverlay.adapter_ready')).toBe(true);
    expect(ctx.posted.some((m) => m.type === 'hoyolab.labels_changed')).toBe(false);
  });

  it('표시 항목 패널을 찾지 못하면 이유를 담은 오류 응답을 즉시 돌려준다', async () => {
    const ctx = pageContext({});
    run(bundle('page_adapter'), ctx.context);
    dispatch(ctx, { v: 1, type: 'hoyolab.labels', query_id: 'l-none', genshin_overlay_bridge_token: ctx.token });
    await tick();
    expect(ctx.posted.at(-1)).toMatchObject({ type: 'hoyolab.labels_response', query_id: 'l-none', ok: false, labels: [] });
    expect(String((ctx.posted.at(-1) as { error?: string }).error)).toContain('마커 종류 패널');
  });

  it('마커 상세: 팝업과 같은 공개 상세 API의 이미지·설명을 읽고 실패는 오류로 돌려준다', async () => {
    const ctx = pageContext({});
    run(bundle('page_adapter'), ctx.context);
    dispatch(ctx, {
      v: 1, type: 'hoyolab.detail', query_id: 'd1', point_id: 4482,
      genshin_overlay_bridge_token: ctx.token,
    });
    await tick();
    const detail = ctx.posted.at(-1) as {
      type: string; point_id: number; label_id: number; content: string; img: string; last_update_time: string;
    };
    expect(detail).toMatchObject({
      type: 'hoyolab.detail_response', query_id: 'd1', ok: true,
      point_id: 4482, label_id: 79,
      content: '바위 슬라임 처치시 평범한 보물상자 획득',
      img: 'https://upload-static.hoyoverse.com/wiki-ys-map/example.png',
      last_update_time: '2026-12-09 12:00:00',
    });
    const detailUrl = ctx.fetch.mock.calls.map((call) => String(call[0])).find((url) => url.includes('/v1/map/point/info'));
    expect(detailUrl).toContain('point_id=4482');

    dispatch(ctx, {
      v: 1, type: 'hoyolab.detail', query_id: 'd-missing', point_id: 404,
      genshin_overlay_bridge_token: ctx.token,
    });
    await tick();
    expect(ctx.posted.at(-1)).toMatchObject({
      type: 'hoyolab.detail_response', query_id: 'd-missing', ok: false, point_id: 404, img: null,
    });
    expect(String((ctx.posted.at(-1) as { error?: string }).error)).toContain('HoYoLAB');
  });
});

describe('content bridge', () => {
  it('MAIN adapter 준비 전 요청을 보관하고 준비되면 token과 함께 전달한다', async () => {
    const listeners: Array<(event: Record<string, unknown>) => void> = [];
    let injectedScript: { src: string; async: boolean } | null = null;
    const windowObject: Record<string, unknown> = {
      top: null,
      addEventListener: (type: string, listener: (event: Record<string, unknown>) => void) => {
        if (type === 'message') listeners.push(listener);
      },
      postMessage: vi.fn(),
    };
    windowObject.top = windowObject;
    const runtimeSendMessage = vi.fn(async () => ({ ok: true }));
    const onMessage = new Hook<{ message: unknown; sender: Record<string, unknown>; response: (v: unknown) => void }>();
    const chrome = {
      runtime: {
        onMessage: { addListener: (fn: (message: unknown, sender: Record<string, unknown>, response: (v: unknown) => void) => void) =>
          onMessage.addListener((v) => fn(v.message, v.sender, v.response)) },
        sendMessage: runtimeSendMessage,
        getURL: (name: string) => `chrome-extension://id/${name}`,
      },
    };
    run(bundle('content_bridge'), {
      chrome,
      window: windowObject,
      location: { origin: 'https://act.hoyolab.com' },
      document: {
        head: { appendChild: (el: { src: string; async: boolean }) => { injectedScript = el; } },
        documentElement: { appendChild: () => undefined },
        createElement: () => ({ src: '', async: true }),
      },
      URL,
      setTimeout,
      clearTimeout,
      console,
    });
    await tick();
    expect(runtimeSendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'genshinoverlay.hello' }));
    expect(injectedScript).not.toBeNull();
    const token = new URL((injectedScript as unknown as { src: string }).src).searchParams.get('bridge')!;

    const response = vi.fn();
    onMessage.emit({
      message: { _bridge: true, v: 1, type: 'hoyolab.account', query_id: 'a1', nonce: 'abcdefgh' },
      sender: {},
      response,
    });
    expect((windowObject.postMessage as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(0);

    for (const listener of listeners) {
      listener({ origin: 'https://act.hoyolab.com', source: windowObject, data: { type: 'genshinoverlay.adapter_ready', genshin_overlay_bridge_token: token } });
    }
    await tick();
    const forwarded = (windowObject.postMessage as ReturnType<typeof vi.fn>).mock.calls[0][0] as Record<string, unknown>;
    expect(forwarded).toMatchObject({ type: 'hoyolab.account', query_id: 'a1', genshin_overlay_bridge_token: token });

    // 표시 선택 변경 이벤트는 요청 ID 없이도 token을 벗겨 Service Worker로 전달한다.
    for (const listener of listeners) {
      listener({
        origin: 'https://act.hoyolab.com', source: windowObject,
        data: {
          v: 1, type: 'hoyolab.labels_changed', baseline: true,
          labels: [{ label_id: 46, visible: false }], page_map_id: 2,
          genshin_overlay_bridge_token: token,
        },
      });
    }
    await tick();
    const sent = runtimeSendMessage.mock.calls.map((call) => call[0] as Record<string, unknown>)
      .find((m) => m.type === 'hoyolab.labels_changed');
    expect(sent).toMatchObject({ _bridge: true, v: 1, labels: [{ label_id: 46, visible: false }], page_map_id: 2 });
    expect(sent!.genshin_overlay_bridge_token).toBeUndefined();

    // labels 배열이 없으면 전달하지 않는다.
    const before = runtimeSendMessage.mock.calls.length;
    for (const listener of listeners) {
      listener({
        origin: 'https://act.hoyolab.com', source: windowObject,
        data: { v: 1, type: 'hoyolab.labels_changed', genshin_overlay_bridge_token: token },
      });
    }
    await tick();
    expect(runtimeSendMessage.mock.calls).toHaveLength(before);
  });
});
