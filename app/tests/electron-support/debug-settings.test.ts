// 디버그 설정 IPC 입력 검증: 명시적인 boolean만 설정 변경으로 인정한다.
import { describe, expect, it } from 'vitest';
import { parseCaptureOverlayPayload } from '../../electron/support/debug-settings';

describe('capture overlay debug setting', () => {
  it('accepts explicit booleans only', () => {
    expect(parseCaptureOverlayPayload({ enabled: true })).toBe(true);
    expect(parseCaptureOverlayPayload({ enabled: false })).toBe(false);
    expect(parseCaptureOverlayPayload({ enabled: 'true' })).toBeNull();
    expect(parseCaptureOverlayPayload({ enabled: 1 })).toBeNull();
  });

  it('treats missing or malformed payloads as a read', () => {
    expect(parseCaptureOverlayPayload(undefined)).toBeNull();
    expect(parseCaptureOverlayPayload(null)).toBeNull();
    expect(parseCaptureOverlayPayload({})).toBeNull();
    expect(parseCaptureOverlayPayload('enabled')).toBeNull();
  });
});
