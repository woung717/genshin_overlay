// HoYoLAB 동기화 트랜스포트 타임아웃/오류 헬퍼 직접 단위 테스트.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { callTransportWithTimeout, positivePageMapId } from '../../../electron/hoyolab/hoyolab-sync-transport';

afterEach(() => {
  vi.useRealTimers();
});

describe('callTransportWithTimeout', () => {
  it('returns a resolved transport response', async () => {
    const onFailure = vi.fn();
    await expect(callTransportWithTimeout(async () => ({ ok: true }), 100, onFailure)).resolves.toEqual({
      timeout: false,
      value: { ok: true },
    });
    expect(onFailure).not.toHaveBeenCalled();
  });

  it('captures synchronous throws and async rejections through onFailure', async () => {
    const syncFailure = vi.fn();
    const syncError = new Error('sync boom');
    await expect(callTransportWithTimeout(() => { throw syncError; }, 100, syncFailure)).resolves.toEqual({
      timeout: false,
      value: null,
      error: syncError,
    });
    expect(syncFailure).toHaveBeenCalledWith(syncError);

    const asyncFailure = vi.fn();
    const asyncError = new Error('async boom');
    await expect(callTransportWithTimeout(async () => { throw asyncError; }, 100, asyncFailure)).resolves.toEqual({
      timeout: false,
      value: null,
      error: asyncError,
    });
    expect(asyncFailure).toHaveBeenCalledWith(asyncError);
  });

  it('times out unresolved calls and ignores late settlement', async () => {
    vi.useFakeTimers();
    let settleLate: ((value: { ok: boolean } | null) => void) | null = null;
    const onFailure = vi.fn();
    const pending = new Promise<{ ok: boolean } | null>((resolve) => { settleLate = resolve; });
    const result = callTransportWithTimeout(() => pending, 1000, onFailure);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(result).resolves.toEqual({ timeout: true });
    settleLate?.({ ok: true });
    await Promise.resolve();
    expect(onFailure).not.toHaveBeenCalled();
  });
});

describe('positivePageMapId', () => {
  it('accepts only positive safe integers and rejects other values', () => {
    expect(positivePageMapId(2)).toBe(2);
    expect(positivePageMapId(7)).toBe(7);
    expect(positivePageMapId(0)).toBeNull();
    expect(positivePageMapId(-1)).toBeNull();
    expect(positivePageMapId(1.5)).toBeNull();
    expect(positivePageMapId(Number.NaN)).toBeNull();
    expect(positivePageMapId('2')).toBeNull();
    expect(positivePageMapId(null)).toBeNull();
    expect(positivePageMapId(undefined)).toBeNull();
    expect(positivePageMapId(Number.MAX_SAFE_INTEGER + 1)).toBeNull();
  });
});
