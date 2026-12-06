// FixtureGuard: fixture/dry-run 모드에서 원격 쿼리·쓰기·게임 창 캡처 경로가 호출되면
// 반드시 위반을 보고한다(메인은 app.exit(4)). fixture가 아니면 잠금 없이 통과.
import { describe, expect, it } from 'vitest';
import { FixtureGuard } from '../electron/guard';

function makeGuard(fixture: boolean): { guard: FixtureGuard; breaches: string[] } {
  const breaches: string[] = [];
  const guard = new FixtureGuard(fixture, (what) => breaches.push(what));
  return { guard, breaches };
}

describe('FixtureGuard (fixture에서 원격·캡처 경로 하드 잠금)', () => {
  it('fixture 모드: 캡처 경로는 전부 위반으로 기록하고 true를 반환한다', () => {
    const { guard, breaches } = makeGuard(true);
    expect(guard.denyCapture('capture:start(window)')).toBe(true);
    expect(guard.denyCapture('game:window_select')).toBe(true);
    expect(guard.denyCapture('capture:source(window)')).toBe(true);
    expect(breaches).toEqual([
      'capture:capture:start(window)',
      'capture:game:window_select',
      'capture:capture:source(window)',
    ]);
  });

  it('fixture 모드: 원격 브라우저 쿼리/쓰기와 NMH 브리지 연결을 거부한다', () => {
    const { guard, breaches } = makeGuard(true);
    expect(guard.denyRemote('hoyolab.query')).toBe(true);
    expect(guard.denyRemote('hoyolab.write')).toBe(true);
    expect(guard.denyBridge('NMH 연결')).toBe(true);
    expect(breaches.some((b) => b.startsWith('remote:'))).toBe(true);
    expect(breaches.some((b) => b.startsWith('bridge:'))).toBe(true);
  });

  it('일반 모드: 어떤 경로도 잠글 수 없다(위반 콜백 미호출)', () => {
    const { guard, breaches } = makeGuard(false);
    expect(guard.denyCapture('capture:start(window)')).toBe(false);
    expect(guard.denyRemote('hoyolab.query')).toBe(false);
    expect(guard.denyBridge('NMH 연결')).toBe(false);
    expect(breaches.length).toBe(0);
  });

  it('위반 콜백은 잠금용 종료 코드로 이어지는 유일한 창구다(별도 부시 없음)', () => {
    // 서명 확인: onBreach 하나만 있어 규칙 복잡도를 유지하고, fixture 아님 = no-op을 보장.
    let calls = 0;
    const guard = new FixtureGuard(false, () => { calls += 1; });
    void guard.denyRemote('x');
    void guard.denyCapture('y');
    void guard.denyBridge('z');
    expect(calls).toBe(0);
  });
});
