// 분리된 HoYoLAB 관리 창 페이지 어댑터의 번들/주입 동작과 오류 응답 형태 검증.
import { describe, expect, it, vi } from 'vitest';
import { buildSync } from 'esbuild';
import vm from 'node:vm';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '..', '..', '..');
const HOYOLAB_ORIGIN = 'https://act.hoyolab.com';
const HOYOLAB_MAP_PAGE_URL = 'https://act.hoyolab.com/ys/app/interactive-map/index.html';
const EXAMPLE_ORIGIN = 'https://example.com';
const USER_INFO_ERROR_CODE = 2004;
const ADAPTER_CODE = buildSync({
  entryPoints: [path.join(ROOT, 'hoyolab-page', 'manager-adapter.ts')],
  bundle: true,
  write: false,
  format: 'iife',
  platform: 'browser',
  target: ['chrome130'],
  logLevel: 'silent',
}).outputFiles[0].text;

interface AdapterApi {
  version: number;
  account(): Promise<Record<string, unknown>>;
  query(input: unknown): Promise<Record<string, unknown>>;
  write(input: unknown): Promise<Record<string, unknown>>;
  focus(input: unknown): Promise<Record<string, unknown>>;
  labels(): Promise<Record<string, unknown>>;
  labelsWrite(filters: unknown): Promise<Record<string, unknown>>;
  detail(pointId: unknown): Promise<Record<string, unknown>>;
  applyMarkedChanges(input: unknown): Promise<Record<string, unknown>>;
}

function requireApi(page: ReturnType<typeof createPage>): AdapterApi {
  if (!page.api) throw new Error('adapter not installed');
  return page.api;
}

function createPage(options: {
  origin?: string;
  topIsSelf?: boolean;
  existingManager?: unknown;
  mapBridge?: boolean;
  account?: unknown;
  fetchImpl?: (url: string, init?: RequestInit) => Promise<unknown>;
} = {}) {
  const posted: Array<Record<string, unknown>> = [];
  const windowObject: Record<string, unknown> = {
    top: null,
    postMessage: vi.fn((message: Record<string, unknown>) => { posted.push(message); }),
    addEventListener: vi.fn(),
    communityInit: {
      getUserInfo: vi.fn(async () => options.account ?? { user_info: { uid: 12345, nickname: '여행자' } }),
    },
  };
  windowObject.top = options.topIsSelf === false ? {} : windowObject;
  if (options.existingManager) windowObject.__genshinOverlayHoyolabManager = options.existingManager;
  if (options.mapBridge) windowObject.__genshinOverlayHoyolab = { version: 21 };
  const documentObject = {
    querySelector: vi.fn(() => null),
    addEventListener: vi.fn(),
  };
  const fetch = vi.fn(options.fetchImpl ?? (async (url: string) => {
    if (url.includes('/v1/map/point/mark_map_point_list')) {
      return { ok: true, json: async () => ({ retcode: 0, data: { list: [{ point_id: 101, label_id: 1, id: 1101 }] } }) };
    }
    if (url.includes('/v1/map/point/info')) {
      return { ok: true, json: async () => ({ retcode: -1, data: null }) };
    }
    if (url.includes('/v1/user/info')) {
      return { ok: true, json: async () => ({ retcode: -USER_INFO_ERROR_CODE, data: null }) };
    }
    return { ok: true, json: async () => ({ retcode: 0, data: {} }) };
  }));
  const locationObject = { origin: options.origin ?? HOYOLAB_ORIGIN, href: HOYOLAB_MAP_PAGE_URL };
  const context = {
    window: windowObject,
    document: documentObject,
    location: locationObject,
    fetch,
    setTimeout,
    clearTimeout,
    AbortController,
    URL,
    console,
  };
  vm.runInNewContext(ADAPTER_CODE, context, { filename: 'manager-adapter.js' });
  const api = windowObject.__genshinOverlayHoyolabManager as AdapterApi | undefined;
  return { windowObject, documentObject, posted, fetch, api };
}

describe('HoYoLAB 관리 창 페이지 어댑터(분리 모듈)', () => {
  it('허용 origin/top/버전 조건을 지키고 중복 설치하지 않는다', () => {
    expect(createPage({ origin: EXAMPLE_ORIGIN }).api).toBeUndefined();
    expect(createPage({ topIsSelf: false }).api).toBeUndefined();
    const existing = { version: 1, marker: true };
    const kept = createPage({ existingManager: existing });
    expect(kept.windowObject.__genshinOverlayHoyolabManager).toBe(existing);
  });

  it('지도 브리지가 있으면 페이지 훅/입력 리스너를 중복 설치하지 않는다', () => {
    const page = createPage({ mapBridge: true });
    expect(page.api?.version).toBe(1);
    expect(page.documentObject.addEventListener).not.toHaveBeenCalled();
    expect(page.windowObject.addEventListener).not.toHaveBeenCalled();
  });

  it('마커 상세 실패 응답은 유효한 point_id만 보존하고 기본 필드를 채운다', async () => {
    const page = createPage();
    const api = requireApi(page);
    const invalid = api.detail(0);
    expect(typeof invalid.then).toBe('function');
    await expect(invalid).resolves.toEqual({
      ok: false,
      content: '',
      img: null,
      error: 'Error: 마커 ID 오류',
    });
    await expect(api.detail(404)).resolves.toEqual({
      ok: false,
      point_id: 404,
      content: '',
      img: null,
      error: 'Error: HoYoLAB -1',
    });
  });

  it('표시 선택 읽기/쓰기 실패는 검증기용 기본 필드를 유지하고 Promise를 돌려준다', async () => {
    const page = createPage();
    const api = requireApi(page);
    const labelsPromise = api.labels();
    expect(typeof labelsPromise.then).toBe('function');
    await expect(labelsPromise).resolves.toEqual({
      ok: false,
      error: 'Error: 마커 종류 패널을 찾지 못했습니다. 지도가 완전히 로드된 뒤 다시 시도해야 합니다.',
      labels: [],
      groups: [],
      page_map_id: null,
    });
    await expect(api.labelsWrite([{ label_id: 31, visible: false }])).resolves.toEqual({
      ok: false,
      error: 'Error: 마커 종류 패널을 찾지 못했습니다. 지도가 완전히 로드된 뒤 다시 시도해야 합니다.',
      considered: 0,
      changed: 0,
      page_map_id: null,
    });
  });

  it('query 오류 응답과 includeMarkers=false 성공 응답 계약을 지킨다', async () => {
    const page = createPage();
    const api = requireApi(page);
    await expect(api.query({ mapId: 0 })).resolves.toMatchObject({
      ok: false,
      error: 'Error: map_id 오류',
      markers: [],
      collected: [],
      complete: false,
      account: null,
      page_map_id: null,
    });
    const response = await api.query({ mapId: 2, includeMarkers: false });
    expect(response).toMatchObject({
      ok: true,
      markers: [],
      markers_truncated: false,
      collected: [101],
      complete: true,
      account: '12345',
      account_name: '여행자',
      page_map_id: null,
    });
    const urls = page.fetch.mock.calls.map((call) => String(call[0]));
    expect(urls.some((url) => url.includes('/v3/map/point/list'))).toBe(false);
  });

  it('write는 계정 미확인/검증 오류에서 verified=false 계약을 지키고 잘못된 요청은 쓰기를 보내지 않는다', async () => {
    const noAccount = createPage({ account: {} });
    await expect(requireApi(noAccount).write({ mapId: 2, ops: [{ point_id: 101, action: 'mark' }] })).resolves.toEqual({
      ok: false,
      verified: false,
      account: null,
      unverified_reason: 'HoYoLAB 계정을 확인하지 못했습니다. 관리 창에서 로그인한 뒤 다시 시도해야 합니다.',
    });
    const noAccountUrls = noAccount.fetch.mock.calls.map((call) => String(call[0]));
    expect(noAccountUrls.some((url) => url.includes('add_mark_map_point') || url.includes('new_del_mark_map_point'))).toBe(false);

    const page = createPage();
    await expect(requireApi(page).write({ mapId: 0, ops: [{ point_id: 101, action: 'mark' }] })).resolves.toEqual({
      ok: false,
      verified: false,
      account: '12345',
      account_name: '여행자',
      error: 'Error: map_id 오류',
    });
    const urls = page.fetch.mock.calls.map((call) => String(call[0]));
    expect(urls.some((url) => url.includes('add_mark_map_point') || url.includes('new_del_mark_map_point'))).toBe(false);
  });

  it('applyMarkedChanges는 async가 아니어도 Promise 계약과 오류 응답을 유지한다', async () => {
    const page = createPage();
    const result = requireApi(page).applyMarkedChanges({ mapId: 0, changes: [] });
    expect(typeof result.then).toBe('function');
    await expect(result).resolves.toEqual({
      ok: false,
      reason: 'Error: map_id 오류',
      page_map_id: null,
    });
  });
});
