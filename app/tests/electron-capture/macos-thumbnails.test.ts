import {afterEach,it,expect,vi} from 'vitest';
import path from 'node:path';
import {captureMacThumbnails} from '../../electron/capture/macos-thumbnails';
const windows=[{pid:20,window_id:'101',visible:false,minimized:false}];
const OTHER_IMAGE_URL = 'https://other/image';
afterEach(()=>vi.unstubAllEnvs());
it('passes native window ID and PID directly, including offscreen candidates',async()=>{
 vi.stubEnv('GENSHIN_OVERLAY_GUARD_NOCAPTURE','0');
 const run=vi.fn(()=>Promise.resolve(JSON.stringify({ok:true,windows:[{pid:20,window_id:'101',image:'data:image/jpeg;base64,c3ludGhldGlj',capturedAt:123,reason:null}]})));
 const rows=await captureMacThumbnails('/native',windows,{run});
 expect(run.mock.calls[0][0]).toBe(path.join('/native','capture-macos'));expect(JSON.parse(run.mock.calls[0][1])).toEqual({windows:[{pid:20,window_id:'101'}]});
 expect(rows[0].image).not.toBeNull();
});
it('never accepts an image belonging to a different PID or window',async()=>{
 vi.stubEnv('GENSHIN_OVERLAY_GUARD_NOCAPTURE','0');
 const run=()=>Promise.resolve(JSON.stringify({ok:true,windows:[{pid:999,window_id:'101',image:'data:image/jpeg;base64,c3ludGhldGlj',capturedAt:123}]}));
 expect((await captureMacThumbnails('/native',windows,{run}))[0].image).toBeNull();
});
it('fixture guard prevents launching any helper',async()=>{
 const run=vi.fn();await captureMacThumbnails('/native',windows,{fixture:true,run});expect(run).not.toHaveBeenCalled();
 vi.stubEnv('GENSHIN_OVERLAY_GUARD_NOCAPTURE','1');await captureMacThumbnails('/native',windows,{run});expect(run).not.toHaveBeenCalled();
});
it('exposes real backend failures and rejects oversized/invalid image responses',async()=>{
 vi.stubEnv('GENSHIN_OVERLAY_GUARD_NOCAPTURE','0');
 const failed=await captureMacThumbnails('/native',windows,{run:()=>Promise.resolve(JSON.stringify({ok:false,error:'screen_recording_permission_required'}))});expect(failed[0].reason).toContain('권한');expect(failed[0].detail).toContain('permission');
 const invalid=await captureMacThumbnails('/native',windows,{run:()=>Promise.resolve(JSON.stringify({ok:true,windows:[{pid:20,window_id:'101',image:OTHER_IMAGE_URL,capturedAt:123}]}))});expect(invalid[0].image).toBeNull();
});
it('shows a short CGS initialization failure and retains the original diagnostic separately',async()=>{
 vi.stubEnv('GENSHIN_OVERLAY_GUARD_NOCAPTURE','0');
 const raw='Command failed: /some/long/path/capture-macos --thumbnails Assertion failed: (did_initialize), function CGS_REQUIRE_INIT, file CGInitialization.c, line 44.';
 const rows=await captureMacThumbnails('/native',windows,{run:()=>Promise.reject(new Error(raw))});
 expect(rows[0].reason).toContain('초기화');expect(rows[0].reason).not.toContain('Command failed');expect(rows[0].detail).toContain('CGS_REQUIRE_INIT');
});
