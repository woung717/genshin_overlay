import { describe, expect, it } from 'vitest';
import { planHoverMove, HOVER_MOVE_MIN_INTERVAL_MS } from '../../electron/input/hover-move';

const first = planHoverMove(null, 10.4, 20.6, 1000);
const state = first.state;

describe('합성 호버 이동 계획', () => {
  it('첫 위치는 반올림해 전송한다', () => {
    expect(first.send).toBe(true);
    expect(first.state).toEqual({ x: 10, y: 21, at: 1000 });
  });

  it('같은 위치는 간격이 지나도 보내지 않는다', () => {
    expect(planHoverMove(state, 10.2, 20.7, 2000).send).toBe(false);
    expect(planHoverMove(state, 10.49, 20.51, 2000).send).toBe(false);
  });

  it('최소 간격이 지난 새 위치는 전송한다', () => {
    const next = planHoverMove(state, 30, 40, 1000 + HOVER_MOVE_MIN_INTERVAL_MS);
    expect(next.send).toBe(true);
    expect(next.state).toEqual({ x: 30, y: 40, at: 1000 + HOVER_MOVE_MIN_INTERVAL_MS });
  });

  it('간격 안의 이동은 보내지 않고 이전 상태를 유지한다(다음 tick에 전송)', () => {
    const blocked = planHoverMove(state, 50, 60, 1005);
    expect(blocked.send).toBe(false);
    expect(blocked.state).toBe(state); // 위치를 잃지 않는다
    const later = planHoverMove(blocked.state, 50, 60, 1000 + HOVER_MOVE_MIN_INTERVAL_MS);
    expect(later.send).toBe(true);
    expect(later.state).toEqual({ x: 50, y: 60, at: 1000 + HOVER_MOVE_MIN_INTERVAL_MS });
  });

  it('force는 같은 위치·간격 안이어도 전송한다(수신 시작·마커 갱신)', () => {
    const forced = planHoverMove(state, 10, 21, 1001, true);
    expect(forced.send).toBe(true);
    expect(forced.state).toEqual({ x: 10, y: 21, at: 1001 });
  });

  it('유한하지 않은 좌표는 보내지 않는다', () => {
    expect(planHoverMove(state, Number.NaN, 20, 2000).send).toBe(false);
    expect(planHoverMove(state, 10, Number.POSITIVE_INFINITY, 2000).send).toBe(false);
  });
});
