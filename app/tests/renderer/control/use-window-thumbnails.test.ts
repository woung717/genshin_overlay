// useWindowThumbnails 직접 테스트: 순수 썸네일 선택/서명/안내 계산과 초기 상태.
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { WindowThumbnail } from '../../../electron/capture/window-thumbnails';
import type { GameWindowEntry } from '../../../src/store';

vi.mock('../../../src/bridge', () => ({ bridge: { invoke: vi.fn(async () => null) } }));

import {
  selectThumbnails, thumbnailErrorMessage, thumbnailKey, thumbnailNotice,
  useWindowThumbnails, windowsSignature,
} from '../../../src/control/hooks/useWindowThumbnails';

const row = (pid: number, window_id: string, backend?: string): WindowThumbnail => ({
  pid, window_id, image: null, capturedAt: 0, reason: null, backend,
});
const win = (over: Partial<GameWindowEntry> = {}): GameWindowEntry => ({
  title: '원신', process_name: 'Genshin.exe', pid: 20, window_id: '101',
  visible: true, minimized: false, content_rect: null, ...over,
});

function Probe({ windows, enabled }: { windows: GameWindowEntry[]; enabled: boolean }): React.ReactElement {
  const result = useWindowThumbnails(windows, enabled);
  return React.createElement('span', null, JSON.stringify({ images: result.images, notice: result.notice }));
}

describe('window thumbnail helpers', () => {
  it('builds exact window keys and includes missing ids distinctly', () => {
    expect(thumbnailKey(20, '101')).toBe('20:101');
    expect(thumbnailKey(20)).toBe('20:');
    expect(thumbnailKey(20, '0x65')).not.toBe(thumbnailKey(20, '101'));
  });

  it('signatures ignore labels but change with identity/visibility/minimized', () => {
    const a = win({ title: 'A' });
    const b = win({ title: 'B' });
    expect(windowsSignature([a])).toBe(windowsSignature([b]));
    expect(windowsSignature([a])).not.toBe(windowsSignature([win({ pid: 21 })]));
    expect(windowsSignature([a])).not.toBe(windowsSignature([win({ visible: false })]));
    expect(windowsSignature([a])).not.toBe(windowsSignature([win({ minimized: true })]));
  });

  it('selects only requested thumbnail ids', () => {
    const ids = new Set([thumbnailKey(20, '101'), thumbnailKey(21)]);
    const rows = [row(20, '101'), row(20, '999'), row(21, ''), row(22, '')];
    const selected = selectThumbnails(rows, ids);
    expect(Object.keys(selected).sort((a, b) => a.localeCompare(b))).toEqual(['20:101', '21:']);
    expect(selected['20:101'].pid).toBe(20);
    expect(selected['21:'].window_id).toBe('');
  });

  it('formats notice with backend prefix and error messages safely', () => {
    expect(thumbnailNotice([row(20, '101')])).toBe('5초마다 자동 갱신 · 이미지는 파일로 저장하지 않습니다');
    expect(thumbnailNotice([row(20, '101'), row(20, '102', '게임 캡처 프레임')]))
      .toBe('게임 캡처 프레임 · 5초마다 자동 갱신 · 이미지는 파일로 저장하지 않습니다');
    expect(thumbnailErrorMessage(new Error('권한 없음'))).toBe('권한 없음');
    expect(thumbnailErrorMessage('문자열 오류')).toBe('문자열 오류');
  });

  it('starts with empty images and a preparing notice', () => {
    const html = renderToStaticMarkup(React.createElement(Probe, { windows: [win()], enabled: true }));
    expect(html).toContain('&quot;images&quot;:{}');
    expect(html).toContain('미리보기 준비 중');
  });
});
