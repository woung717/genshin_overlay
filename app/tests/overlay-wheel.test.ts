import {it,expect} from 'vitest';
import {canScrollOverlay} from '../src/overlay/wheel';
it('requires current Ctrl+Shift plus native armed, rejecting late momentum and Alt/Command',()=>{
 const chord={ctrlKey:true,shiftKey:true,altKey:false,metaKey:false};
 expect(canScrollOverlay(true,chord)).toBe(true);
 expect(canScrollOverlay(false,chord)).toBe(false);
 for(const patch of [{ctrlKey:false},{shiftKey:false},{altKey:true},{metaKey:true}])expect(canScrollOverlay(true,{...chord,...patch})).toBe(false);
});
