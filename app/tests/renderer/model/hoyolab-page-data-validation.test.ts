// HoYoLAB 페이지 데이터 읽기: 비정상 point_list/tree/응답 봉투를 캐시·반환하지 않고 거부한다.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { detail, ensureCache } from '../../../hoyolab-page/data';

function mockFetch(bodyFor: (url: string) => unknown): void {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => ({
    ok: true,
    status: 200,
    json: async () => bodyFor(url),
  })));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('HoYoLAB page data validation', () => {
  it('keeps valid point_list and label tree payloads typed', async () => {
    mockFetch((url) => {
      if (url.includes('/v1/map/label/tree')) {
        return { retcode: 0, data: { tree: [{ id: 1, name: '상자', children: [{ id: 2, name: '보물상자' }] }] } };
      }
      return {
        retcode: 0,
        data: {
          point_list: [
            { id: 101, label_id: 1, area_id: 16, x_pos: 10, y_pos: 20, point_group: { group_id: 1, floor_id: 0 } },
            { id: 102, label_id: 1, area_id: 16, x_pos: 30, y_pos: 40, point_group: null },
          ],
        },
      };
    });
    const cache = await ensureCache(9001);
    expect(cache.complete).toBe(true);
    expect(cache.points).toHaveLength(2);
    expect(cache.labels.get(2)).toBe('보물상자');
  });

  it('rejects malformed response envelopes and point_list rows', async () => {
    mockFetch(() => ({ retcode: '0', data: {} }));
    await expect(ensureCache(9002)).rejects.toThrow('HoYoLAB 응답 형식 오류');

    mockFetch((url) => {
      if (url.includes('/v1/map/label/tree')) {
        return { retcode: 0, data: { tree: [{ id: 1, name: '상자', children: [] }] } };
      }
      return { retcode: 0, data: { point_list: [{ id: 101, label_id: 'bad', area_id: 16, x_pos: 1, y_pos: 2 }] } };
    });
    await expect(ensureCache(9003)).rejects.toThrow('포인트 목록 형식 오류');

    mockFetch((url) => {
      if (url.includes('/v1/map/label/tree')) {
        return { retcode: 0, data: { tree: [{ id: 1, name: '상자', children: [] }] } };
      }
      return { retcode: 0, data: { point_list: [{ id: 101, label_id: 1, area_id: 16, x_pos: 1, y_pos: 2, point_group: { group_id: 1 } }] } };
    });
    await expect(ensureCache(9004)).rejects.toThrow('포인트 목록 형식 오류');
  });

  it('rejects malformed label-tree nodes', async () => {
    mockFetch((url) => {
      if (url.includes('/v1/map/label/tree')) {
        return { retcode: 0, data: { tree: [{ id: 1, name: 4, children: [] }] } };
      }
      return { retcode: 0, data: { point_list: [] } };
    });
    await expect(ensureCache(9005)).rejects.toThrow('라벨 트리 형식 오류');

    mockFetch((url) => {
      if (url.includes('/v1/map/label/tree')) {
        return { retcode: 0, data: { tree: [{ id: 1, name: '상자', children: 'broken' }] } };
      }
      return { retcode: 0, data: { point_list: [] } };
    });
    await expect(ensureCache(9006)).rejects.toThrow('라벨 트리 형식 오류');
  });

  it('turns malformed detail payloads into explicit detail errors', async () => {
    mockFetch(() => ({ retcode: 0, data: { info: { id: 'wrong', label_id: 1, content: 'x', img: null } } }));
    const result = await detail(777);
    expect(result).toMatchObject({ ok: false, point_id: 777, content: '', img: null });
    expect(String(result.error)).toContain('HoYoLAB 마커 상세 응답이 비어 있음');

    mockFetch(() => ({ retcode: 0, data: { info: { id: 778, label_id: 1, content: 'ok', img: null } }, last_update_time: null }));
    await expect(detail(778)).resolves.toEqual({
      ok: true,
      point_id: 778,
      label_id: 1,
      content: 'ok',
      img: null,
      last_update_time: null,
    });
  });
});
