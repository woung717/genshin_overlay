// 클릭 라우팅 정책. overlay-smoke의 input-policy.test.cjs 규칙을 그대로 이식하고,
// drag lifecycle·Alt 투과·토큰 유실 복구를 상세히 검증한다.
import { describe, expect, it } from 'vitest';
import { shouldReceiveMouse, isOverlayChord, isMinimapChord, shouldHideForGamePress } from '../electron/input-policy';

const decide = (o: Partial<Parameters<typeof shouldReceiveMouse>[0]> = {}) =>
  shouldReceiveMouse({
    state: 0,
    overTarget: true,
    visible: true,
    healthy: true,
    wasReceiving: false,
    ...o,
  });

it('hides on the first game press without waiting for motion, but preserves overlay clicks and button holds',()=>{
 expect(shouldHideForGamePress(0,16,true,false)).toBe(true);
 expect(shouldHideForGamePress(4,20,true,false)).toBe(true);
 expect(shouldHideForGamePress(3,19,true,true)).toBe(false);
 expect(shouldHideForGamePress(16,16,true,false)).toBe(false);
 expect(shouldHideForGamePress(0,16,false,false)).toBe(false);
});

describe('input policy', () => {
  it('Ctrl+Shift 위에서 마커/컨트롤 영역만 수신; 빈 공간·Alt는 통과', () => {
    for (let state = 0; state < 16; state++) {
      expect(decide({ state })).toBe(state === 3);
    }
    expect(decide({ state: 3, overTarget: false })).toBe(false); // 빈 공간 통과
  });

  it('숨김 오버레이/모디파이어 토큰 유실 시 통과로 복구', () => {
    expect(decide({ state: 3, visible: false })).toBe(false);
    expect(decide({ state: 3, healthy: false })).toBe(false);
  });

  it('게임 드래그 중 라우팅을 바꾸지 않는다(마우스 버튼 16/32은 토큰으로만 복구)', () => {
    expect(decide({ state: 3 | 16 })).toBe(false);
    expect(decide({ state: 3 | 32 })).toBe(false);
    expect(decide({ state: 3 | 16, wasReceiving: true })).toBe(true); // 오버레이 클릭 유지
    expect(decide({ state: 16, wasReceiving: true })).toBe(true); // 릴리스 시에도 같은 앱으로 라우팅 유지
    expect(decide({ state: 0, wasReceiving: true })).toBe(false); // 종료 후 통과 복구
  });

  it('Ctrl+Shift 조합은 우클릭도 수신 대상이다(마커 즐겨찾기 우클릭)', () => {
    expect(decide({ state: 3 })).toBe(true);
  });

  it('isOverlayChord는 Meta/Alt 조합 혼동을 배제한다(mac Control-click 구분)', () => {
    expect(isOverlayChord(3)).toBe(true);
    expect(isOverlayChord(4)).toBe(false); // Alt
    expect(isOverlayChord(8)).toBe(false); // Command
    expect(isOverlayChord(11)).toBe(false); // Ctrl+Shift plus Command
  });

  it('설정한 클릭 조합키만 정확히 일치할 때 수신한다', () => {
    expect(decide({state: 1, chordMask: 1})).toBe(true); // Ctrl 단독 설정
    expect(decide({state: 3, chordMask: 1})).toBe(false); // 여분 Shift 불일치
    expect(decide({state: 2, chordMask: 2})).toBe(true); // Shift 단독 설정
    expect(decide({state: 2, chordMask: 1})).toBe(false);
    expect(decide({state: 9, chordMask: 9})).toBe(true); // Ctrl+Meta
    expect(decide({state: 1, chordMask: 9})).toBe(false);
  });
});

it('uses Ctrl+Shift and passes through ordinary, Alt and Alt+Shift clicks',()=>{
 expect(isOverlayChord(3)).toBe(true);
 for(const state of [0,1,2,4,6,3|4,3|8])expect(isOverlayChord(state)).toBe(false);
});


describe('minimap marker input', () => {
  it('미니맵은 Command(+게임 커서용 Alt)만으로 수신하고 Ctrl/Shift 조합과 분리한다', () => {
    expect(isMinimapChord(8)).toBe(true);
    expect(isMinimapChord(8 | 4)).toBe(true);
    expect(isMinimapChord(8 | 1)).toBe(false);
    expect(isMinimapChord(3)).toBe(false);
    expect(decide({ state: 8, minimap: true })).toBe(true);
    expect(decide({ state: 8 | 4, minimap: true })).toBe(true);
    expect(decide({ state: 3, minimap: true })).toBe(false);
    expect(decide({ state: 8, minimap: false })).toBe(false);
    expect(decide({ state: 8, minimap: true, overTarget: false })).toBe(false);
  });
});
