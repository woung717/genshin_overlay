// Drives the real control DOM and IPC against a fake engine. No OS window API or pixels.
import type {BrowserWindow} from 'electron';
import type {EngineMessage} from './protocol';
import fs from 'node:fs';
export async function runCaptureFeedbackSelftest(c:{control:BrowserWindow;overlay:BrowserWindow;inject:(m:EngineMessage)=>void;exit:(code:number)=>void}):Promise<void>{
  const checks:Array<{name:string;pass:boolean}>=[];
  const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));
  const js=(s:string)=>c.control.webContents.executeJavaScript(s,true);
  const check=(name:string,pass:boolean)=>{checks.push({name,pass});if(!pass)throw new Error(name);};
  const until=async(s:string)=>{for(let i=0;i<80;i++){if(await js(s).catch(()=>false))return true;await sleep(50);}return false;};
  const status=(state:string,detail:string,extra:Record<string,unknown>={})=>c.inject({v:2,type:'engine.status',seq:1,state,detail,fps:15,...extra} as EngineMessage);
  const win=(reason:string|null,active=true,visible=true)=>c.inject({v:2,type:'engine.game_window',seq:2,window_id:'diagnostic-fixture',pid:4242,window_title:'합성 게임 창',content_rect:{x:0,y:0,width:1280,height:720},scale_x:1,scale_y:1,coordinate_space:'dip',rect_kind:'client',ok:reason===null,active,visible,minimized:false,reason} as EngineMessage);
  try{
    check('settings UI loaded',await until("!!document.querySelector('[data-capture-status]')"));
    await js("window.genshinOverlay.invoke('capture:stop')");
    c.inject({v:2,type:'engine.hello',seq:0,engine:'fake',python:'fake',cv2:'fake',numpy:'fake'} as EngineMessage);status('idle','configured');
    c.inject({v:2,type:'engine.game_windows',seq:0,windows:[{pid:4242,window_id:'diagnostic-fixture',title:'합성 게임 창',process_name:'fixture',visible:true,minimized:false,active:true,content_rect:{x:0,y:0,width:1280,height:720}}]});
    check('window choice appears via live event',await until("!!document.querySelector('[data-capture-window=\"diagnostic-fixture\"]')"));
    check('window thumbnail renders a synthetic image',await until("!!document.querySelector('[data-window-thumbnail]')?.complete && document.querySelector('[data-window-thumbnail]').naturalWidth>0"));
    const previewAt=await js("document.querySelector('[data-thumbnail-timestamp]').textContent");
    await sleep(5500);
    check('window thumbnail refreshes after five seconds',await until("document.querySelector('[data-thumbnail-timestamp]').textContent !== "+JSON.stringify(previewAt)));
    await js("document.querySelector('[data-capture-window=\"diagnostic-fixture\"]').click()");
    check('selection is visibly confirmed',await until("document.querySelector('[data-selected-window]').textContent.includes('선택 완료') && document.querySelector('[data-capture-window]').getAttribute('aria-pressed')==='true'"));
    await js("document.querySelector('[data-capture-action=start]').click()");
    check('start request shows pending instead of false success',await until("document.querySelector('[data-capture-summary]').textContent.includes('첫 프레임 대기') && document.querySelector('[data-capture-action-result]').textContent.includes('요청 접수')"));
    win('inactive',false);status('idle','inactive');
    check('foreground suspension reason visible',await until("document.querySelector('[data-capture-summary]').textContent.includes('게임으로 돌아가세요')"));
    win('not_visible',false,false);status('idle','not_visible');
    check('offscreen window reason visible',await until("document.querySelector('[data-capture-summary]').textContent.includes('화면에 보이지 않음')"));
    win('window_lost',false,false);status('idle','window_lost');
    check('lost window asks for reselection',await until("document.querySelector('[data-capture-hint]').textContent.includes('다시 선택')"));
    win('screen_recording_permission_required');status('idle','screen_recording_permission_required');
    check('permission instructions visible',await until("document.querySelector('[data-capture-summary]').textContent.includes('권한 필요')"));
    win(null);status('idle','지도 닫힘',{frame_count:25,last_frame_at:Date.now(),frame_width:1280,frame_height:720,detection_score:0.31});
    check('frame proof and detection wait visible',await until("document.querySelector('[data-capture-running]').textContent.includes('25프레임') && document.querySelector('[data-capture-running]').textContent.includes('1280 × 720') && document.querySelector('[data-capture-summary]').textContent.includes('큰 지도 인식 대기')"));
    c.inject({v:2,type:'engine.detection',seq:3,map_open:true,method:'template_anchors',score:.9,open_frames:4,close_frames:0,masked_regions:[]});
    check('map UI detection distinct from location',await until("document.querySelector('[data-capture-summary]').textContent.includes('위치 / 층 확인 중')"));
    await js("document.querySelector('[data-capture-action=test]').click()");
    let banner=false;for(let i=0;i<40;i++){banner=await c.overlay.webContents.executeJavaScript("!!document.querySelector('[data-overlay-test]')",true);if(banner)break;await sleep(50);}
    check('test button produces actual overlay DOM banner',banner);
    check('test is explicitly separate from map recognition',await until("document.querySelector('[data-capture-summary]').textContent.includes('표시 테스트 중')"));
    await sleep(5200);
    check('test banner expires automatically',!(await c.overlay.webContents.executeJavaScript("!!document.querySelector('[data-overlay-test]')",true)));
    await js("document.querySelector('[data-capture-action=stop]').click()");
    check('stop result and disabled start/stop state are visible',await until("document.querySelector('[data-capture-running]').textContent.includes('캡처 중지') && document.querySelector('[data-capture-action=stop]').disabled && document.querySelector('[data-capture-action-result]').textContent.includes('완료')"));
    c.inject({v:2,type:'engine.game_windows',seq:10,windows:[{pid:4242,window_id:'diagnostic-error',title:'합성 오류 창',process_name:'fixture',visible:true,minimized:false,content_rect:{x:0,y:0,width:1280,height:720}}]});
    check('native crash has a short actionable thumbnail error',await until("document.querySelector('[data-window-preview-placeholder]')?.textContent.includes('초기화 실패') && !document.querySelector('[data-window-preview-placeholder]').textContent.includes('Command failed')"));
    check('error thumbnail does not overflow into window identity',await js("(()=>{const p=document.querySelector('[data-window-preview-placeholder]');const row=document.querySelector('[data-capture-window]');return p.scrollWidth<=p.clientWidth && row.scrollWidth<=row.clientWidth;})()"));
    check('original native error remains in expandable diagnostics',await js("[...document.querySelectorAll('details')].some(d=>d.textContent.includes('미리보기 오류 상세') && d.textContent.includes('did_initialize'))"));
  }catch(error){checks.push({name:String(error),pass:false});}
  const ok=checks.every(x=>x.pass);if(process.env.GENSHIN_OVERLAY_SELFTEST_OUT)fs.writeFileSync(process.env.GENSHIN_OVERLAY_SELFTEST_OUT,JSON.stringify({ok,checks},null,2));
  console.log(`CAPTURE_FEEDBACK_${ok?'OK':'FAIL'} checks=${checks.length} failures=${checks.filter(x=>!x.pass).map(x=>x.name).join(',')}`);c.exit(ok?0:5);
}
