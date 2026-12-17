// 클릭 라우팅 정책. overlay-smoke의 input-policy.test.cjs 규칙을 그대로 이식하고,
// drag lifecycle·Alt 투과·토큰 유실 복구를 상세히 검증한다.
import { describe, expect, it } from 'vitest';
import { shouldReceiveMouse, isOverlayChord, shouldHideForGamePress } from '../../electron/input/input-policy';
import { CHORD_ALT, CHORD_CTRL, CHORD_SHIFT } from '../../electron/input/click-chord';

const EMPTY_OVERRIDES: Partial<Parameters<typeof shouldReceiveMouse>[0]> = {};

function decide(overrides: Partial<Parameters<typeof shouldReceiveMouse>[0]> = EMPTY_OVERRIDES): boolean {
  const input = {
    state: 0,
    overTarget: true,
    visible: true,
    healthy: true,
    wasReceiving: false,
    ...overrides,
  };
  return shouldReceiveMouse(input);
}

it('hides on the first game press without waiting for motion, but preserves overlay clicks and button holds',()=>{
 expect(shouldHideForGamePress(0,16,true,false)).toBe(true);
 expect(shouldHideForGamePress(4,20,true,false)).toBe(true);
 expect(shouldHideForGamePress(3,19,true,true)).toBe(false);
 expect(shouldHideForGamePress(16,16,true,false)).toBe(false);
 expect(shouldHideForGamePress(0,16,false,false)).toBe(false);
});

describe('input policy', () => {
  it('Shift 위에서 마커/컨트롤 영역만 수신; 빈 공간은 통과, Alt 여분은 허용', () => {
    for (let state = 0; state < 16; state++) {
      // 2=Shift, 6=Shift+Alt(게임 마우스 커서용 Alt 여분)
      expect(decide({ state })).toBe(state === 2 || state === 6);
    }
    expect(decide({ state: 2, overTarget: false })).toBe(false); // 빈 공간 통과
  });

  it('숨김 오버레이/모디파이어 토큰 유실 시 통과로 복구', () => {
    expect(decide({ state: 2, visible: false })).toBe(false);
    expect(decide({ state: 2, healthy: false })).toBe(false);
  });

  it('게임 드래그 중 라우팅을 바꾸지 않는다(마우스 버튼 16/32은 토큰으로만 복구)', () => {
    expect(decide({ state: 2 | 16 })).toBe(false);
    expect(decide({ state: 2 | 32 })).toBe(false);
    expect(decide({ state: 2 | 16, wasReceiving: true })).toBe(true); // 오버레이 클릭 유지
    expect(decide({ state: 16, wasReceiving: true })).toBe(true); // 릴리스 시에도 같은 앱으로 라우팅 유지
    expect(decide({ state: 0, wasReceiving: true })).toBe(false); // 종료 후 통과 복구
  });

  it('Shift 조합은 우클릭도 수신 대상이다(마커 즐겨찾기 우클릭)', () => {
    expect(decide({ state: 2 })).toBe(true);
  });

  it('isOverlayChord는 Meta 조합 혼동을 배제한다(mac Control-click 구분)', () => {
    expect(isOverlayChord(2)).toBe(true);
    expect(isOverlayChord(6)).toBe(true); // Shift + 게임 커서용 Alt
    expect(isOverlayChord(3)).toBe(false); // Ctrl+Shift
    expect(isOverlayChord(4)).toBe(false); // Alt 단독
    expect(isOverlayChord(8)).toBe(false); // Command
    expect(isOverlayChord(11)).toBe(false); // Ctrl+Shift plus Command
  });

  it('설정한 클릭 조합키만 정확히 일치할 때 수신한다', () => {
    expect(decide({ state: 1, chordMask: 1 })).toBe(true); // Ctrl 단독 설정
    expect(decide({ state: 3, chordMask: 1 })).toBe(false); // 여분 Shift 불일치
    expect(decide({ state: 2, chordMask: 2 })).toBe(true); // Shift 단독 설정
    expect(decide({ state: 2, chordMask: 1 })).toBe(false);
    expect(decide({ state: 9, chordMask: 9 })).toBe(true); // Ctrl+Meta
    expect(decide({ state: 1, chordMask: 9 })).toBe(false);
  });

  it('미니맵 모드에서는 Alt 단독·Command/Windows 단독도 수신한다', () => {
    expect(decide({ state: CHORD_ALT, minimap: true })).toBe(true);
    expect(decide({ state: CHORD_ALT, minimap: false })).toBe(false); // 큰 지도는 Alt 단독 통과
    expect(decide({ state: CHORD_ALT | CHORD_CTRL, minimap: true })).toBe(false); // Alt+Ctrl은 불일치
    expect(decide({ state: CHORD_ALT, minimap: true, overTarget: false })).toBe(false); // 빈 공간 통과
    expect(decide({ state: CHORD_ALT, minimap: true, healthy: false })).toBe(false);
    // macOS/Wine 기존 조작 호환: Command/Windows 단독(커서용 Alt 함께 허용).
    expect(decide({ state: 8, minimap: true })).toBe(true);
    expect(decide({ state: 8 | CHORD_ALT, minimap: true })).toBe(true);
    expect(decide({ state: 8 | 1, minimap: true })).toBe(false); // Ctrl/Shift 섞이면 불일치
    expect(decide({ state: 8, minimap: false })).toBe(false);
    // 기본 조합키(Shift)는 미니맵에서도 계속 유효하다.
    expect(decide({ state: CHORD_SHIFT, minimap: true })).toBe(true);
  });
});

it('uses Shift; ordinary, Alt-only, Ctrl+Shift and Meta clicks still pass through',()=>{
 expect(isOverlayChord(2)).toBe(true);
 expect(isOverlayChord(2|4)).toBe(true); // 게임 커서용 Alt 여분 허용
 for(const state of [0,1,3,4,7,2|8])expect(isOverlayChord(state)).toBe(false);
});
