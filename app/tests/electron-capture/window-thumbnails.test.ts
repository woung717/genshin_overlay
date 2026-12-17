import {it,expect,vi} from 'vitest';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {WindowThumbnails,type PreviewWindow,type ThumbnailImage,type WindowThumbnail} from '../../electron/capture/window-thumbnails';
import WindowPreview from '../../src/control/WindowPreview.tsx';

const START_NOW_MS = 1000;
interface ThumbnailSource { id: string; thumbnail: ThumbnailImage }
function setup(){
 let now=1000,allowed=true,permission=true;
 const image:ThumbnailImage={isEmpty:()=>false,getSize:()=>({width:1920,height:1080}),resize:vi.fn(()=>image),toJPEG:()=>Buffer.from('synthetic-jpeg')};
 const sources=vi.fn(():Promise<ThumbnailSource[]>=>Promise.resolve([{id:'window:101:0',thumbnail:image},{id:'window:102:0',thumbnail:image},{id:'screen:101:0',thumbnail:image}]));
 const service=new WindowThumbnails({sources,permission:()=>permission,allowed:()=>allowed,now:()=>now});
 const windows=[{pid:20,window_id:'101',visible:true,minimized:false}];
 return {service,sources,image,windows,setNow:(v:number)=>now=v,setAllowed:(v:boolean)=>allowed=v,setPermission:(v:boolean)=>permission=v};
}
it('uses exact window ID only, scales within 320x180 and caches until 5 seconds',async()=>{
 const h=setup();const a=await h.service.get(h.windows);
 expect(a[0].image).toMatch(/^data:image\/jpeg;base64,/);expect(a[0].capturedAt).toBe(1000);
 expect(h.image.resize).toHaveBeenCalledWith({width:320,height:180,quality:'good'});
 h.setNow(5999);expect((await h.service.get(h.windows))[0].capturedAt).toBe(1000);expect(h.sources).toHaveBeenCalledTimes(1);
 h.setNow(6000);expect((await h.service.get(h.windows))[0].capturedAt).toBe(6000);expect(h.sources).toHaveBeenCalledTimes(2);
 const other=await h.service.get([{...h.windows[0],window_id:'103'}]);expect(other[0].image).toBeNull();
});
it('never calls capture for fixture/hidden settings, denied permission or minimized windows',async()=>{
 const h=setup();h.setAllowed(false);await h.service.get(h.windows);expect(h.sources).not.toHaveBeenCalled();
 h.setAllowed(true);h.setPermission(false);expect((await h.service.get(h.windows))[0].reason).toContain('권한');expect(h.sources).not.toHaveBeenCalled();
 h.setPermission(true);h.service.clear();await h.service.get([{...h.windows[0],minimized:true}]);expect(h.sources).not.toHaveBeenCalled();

});
it('does not return another window thumbnail even when there is only one source',async()=>{
 const h=setup();h.sources.mockResolvedValue([{id:'window:999:0',thumbnail:h.image}]);
 expect((await h.service.get(h.windows))[0].image).toBeNull();
});
it('normalizes native handles and refreshes changed PID/window identities immediately',async()=>{
 const h=setup();expect((await h.service.get([{...h.windows[0],window_id:'0x65'}]))[0].image).not.toBeNull();
 await h.service.get([{...h.windows[0],pid:99}]);expect(h.sources).toHaveBeenCalledTimes(2);
});
it('coalesces concurrent calls and discards a capture invalidated by closing settings',async()=>{
 const h=setup();let finish:((sources:ThumbnailSource[])=>void)|undefined;h.sources.mockImplementation(()=>new Promise<ThumbnailSource[]>(resolve=>{finish=resolve;}));
 const resolveCapture=(rows:ThumbnailSource[])=>{const resolve=finish;if(!resolve)throw new Error('thumbnail source resolver missing');resolve(rows);};
 const first=h.service.get(h.windows),second=h.service.get(h.windows);expect(h.sources).toHaveBeenCalledTimes(1);
 resolveCapture([{id:'window:101:0',thumbnail:h.image}]);await Promise.all([first,second]);expect(h.sources).toHaveBeenCalledTimes(1);
 h.setNow(6000);const closing=h.service.get(h.windows);h.service.clear();h.setAllowed(false);resolveCapture([{id:'window:101:0',thumbnail:h.image}]);expect(await closing).toEqual([]);
});
it('shows preview time, stale status and unavailable reason in real row markup',()=>{
 const html=renderToStaticMarkup(React.createElement(WindowPreview,{enabled:true,now:20000,preview:{pid:20,window_id:'101',image:'data:image/jpeg;base64,c3ludGhldGlj',capturedAt:1000,reason:null}}));
 expect(html).toContain('data-window-thumbnail');expect(html).toContain('19초 전');
 const missing=renderToStaticMarkup(React.createElement(WindowPreview,{enabled:true,now:20000,preview:{pid:20,window_id:'101',image:null,capturedAt:0,reason:'최소화된 창'}}));expect(missing).toContain('최소화된 창');expect(missing).not.toContain('<img');
});
it('tries the actual thumbnail backend even if OS metadata calls the window offscreen',async()=>{
 const h=setup();const rows=await h.service.get([{...h.windows[0],visible:false}]);
 expect(h.sources).toHaveBeenCalledTimes(1);
 expect(rows[0].image).not.toBeNull();
});
it('uses an exact-ID native capture backend independently of Electron source enumeration',async()=>{
 const direct=vi.fn((windows:PreviewWindow[])=>Promise.resolve(windows.map((w):WindowThumbnail=>({pid:w.pid,window_id:w.window_id??'',image:'data:image/jpeg;base64,c3ludGhldGlj',capturedAt:1000,reason:null}))));
 const sources=vi.fn(():Promise<ThumbnailSource[]>=>Promise.resolve([]));
 const service=new WindowThumbnails({sources,direct,allowed:()=>true,permission:()=>true,now:()=>START_NOW_MS});
 const result=await service.get([{pid:20,window_id:'101',visible:false,minimized:false}]);
 expect(direct).toHaveBeenCalledTimes(1);expect(sources).not.toHaveBeenCalled();expect(result[0].image).not.toBeNull();
});
it('keeps the last valid image when Wine later returns a blank frame, with its original timestamp',async()=>{
 let now=1000,blank=false;
 const direct=(windows:PreviewWindow[]):Promise<WindowThumbnail[]>=>Promise.resolve(windows.map(w=>({pid:w.pid,window_id:w.window_id??'',image:blank?null:'data:image/jpeg;base64,c3ludGhldGlj',capturedAt:blank?0:now,reason:blank?'단색 프레임':null,detail:blank?'blank_frame':undefined})));
 const service=new WindowThumbnails({sources:()=>Promise.resolve<ThumbnailSource[]>([]),direct,allowed:()=>true,permission:()=>true,now:()=>now});
 const windows=[{pid:20,window_id:'101',visible:true,minimized:false}];await service.get(windows);
 now=7000;blank=true;const held=await service.get(windows);
 expect(held[0].image).not.toBeNull();expect(held[0].capturedAt).toBe(1000);expect(held[0].stale).toBe(true);
 service.clear();expect((await service.get(windows))[0].image).toBeNull();
});
it('serves an existing engine frame without starting a second native screenshot request',()=>{
 const h=setup();h.service.seed({pid:20,window_id:'101',image:'data:image/jpeg;base64,c3ludGhldGlj',capturedAt:123,reason:null,backend:'게임 캡처 프레임'});
 expect(h.service.peek(h.windows)[0].capturedAt).toBe(123);expect(h.sources).not.toHaveBeenCalled();
 h.service.clear();expect(h.service.peek(h.windows)[0].image).toBeNull();
});
it('returns the last engine frame immediately for an inactive game without recapturing its blank surface',async()=>{
 const h=setup();h.service.seed({pid:20,window_id:'101',image:'data:image/jpeg;base64,c3ludGhldGlj',capturedAt:123,reason:null});h.service.clear(true);
 const rows=await h.service.get([{...h.windows[0],visible:false,active:false}]);
 expect(rows[0].image).not.toBeNull();expect(rows[0].stale).toBe(true);expect(h.sources).not.toHaveBeenCalled();
});
