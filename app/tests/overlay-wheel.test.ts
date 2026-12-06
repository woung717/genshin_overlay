import {it,expect} from 'vitest';
import {canScrollOverlay} from '../src/overlay/wheel';
import {CHORD_CTRL, CHORD_META, CHORD_SHIFT} from '../electron/click-chord';

it('requires the configured chord plus native armed, rejecting late momentum and extras',()=>{
 const chord={ctrlKey:true,shiftKey:true,altKey:false,metaKey:false};
 expect(canScrollOverlay(true,chord)).toBe(true);
 expect(canScrollOverlay(false,chord)).toBe(false);
 for(const patch of [{ctrlKey:false},{shiftKey:false},{altKey:true},{metaKey:true}])expect(canScrollOverlay(true,{...chord,...patch})).toBe(false);
 // Ctrl 단독 설정이면 Shift가 섞인 휠은 거부하고, Ctrl만 눌린 휠만 허용한다.
 expect(canScrollOverlay(true,chord,CHORD_CTRL)).toBe(false);
 expect(canScrollOverlay(true,{ctrlKey:true,shiftKey:false,altKey:false,metaKey:false},CHORD_CTRL)).toBe(true);
 // Meta 조합 설정.
 const meta={ctrlKey:false,shiftKey:false,altKey:false,metaKey:true};
 expect(canScrollOverlay(true,meta,CHORD_META)).toBe(true);
 expect(canScrollOverlay(true,chord,CHORD_META)).toBe(false);
 // 잘못된 마스크(0 또는 상위 비트)는 거부.
 expect(canScrollOverlay(true,chord,0)).toBe(false);
 expect(canScrollOverlay(true,chord,CHORD_CTRL|16)).toBe(false);
});
