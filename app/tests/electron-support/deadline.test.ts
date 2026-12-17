// IPC 핸들러 경성 마감: 내부 promise가 끝나지 않아도 렌더러가 영원히 기다리지 않게 한다.
import { describe, expect, it, vi } from 'vitest';
import { withDeadline } from '../../electron/support/deadline';

describe('withDeadline', () => {
  it('제한 안에 끝나면 run()의 결과를 그대로 돌려준다', async () => {
    const result = await withDeadline(1000, '라벨', async () => ({ ok: true, value: 7 }));
    expect(result).toEqual({ ok: true, value: 7 });
  });

  it('run()이 reject하면 오류 객체로 바꾼다', async () => {
    const result = await withDeadline(1000, '라벨', async () => { throw new Error('boom'); });
    expect((result as { error: string }).error).toContain('boom');
  });

  it('run()이 settle하지 않으면 마감에 사용자 안내 오류를 돌려준다', async () => {
    vi.useFakeTimers();
    try {
      const promise = withDeadline(20000, '원격 상태 읽기', () => new Promise<never>(() => undefined));
      await vi.advanceTimersByTimeAsync(20000);
      const result = (await promise) as { error: string };
      expect(result.error).toContain('원격 상태 읽기');
      expect(result.error).toContain('20초');
      expect(result.error).toContain('진단 로그');
    } finally { vi.useRealTimers(); }
  });

  it('마감에 onDeadline 콜백을 부른다', async () => {
    vi.useFakeTimers();
    try {
      const calls: number[] = [];
      const promise = withDeadline(5000, '라벨', () => new Promise<never>(() => undefined), (ms) => calls.push(ms));
      await vi.advanceTimersByTimeAsync(5000);
      await promise;
      expect(calls).toEqual([5000]);
    } finally { vi.useRealTimers(); }
  });

  it('마감이 먼저 지나면 이후 도착한 run() 결과로 바뀌지 않는다', async () => {
    vi.useFakeTimers();
    try {
      const promise = withDeadline(10000, 'x', () => new Promise<{ ok: boolean }>((r) => { setTimeout(() => r({ ok: true }), 90000); }));
      await vi.advanceTimersByTimeAsync(10000);
      const first = (await promise) as { error: string };
      expect(first.error).toContain('x');
      await vi.advanceTimersByTimeAsync(90000);
      const again = (await promise) as { error: string };
      expect(again.error).toContain('x'); // 이미 settle한 값이 그대로다
    } finally { vi.useRealTimers(); }
  });
});
