import {execFile} from 'node:child_process';
import path from 'node:path';
import type {PreviewWindow,WindowThumbnail} from './window-thumbnails';
type Run=(file:string,input:string,signal?:AbortSignal)=>Promise<string>;
interface ThumbnailCaptureOptions {fixture?:boolean;signal?:AbortSignal;run?:Run}
interface ThumbnailResponseRow {pid?:unknown;window_id?:unknown;image?:unknown;capturedAt?:unknown;reason?:unknown}
interface ThumbnailResponse {ok?:unknown;error?:unknown;windows?:unknown}
const MAX_BUFFER_BYTES = 33_554_432;
const MAX_DETAIL_CHARS = 4_000;
const MAX_IMAGE_CHARS = 270_000;
const runNative:Run=(file,input,signal)=>new Promise((resolve,reject)=>{
  const child=execFile(file,['--thumbnails'],{encoding:'utf8',timeout:15000,maxBuffer:MAX_BUFFER_BYTES,killSignal:'SIGKILL',signal},(error,stdout)=>error?reject(error):resolve(stdout));
  child.stdin?.on('error',()=>{});child.stdin?.end(input+'\n');
});
export function thumbnailError(error:unknown):{reason:string;detail:string} {
  const detail=(error instanceof Error?error.message:String(error)).slice(0,MAX_DETAIL_CHARS);
  const reason=/CGS_REQUIRE_INIT|did_initialize/.test(detail)?'캡처 도구의 그래픽 초기화 실패 (CGS_REQUIRE_INIT)':
    /screen_recording_permission_required/.test(detail)?'화면 기록 권한이 필요합니다. 앱 권한을 허용한 뒤 재시작해야 합니다':
    /window_not_shareable/.test(detail)?'macOS 공유 가능 창 목록에도 이 창 ID가 없습니다':
    /blank_frame/.test(detail)?'단색 프레임 · 게임이 활성일 때 다시 갱신합니다':
    /window_pid_changed/.test(detail)?'창 소유 프로세스가 바뀌었습니다. 창을 다시 선택해야 합니다':
    /windowserver_context_unavailable/.test(detail)?'macOS 그래픽 연결을 초기화하지 못했습니다':
    /Command failed|killed|SIGABRT|SIGKILL|ENOENT/.test(detail)?'macOS 캡처 도구 실행 실패 · 아래 오류 상세를 확인해야 합니다':detail.slice(0,180);
  return {reason,detail};
}
function isThumbnailResponseRow(value: unknown): value is ThumbnailResponseRow {
  return Boolean(value) && typeof value === 'object';
}
function failedThumbnailRows(targets:PreviewWindow[],error:unknown):WindowThumbnail[]{
  return targets.map(w=>({pid:w.pid,window_id:w.window_id as string,image:null,capturedAt:0,...thumbnailError(error),backend:'macOS 직접 캡처'}));
}
function validThumbnailRow(row:ThumbnailResponseRow|undefined):row is ThumbnailResponseRow & {image:string;capturedAt:number}{
  if(!row)return false;
  if(typeof row.image!=='string'||row.image.length>MAX_IMAGE_CHARS)return false;
  if(!/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(row.image))return false;
  return typeof row.capturedAt==='number'&&Number.isFinite(row.capturedAt)&&row.capturedAt>0;
}
function mapThumbnailRows(targets:PreviewWindow[],rows:ThumbnailResponseRow[]):WindowThumbnail[]{
  return targets.map(w=>{
    const row=rows.find(r=>r.pid===w.pid&&r.window_id===w.window_id);
    if(validThumbnailRow(row))return {backend:'macOS 직접 캡처',pid:w.pid,window_id:w.window_id as string,image:row.image,capturedAt:row.capturedAt,reason:null};
    return {backend:'macOS 직접 캡처',pid:w.pid,window_id:w.window_id as string,image:null,capturedAt:0,...thumbnailError(row?.reason??'macOS 직접 캡처 결과가 없습니다')};
  });
}
export async function captureMacThumbnails(nativeDir:string,windows:PreviewWindow[],options?:ThumbnailCaptureOptions):Promise<WindowThumbnail[]>{
  const opts = options ?? {};
  const targets=windows.filter(w=>w.window_id&&!w.minimized).slice(0,100);
  if(opts.fixture || process.env.GENSHIN_OVERLAY_GUARD_NOCAPTURE==='1')return failedThumbnailRows(targets,'fixture 가드: 실제 창 캡처 금지');
  try{
    const raw=await (opts.run??runNative)(path.join(nativeDir,'capture-macos'),JSON.stringify({windows:targets.map(w=>({window_id:w.window_id,pid:w.pid}))}),opts.signal);
    const parsed: unknown = JSON.parse(raw);
    const response: ThumbnailResponse = isThumbnailResponseRow(parsed) ? parsed as ThumbnailResponse : {};
    if(response.ok!==true || !Array.isArray(response.windows))return failedThumbnailRows(targets,String(response.error??'macOS 캡처 응답 오류').slice(0,1000));
    return mapThumbnailRows(targets, response.windows.filter(isThumbnailResponseRow));
  }catch(error){return failedThumbnailRows(targets,error);}
}
