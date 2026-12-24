// CaptureControls 직접 테스트: 캡처 진단 반영(revision gate)과 렌더링/테마 적용.
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/bridge', () => ({ bridge: { invoke: vi.fn(async () => null) } }));

import CaptureControls, { acceptCapture, captureStatusColor } from '../../../src/control/CaptureControls';
import { useApp } from '../../../src/store';
import { emptyCaptureDiagnostics, type CaptureDiagnostics } from '../../../electron/capture/capture-status';
import { colors } from '../../../src/control/model/theme';
import { MS_PER_SECOND } from '../../../src/time';

const readyCapture = (): CaptureDiagnostics => ({
  ...emptyCaptureDiagnostics(),
  revision: 5,
  selection: 'confirmed',
  selected: { pid: 4242, window_id: 'w1', title: '원신' },
  requested: true,
  engineReady: true,
  engineState: 'idle',
  detail: '정상 대기',
  frames: 3,
  lastFrameAt: Date.now() - MS_PER_SECOND,
  width: 1920,
  height: 1080,
  mapOpen: false,
  located: false,
  score: 0.75,
});

beforeEach(() => {
  useApp.setState({
    capture: { ...emptyCaptureDiagnostics() },
    gameWindows: [],
    engine: { state: 'idle', detail: '' },
  });
});

describe('CaptureControls', () => {
  it('accepts diagnostics only when valid and at least as new as the current revision', () => {
    useApp.setState({ capture: { ...readyCapture(), engineState: 'idle' } });
    acceptCapture({ ...readyCapture(), revision: 4, engineState: 'stale' });
    expect(useApp.getState().capture.engineState).toBe('idle');
    acceptCapture({ ...readyCapture(), revision: 5, engineState: 'same' });
    expect(useApp.getState().capture.engineState).toBe('same');
    acceptCapture({ ...readyCapture(), revision: 6, engineState: 'tracking' });
    expect(useApp.getState().capture.engineState).toBe('tracking');
    acceptCapture({ ...readyCapture(), revision: 7, engineReady: undefined as never });
    expect(useApp.getState().capture.engineState).toBe('tracking');
  });

  it('renders capture status, controls and themed colors', () => {
    const html = renderToStaticMarkup(React.createElement(CaptureControls, { release: false }));
    expect(html).toContain('data-capture-status="1"');
    expect(html).toContain('캡처 상태');
    expect(html).not.toContain('data-capture-hint');
    expect(html).not.toContain('아래 목록에서 실제 게임 화면이 있는 창을 선택해야 합니다.');
    expect(html).toContain('아직 선택하지 않았습니다');
    expect(html).toContain('data-capture-action="start"');
    expect(html).toContain('data-capture-action="stop"');
    expect(html).toContain('원신 게임창 선택');
    expect(html).not.toContain('캡처할 게임 창 선택');
    expect(html).not.toContain('data-thumbnail-notice');
    expect(html).not.toContain('5초마다 자동 갱신');
    expect(html).not.toContain('이미지는 파일로 저장하지 않습니다');
    // 상태 자세히 보기에는 이벤트 기록 목록을 표시하지 않는다.
    useApp.setState({ capture: { ...readyCapture(), events: [{ at: 1, text: '게임으로 돌아가야 합니다' }] } });
    const withEvents = renderToStaticMarkup(React.createElement(CaptureControls, { release: false }));
    expect(withEvents).toContain('상태 자세히 보기');
    expect(withEvents).not.toContain('event-list');
    expect(withEvents).not.toContain('게임으로 돌아가야 합니다');
    expect(html).toContain('엔진: starting');
    expect(html).toContain(colors.info);
    expect(html).toContain(colors.brand);
    expect(html).toContain(colors.border);
  });

  it('uses a distinct semantic color for each rough capture status', () => {
    expect(captureStatusColor('stopped')).toBe(colors.textMuted);
    expect(captureStatusColor('running')).toBe(colors.brandDark);
    expect(captureStatusColor('preparing')).toBe(colors.info);
    expect(captureStatusColor('selecting')).toBe(colors.warning);
    expect(captureStatusColor('needs_selection')).toBe(colors.warningDark);
    expect(captureStatusColor('selection_failed')).toBe(colors.danger);
    expect(captureStatusColor('error')).toBe(colors.danger);
    expect(captureStatusColor('test')).toBe(colors.brand);
  });

  it('hides engine diagnostics in release builds', () => {
    const html = renderToStaticMarkup(React.createElement(CaptureControls, { release: true }));
    expect(html).toContain('캡처 상태');
    expect(html).not.toContain('엔진: starting');
  });
});
