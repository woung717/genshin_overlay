// ControlApp 직접 테스트: 섹션 분리 후 페이지 구성·순서와 추출된 제어 상태 헬퍼.
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/bridge', () => ({
  bridge: {
    invoke: vi.fn(async () => null),
    input: { onMarkersChanged: vi.fn() },
  },
}));

import ControlApp from '../../../src/control/ControlApp';
import { diagnosticsToText } from '../../../src/control/DiagnosticsSection';
import {
  activeMarkerDisplayMode, clampMinimapScale, formatLastCenter, hoyolabAccountLabel, hoyolabManagerLabel,
  hoyolabMapLabel, hoyolabMapStateLabel, minimapTrackingStatus,
} from '../../../src/control/model/controlLabels';
import { INITIAL_SECTION_STATUS, sectionStatusReducer } from '../../../src/control/hooks/useSectionStatus';
import { INITIAL_SYNC_UI, syncReducer } from '../../../src/control/model/syncSectionState';
import { useApp } from '../../../src/store';
import { CONTROL_STATE_POLL_MS, MS_PER_SECOND, UPDATE_STATUS_POLL_MS } from '../../../src/time';

describe('time constants', () => {
  it('derives polling intervals from named millisecond tokens', () => {
    expect(MS_PER_SECOND).toBe(1000);
    expect(CONTROL_STATE_POLL_MS).toBe(2000);
    expect(UPDATE_STATUS_POLL_MS).toBe(700);
  });
});

describe('control labels and reducers', () => {
  it('derives minimap status texts from state branches', () => {
    expect(clampMinimapScale(0)).toBe(0.1);
    expect(clampMinimapScale(99)).toBe(8);
    expect(clampMinimapScale(2.5)).toBe(2.5);
    expect(activeMarkerDisplayMode(true, false)).toBe('minimap');
    expect(activeMarkerDisplayMode(false, true)).toBe('hoyolab');
    expect(activeMarkerDisplayMode(true, true)).toBe('hoyolab');
    expect(activeMarkerDisplayMode(false, false)).toBeNull();

    const base = useApp.getInitialState().minimap;
    expect(minimapTrackingStatus({ ...base, lost: true, tracking: true })).toContain('위치를 잃었습니다');
    expect(minimapTrackingStatus({ ...base, calibrating: true })).toContain('맞추는 중');
    expect(minimapTrackingStatus({ ...base, tracking: true })).toContain('정상적으로');
    expect(minimapTrackingStatus({ ...base, anchored: true })).toContain('기준을 잡았습니다');
    expect(minimapTrackingStatus(base)).toContain('아직 기준이 없습니다');
  });

  it('derives HoYoLAB map, account and manager labels', () => {
    const base = { ...useApp.getInitialState().hoyolabMap, enabled: true, open: true, visible: true, tracking: true };
    expect(hoyolabMapStateLabel({ ...base, enabled: false }, false)).toBe('꺼짐');
    expect(hoyolabMapStateLabel({ ...base, open: false }, false)).toBe('아직 안 열림');
    expect(hoyolabMapStateLabel({ ...base, visible: false }, true)).toBe('큰 지도 보는 중이라 숨김');
    expect(hoyolabMapStateLabel({ ...base, visible: false }, false)).toContain('지도창 열기');
    expect(hoyolabMapStateLabel({ ...base, follow: false }, false)).toBe('플레이어 위치/중심 추적 꺼짐');
    expect(hoyolabMapStateLabel({ ...base, page_ready: true }, false)).toBe('내 위치를 따라가는 중');
    expect(hoyolabMapStateLabel({ ...base, page_ready: false }, false)).toBe('지도 준비 중');
    expect(hoyolabMapStateLabel({ ...base, tracking: false }, false)).toBe('내 위치 찾는 중');
    expect(hoyolabMapLabel({ ...base, map_id: null })).toBe('지금 지도 확인 중');
    expect(hoyolabMapLabel({ ...base, map_id: 2, area_name: '몬드', floor: 3 })).toBe('지금 지도: 몬드 · 3층');
    expect(hoyolabAccountLabel({ account: '123', account_name: '여행자', session_source: 'manager' })).toBe('여행자 (123)');
    expect(hoyolabAccountLabel({ account: '123', account_name: null, session_source: null })).toBe('123');
    expect(hoyolabAccountLabel({ account: null, account_name: null, session_source: 'manager' })).toBe('관리 창 로그인 확인 중');
    expect(hoyolabAccountLabel({ account: null, account_name: null, session_source: null })).toBe('로그인 미확인');
    expect(hoyolabManagerLabel({ manager_ready: true, manager_visible: true, manager_open: true, manager_loading: false })).toBe('열림 · 사용 가능');
    expect(hoyolabManagerLabel({ manager_ready: true, manager_visible: false, manager_open: true, manager_loading: false })).toBe('숨김 · 사용 가능');
    expect(hoyolabManagerLabel({ manager_ready: false, manager_visible: false, manager_open: true, manager_loading: true })).toBe('여는 중…');
    expect(hoyolabManagerLabel({ manager_ready: false, manager_visible: false, manager_open: true, manager_loading: false })).toBe('준비 중');
    expect(hoyolabManagerLabel({ manager_ready: false, manager_visible: false, manager_open: false, manager_loading: false })).toBe('닫힘');
    expect(formatLastCenter(null)).toBe('-');
    const at = new Date(2024, 0, 2, 3, 4, 5).getTime();
    expect(formatLastCenter(at)).toBe(new Date(at).toLocaleTimeString());
  });

  it('reduces section and sync status booleans consistently', () => {
    let status = sectionStatusReducer(INITIAL_SECTION_STATUS, { type: 'begin', message: '중…' });
    expect(status).toEqual({ busy: true, failed: false, message: '중…' });
    status = sectionStatusReducer(status, { type: 'success', message: '완료' });
    expect(status).toEqual({ busy: false, failed: false, message: '완료' });
    status = sectionStatusReducer(status, { type: 'fail', message: '실패' });
    expect(status).toEqual({ busy: false, failed: true, message: '실패' });
    expect(sectionStatusReducer(status, { type: 'setFailed', failed: true })).toBe(status);
    expect(sectionStatusReducer(status, { type: 'reset' })).toBe(INITIAL_SECTION_STATUS);

    let sync = syncReducer(INITIAL_SYNC_UI, { type: 'begin', at: 1000, message: '연결 중' });
    expect(sync).toMatchObject({ busy: true, failed: false, busyAt: 1000, message: '연결 중' });
    sync = syncReducer(sync, { type: 'seconds', seconds: 3 });
    expect(sync.busySeconds).toBe(3);
    expect(syncReducer(sync, { type: 'seconds', seconds: 3 })).toBe(sync);
    sync = syncReducer(sync, { type: 'pending', pending: { direction: 'pull', diff: { changed: 1 } } });
    expect(sync.pending?.direction).toBe('pull');
    sync = syncReducer(sync, { type: 'success', message: '끝' });
    expect(sync).toMatchObject({ busy: false, failed: false, message: '끝', pending: { direction: 'pull' } });
    sync = syncReducer(sync, { type: 'fail', message: '오류' });
    expect(sync).toMatchObject({ busy: false, failed: true, message: '오류' });
    expect(syncReducer(sync, { type: 'setMessage', message: '메시지' }).message).toBe('메시지');
  });

  it('formats diagnostic rows with local timestamps', () => {
    const at = new Date(2024, 0, 2, 3, 4, 5).getTime();
    expect(diagnosticsToText([{ t: at, level: 'INFO', scope: 'engine', message: 'ok' }])).toBe('03:04:05 INFO engine ok');
    expect(diagnosticsToText([])).toBe('');
  });
});

describe('ControlApp render', () => {
  it('keeps capture status before filters and includes all navigation pages', () => {
    const html = renderToStaticMarkup(React.createElement(ControlApp));
    const navLabels = ['시작하기', '미니맵·지도 창', 'HoYoLAB 연동', '마커 표시', '키 설정', '프로필', '고급·문제 해결'];
    for (const label of navLabels) expect(html).toContain(label);
    expect(html).not.toContain('>내 기록<');
    expect(html.indexOf('캡처 상태')).toBeGreaterThan(-1);
    expect(html.indexOf('캡처 상태')).toBeLessThan(html.indexOf('마커 종류 필터'));
    expect(html).toContain('앱 업데이트');
    expect(html).toContain('미니맵 마커');
    expect(html).toContain('HoYoLAB 지도 창');
    expect(html).toContain('마커 위치 자동 보정');
    expect(html).toContain('캡처한 화면에 마커 표시');
    expect(html).toContain('로그 남기기');
    expect(html).toContain('로그 저장 위치 열기');
    expect(html).toContain('aria-label="설정 메뉴"');
    expect(html.match(/class="card is-highlighted"/g)).toHaveLength(1);
  });
});
