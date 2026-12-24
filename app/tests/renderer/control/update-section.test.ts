// UpdateSection 직접 테스트: reducer 상태 전이·표시 계산과 초기 렌더링.
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/bridge', () => ({ bridge: { invoke: vi.fn(async () => null) } }));

import UpdateSection from '../../../src/control/UpdateSection';
import {
  formatBytes, formatPublishedDate, INITIAL_UPDATE_UI, updateProgress, updateReducer,
  type UpdateCheckView, type UpdateLatestView, type UpdateStatusView,
} from '../../../src/control/model/updateSectionState';

const RELEASE_URL = 'https://example.invalid';
const KIB = 1024;
const MEGABYTE = KIB * KIB;

const latest: UpdateLatestView = {
  tag: 'v1.2.3', version: '1.2.3', name: 'release', notes: '변경 사항', url: RELEASE_URL,
  publishedAt: '2024-01-02T03:04:05.000Z', asset: { name: 'app.zip', size: 10 * MEGABYTE, hasDigest: true },
};
const checkResult: UpdateCheckView = { ok: true, current: '1.0.0', latest, updateAvailable: true };
const status = (over: Partial<UpdateStatusView>): UpdateStatusView => ({
  current: '1.0.0', phase: 'idle', receivedBytes: 0, totalBytes: 0, path: '', error: '',
  downloadedTag: null, updateAvailable: true, ...over,
});

describe('update section state', () => {
  it('formats byte sizes and progress percentages', () => {
    expect(formatBytes(-1)).toBe('-');
    expect(formatBytes(0)).toBe('-');
    expect(formatBytes(Number.NaN)).toBe('-');
    expect(formatBytes(512)).toBe('1KB');
    expect(formatBytes(MEGABYTE * 5)).toBe('5.0MB');
    expect(updateProgress(null)).toBe(0);
    expect(updateProgress(status({ totalBytes: 0, receivedBytes: 50 }))).toBe(0);
    expect(updateProgress(status({ totalBytes: 200, receivedBytes: 50 }))).toBe(25);
    expect(updateProgress(status({ totalBytes: 100, receivedBytes: 300 }))).toBe(100);
    expect(formatPublishedDate(null)).toBe('');
    expect(formatPublishedDate(latest)).toBe(new Date(latest.publishedAt ?? '').toLocaleDateString());
  });

  it('tracks check/download status and error messages in one reducer', () => {
    let ui = updateReducer(INITIAL_UPDATE_UI, { type: 'checkStart' });
    expect(ui.checking).toBe(true);
    expect(ui.failed).toBe(false);

    ui = updateReducer(ui, { type: 'checkResult', result: checkResult, checkedAt: '12:00:00' });
    expect(ui.checking).toBe(false);
    expect(ui.current).toBe('1.0.0');
    expect(ui.latest).toEqual(latest);
    expect(ui.updateAvailable).toBe(true);
    expect(ui.checkError).toBe('');
    expect(ui.checkedAt).toBe('12:00:00');

    ui = updateReducer(ui, { type: 'checkResult', result: { ...checkResult, ok: false, error: '네트워크 오류', updateAvailable: false }, checkedAt: '12:01:00' });
    expect(ui.checkError).toBe('네트워크 오류');
    expect(ui.updateAvailable).toBe(false);

    ui = updateReducer(ui, { type: 'checkFail', message: '확인 실패: boom' });
    expect(ui.checking).toBe(false);
    expect(ui.failed).toBe(true);
    expect(ui.checkError).toBe('확인 실패: boom');

    ui = updateReducer(ui, { type: 'downloadBegin' });
    expect(ui.failed).toBe(false);
    expect(ui.message).toBe('다운로드를 시작했습니다…');

    ui = updateReducer(ui, { type: 'status', status: status({ phase: 'downloading', receivedBytes: 5, totalBytes: 10 }) });
    expect(ui.dl?.phase).toBe('downloading');
    expect(ui.message).toBe('다운로드를 시작했습니다…');

    ui = updateReducer(ui, { type: 'status', status: status({ phase: 'downloaded', path: '/tmp/app.zip' }) });
    expect(ui.failed).toBe(false);
    expect(ui.message).toContain('다운로드와 검증을 마쳤습니다');

    ui = updateReducer(ui, { type: 'status', status: status({ phase: 'error', error: '검증 실패' }) });
    expect(ui.failed).toBe(true);
    expect(ui.message).toBe('검증 실패');

    ui = updateReducer(ui, { type: 'cancel' });
    expect(ui.dl).toBeNull();
    expect(ui.message).toBe('다운로드를 취소했습니다.');
  });

  it('renders the update section with initial controls', () => {
    const html = renderToStaticMarkup(React.createElement(UpdateSection));
    expect(html).toContain('앱 업데이트');
    expect(html).toContain('최신 버전 확인');
    expect(html).toContain('GitHub 릴리즈');
    expect(html).not.toContain('최신 버전입니다');
  });
});
