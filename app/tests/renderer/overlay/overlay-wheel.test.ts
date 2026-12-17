import {it,expect} from 'vitest';
import {canScrollOverlay} from '../../../src/overlay/wheel';
import {CHORD_ALT, CHORD_CTRL, CHORD_META, CHORD_SHIFT} from '../../../electron/input/click-chord';

it('requires the configured chord plus native armed, tolerating the game-cursor Alt extra',()=>{
 const chord={ctrlKey:false,shiftKey:true,altKey:false,metaKey:false};
 const ctrlShift={ctrlKey:true,shiftKey:true,altKey:false,metaKey:false};
 expect(canScrollOverlay(true,chord)).toBe(true);
 expect(canScrollOverlay(false,chord)).toBe(false);
 for(const patch of [{shiftKey:false},{ctrlKey:true},{metaKey:true}])expect(canScrollOverlay(true,{...chord,...patch})).toBe(false);
 // 게임 내 마우스 커서를 띄우는 Alt가 함께 눌린 휠도 스크롤로 인정한다.
 expect(canScrollOverlay(true,{...chord,altKey:true})).toBe(true);
 // 기본값이 Shift이므로 Ctrl+Shift·Alt 단독 휠은 거부한다.
 expect(canScrollOverlay(true,ctrlShift)).toBe(false);
 expect(canScrollOverlay(true,{ctrlKey:false,shiftKey:false,altKey:true,metaKey:false})).toBe(false);
 // Ctrl 단독 설정이면 Shift가 섞인 휠은 거부하고, Ctrl(+Alt)만 눌린 휠만 허용한다.
 expect(canScrollOverlay(true,ctrlShift,CHORD_CTRL)).toBe(false);
 expect(canScrollOverlay(true,{ctrlKey:true,shiftKey:false,altKey:false,metaKey:false},CHORD_CTRL)).toBe(true);
 expect(canScrollOverlay(true,{ctrlKey:true,shiftKey:false,altKey:true,metaKey:false},CHORD_CTRL)).toBe(true);
 // Meta 조합 설정.
 const meta={ctrlKey:false,shiftKey:false,altKey:false,metaKey:true};
 expect(canScrollOverlay(true,meta,CHORD_META)).toBe(true);
 expect(canScrollOverlay(true,chord,CHORD_META)).toBe(false);
 // 잘못된 마스크(0 또는 상위 비트)는 거부.
 expect(canScrollOverlay(true,chord,0)).toBe(false);
 expect(canScrollOverlay(true,chord,CHORD_CTRL|16)).toBe(false);
 // 조합키 자체에 Alt가 포함된 경우는 정확 일치만 허용.
 const ctrlAlt={ctrlKey:true,shiftKey:false,altKey:true,metaKey:false};
 expect(canScrollOverlay(true,ctrlAlt,CHORD_CTRL|CHORD_ALT)).toBe(true);
 expect(canScrollOverlay(true,{...ctrlAlt,shiftKey:true},CHORD_CTRL|CHORD_ALT)).toBe(false);
});
