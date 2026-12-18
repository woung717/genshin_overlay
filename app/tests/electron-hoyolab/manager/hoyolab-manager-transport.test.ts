// HoYoLAB 관리 창 직접 호출 트랜스포트와 응답 검증.
import { describe, expect, it, vi } from 'vitest';
import {
  HOYOLAB_MANAGER_NOT_READY_MESSAGE,
  createHoyolabManagerTransport,
  managerCallScript,
  validateManagerAccountResponse,
  validateManagerLabelsWriteResponse,
  validateManagerQueryResponse,
  validateManagerWriteResponse,
} from '../../../electron/hoyolab/hoyolab-manager';

describe('HoYoLAB 관리 창 직접 호출 트랜스포트', () => {
  it('준비되지 않았으면 executeJavaScript를 호출하지 않고 안내 오류를 돌려준다', async () => {
    const execute = vi.fn();
    const transport = createHoyolabManagerTransport({ isReady: () => false, execute });
    const account = await transport.account();
    expect(account).toMatchObject({ ok: false, error: HOYOLAB_MANAGER_NOT_READY_MESSAGE });
    expect(execute).not.toHaveBeenCalled();
    const query = await transport.query({ mapId: 2, bbox: null, labelIds: null, includeMarkers: false });
    expect(query).toMatchObject({ ok: false, markers: [], collected: [], complete: false, account: null });
  });

  it('페이지 응답을 검증·정규화해 HoYoSync 응답으로 돌려준다', async () => {
    const execute = vi.fn(async (script: string) => {
      if (script.includes('.account(')) {
        return { ok: true, account: '123', account_name: '여행자', page_map_id: 2 };
      }
      if (script.includes('.query(')) {
        return {
          ok: true,
          markers: [{ point_id: 1, label_id: 2, x: 3, y: 4, floor_id: 0, area_id: 5 }],
          collected: [1], complete: true, account: '123', account_name: '여행자', page_map_id: 2,
        };
      }
      if (script.includes('.labelsWrite(')) {
        return { ok: true, considered: 2, changed: 1, page_map_id: 2 };
      }
      return null;
    });
    const transport = createHoyolabManagerTransport({ isReady: () => true, execute });
    await expect(transport.account()).resolves.toMatchObject({ ok: true, account: '123', page_map_id: 2 });
    const query = await transport.query({ mapId: 2, bbox: { x0: 0, y0: 0, x1: 1, y1: 1 }, labelIds: [2], includeMarkers: true });
    expect(query.markers?.[0]).toMatchObject({ point_id: 1, floor_id: null });
    const write = await transport.labelsWrite([{ label_id: 1, visible: false }]);
    expect(write).toMatchObject({ ok: true, considered: 2, changed: 1 });
    const queryScript = execute.mock.calls.map((call) => String(call[0])).find((script) => script.includes('.query('));
    expect(queryScript).toContain('__genshinOverlayHoyolabManager');
    expect(queryScript).toContain('"labelIds":[2]');
  });

  it('잘못된 페이지 응답 형식은 명시적 오류로 바꾼다', async () => {
    const transport = createHoyolabManagerTransport({
      isReady: () => true,
      execute: async () => ({ ok: true, account: 123 }),
    });
    const account = await transport.account();
    expect(account).toMatchObject({ ok: false, error: 'HoYoLAB 관리 창 응답 형식 오류' });
  });

  it('호출 스크립트는 정해진 메서드만 실행한다', () => {
    expect(managerCallScript('detail', 4482)).toContain('a.detail(...[4482])');
    expect(managerCallScript('write', { mapId: 2, ops: [] })).toContain('a.write(...[{"mapId":2');
  });

  it('실행 예외는 onError로 원본 오류를 전달하고 짧은 폴백 메시지를 유지한다', async () => {
    const failure = new Error('execute failed');
    const onError = vi.fn();
    const transport = createHoyolabManagerTransport({
      isReady: () => true,
      execute: async () => { throw failure; },
      onError,
    });
    const account = await transport.account();
    expect(account).toMatchObject({ ok: false });
    expect(account.error).toContain('HoYoLAB 관리 창 호출 실패');
    expect(onError).toHaveBeenCalledWith('HoYoLAB 관리 창 호출 실패', failure);
  });

  it('응답 검증기는 비정상 행/필드를 거부한다', () => {
    expect(validateManagerAccountResponse({ ok: true, account: '1' })).toMatchObject({ ok: true, account: '1' });
    expect(validateManagerAccountResponse({ ok: true, account: 1 })).toBeNull();
    expect(validateManagerQueryResponse({ ok: true, markers: [{ point_id: 1 }], collected: [], complete: true })).toBeNull();
    expect(validateManagerWriteResponse({ ok: true, verified: true, results: [{ point_id: 1, action: 'mark', ok: true }] }))
      .toMatchObject({ ok: true, verified: true });
    expect(validateManagerWriteResponse({
      ok: true, verified: true,
      results: [{ point_id: 1, action: 'mark', ok: true, record_id: 11, label_id: 46 }],
    })).toMatchObject({
      ok: true,
      results: [{ point_id: 1, action: 'mark', ok: true, record_id: 11, label_id: 46 }],
    });
    expect(validateManagerWriteResponse({
      ok: true, verified: true,
      results: [{ point_id: 1, action: 'mark', ok: true, record_id: 0 }],
    })).toBeNull();
    expect(validateManagerWriteResponse({ ok: true, verified: true, results: [{ point_id: 1, action: 'bad', ok: true }] })).toBeNull();
    expect(validateManagerLabelsWriteResponse({ ok: true, considered: -1, changed: 0 })).toBeNull();
  });
});
