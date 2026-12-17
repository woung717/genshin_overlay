// HoYoLAB 관리 창 페이지 어댑터 테스트 공용 fake page/번들 도우미.
import { vi } from 'vitest';
import { buildSync } from 'esbuild';
import vm from 'node:vm';
import path from 'node:path';
import { ROOT } from '../electron-source-tree';

export const HOYOLAB_ORIGIN = 'https://act.hoyolab.com';
export const HOYOLAB_MAP_PAGE_URL = 'https://act.hoyolab.com/ys/app/interactive-map/index.html';
export const DETAIL_IMAGE_URL = 'https://upload-static.hoyoverse.com/wiki-ys-map/example.png';

const RECORD_ID_OFFSET = 1000;
const USER_INFO_ERROR_CODE = 2004;

function bundleAdapter(): string {
  const result = buildSync({
    entryPoints: [path.join(ROOT, 'hoyolab-page', 'manager-adapter.ts')],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: ['chrome130'],
    logLevel: 'silent',
  });
  return result.outputFiles[0].text;
}

export const ADAPTER_CODE = bundleAdapter();
export const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 15));

export interface ManagerApi {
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

export function pageContext(options: {
  account?: unknown;
  accountSequence?: unknown[];
  vueRoot?: Record<string, unknown> | null;
  marked?: number[];
} = {}) {
  const listeners: Array<(event: Record<string, unknown>) => void> = [];
  const documentListeners: Array<{ type: string; listener: (event: Record<string, unknown>) => void }> = [];
  const posted: Array<Record<string, unknown>> = [];
  const accountQueue = [...(options.accountSequence ?? [])];
  const marked = new Set<number>(options.marked ?? [101]);
  const windowObject: Record<string, unknown> = {
    top: null,
    postMessage: vi.fn((message: Record<string, unknown>) => { posted.push(message); }),
    addEventListener: vi.fn((type: string, listener: (event: Record<string, unknown>) => void) => {
      if (type === 'hashchange') listeners.push(listener);
    }),
    communityInit: {
      getUserInfo: vi.fn(async () => accountQueue.length
        ? accountQueue.shift()
        : (options.account ?? { user_info: { uid: 12345, nickname: '여행자' } })),
    },
  };
  windowObject.top = windowObject;
  const documentObject = {
    querySelector: vi.fn((selector: string) => selector === '#root' ? options.vueRoot ?? null : null),
    addEventListener: vi.fn((type: string, listener: (event: Record<string, unknown>) => void) => {
      documentListeners.push({ type, listener });
    }),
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
            list: [...marked].map((pointId) => ({ point_id: pointId, label_id: 1, id: pointId + RECORD_ID_OFFSET })),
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
              img: DETAIL_IMAGE_URL,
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
      return { ok: true, json: async () => ({ retcode: 0, data: { id: pointId + RECORD_ID_OFFSET } }) };
    }
    if (url.includes('/v1/user/info')) {
      return { ok: true, json: async () => ({ retcode: -USER_INFO_ERROR_CODE, data: null }) };
    }
    return { ok: true, json: async () => ({ retcode: 0, data: {} }) };
  });
  const context = {
    window: windowObject,
    document: documentObject,
    location: { origin: HOYOLAB_ORIGIN, href: HOYOLAB_MAP_PAGE_URL },
    fetch,
    setTimeout,
    clearTimeout,
    AbortController,
    URL,
    console,
  };
  return { context, windowObject, posted, fetch, listeners, documentListeners };
}

export function install(ctx: ReturnType<typeof pageContext>): ManagerApi {
  vm.runInNewContext(ADAPTER_CODE, ctx.context, { filename: 'manager-adapter.js' });
  const api = ctx.windowObject.__genshinOverlayHoyolabManager as ManagerApi | undefined;
  if (!api) throw new Error('manager adapter not installed');
  return api;
}

