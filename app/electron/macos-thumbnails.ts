import {execFile} from 'node:child_process';
import path from 'node:path';
import type {PreviewWindow,WindowThumbnail} from './window-thumbnails';
type Run=(file:string,input:string,signal?:AbortSignal)=>Promise<string>;
const runNative:Run=(file,input,signal)=>new Promise((resolve,reject)=>{
  const child=execFile(file,['--thumbnails'],{encoding:'utf8',timeout:15000,maxBuffer:32*1024*1024,killSignal:'SIGKILL',signal},(error,stdout)=>error?reject(error):resolve(stdout));
  child.stdin?.on('error',()=>{});child.stdin?.end(input+'\n');
});
export function thumbnailError(error:unknown):{reason:string;detail:string} {
  const detail=(error instanceof Error?error.message:String(error)).slice(0,4000);
  const reason=/CGS_REQUIRE_INIT|did_initialize/.test(detail)?'캡처 도구의 그래픽 초기화 실패 (CGS_REQUIRE_INIT)':
    /screen_recording_permission_required/.test(detail)?'화면 기록 권한이 필요합니다. 앱 권한을 허용한 뒤 재시작하세요':
    /window_not_shareable/.test(detail)?'macOS 공유 가능 창 목록에도 이 창 ID가 없습니다':
    /blank_frame/.test(detail)?'단색 프레임 · 게임이 활성일 때 다시 갱신합니다':
    /window_pid_changed/.test(detail)?'창 소유 프로세스가 바뀌었습니다. 창을 다시 선택하세요':
    /windowserver_context_unavailable/.test(detail)?'macOS 그래픽 연결을 초기화하지 못했습니다':
    /Command failed|killed|SIGABRT|SIGKILL|ENOENT/.test(detail)?'macOS 캡처 도구 실행 실패 · 아래 오류 상세를 확인하세요':detail.slice(0,180);
  return {reason,detail};
}
export async function captureMacThumbnails(nativeDir:string,windows:PreviewWindow[],options:{fixture?:boolean;signal?:AbortSignal;run?:Run}={}):Promise<WindowThumbnail[]>{
  const targets=windows.filter(w=>w.window_id&&!w.minimized).slice(0,100);
  const fail=(error:unknown)=>targets.map(w=>({pid:w.pid,window_id:w.window_id!,image:null,capturedAt:0,...thumbnailError(error),backend:'macOS 직접 캡처'}));
  if(options.fixture || process.env.GENSHIN_OVERLAY_GUARD_NOCAPTURE==='1')return fail('fixture 가드: 실제 창 캡처 금지');
  try{
    const raw=await (options.run??runNative)(path.join(nativeDir,'capture-macos'),JSON.stringify({windows:targets.map(w=>({window_id:w.window_id,pid:w.pid}))}),options.signal);
    const response=JSON.parse(raw);
    if(!response || response.ok!==true || !Array.isArray(response.windows))return fail(String(response?.error??'macOS 캡처 응답 오류').slice(0,1000));
    return targets.map(w=>{
      const row=response.windows.find((r:unknown)=>r&&typeof r==='object'&&(r as any).pid===w.pid&&(r as any).window_id===w.window_id);
      const valid=row && typeof row.image==='string' && row.image.length<=270000 && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(row.image) && Number.isFinite(row.capturedAt) && row.capturedAt>0;
      return {backend:'macOS 직접 캡처',pid:w.pid,window_id:w.window_id!,image:valid?row.image:null,capturedAt:valid?row.capturedAt:0,...(valid?{reason:null}:thumbnailError(row?.reason??'macOS 직접 캡처 결과가 없습니다'))};
    });
  }catch(error){return fail(error);}
}
