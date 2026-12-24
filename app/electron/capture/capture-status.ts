// Shared, image-free status model used by the main process and the settings UI.
import type { EngineState } from '../data/protocol/protocol-game';
export const CAPTURE_SELECTIONS = ['none', 'pending', 'confirmed', 'failed'] as const;
export type CaptureSelection = typeof CAPTURE_SELECTIONS[number];
export interface CaptureDiagnostics {
  revision?:number;
  selected: {pid:number;window_id?:string;title:string} | null;
  selection: CaptureSelection;
  requested: boolean; engineReady:boolean; engineState:EngineState; detail:string;
  frames: number; lastFrameAt:number; width:number; height:number;
  window: {active?:boolean;visible:boolean;minimized:boolean;reason?:string|null} | null;
  mapOpen:boolean; located:boolean; mapId:number|null; floorId:number|null;
  score:number; markers:number; overlayVisible:boolean; testUntil:number;
  events:Array<{at:number;text:string}>;
  inputError?:string;
}
export const emptyCaptureDiagnostics = ():CaptureDiagnostics => ({selected:null,selection:'none',requested:false,engineReady:false,engineState:'starting',detail:'',frames:0,lastFrameAt:0,width:0,height:0,window:null,mapOpen:false,located:false,mapId:null,floorId:null,score:0,markers:0,overlayVisible:false,testUntil:0,events:[]});
export type CaptureStatusKind = 'running' | 'stopped' | 'preparing' | 'selecting' | 'needs_selection' | 'selection_failed' | 'error' | 'test';
export interface CaptureFeedback {
  title: string;
  hint: string;
  tone: 'ok' | 'wait' | 'error';
  kind: CaptureStatusKind;
}
export function captureFeedback(d:CaptureDiagnostics, now=Date.now()):CaptureFeedback {
  const wait=(title:string,hint:string,kind:CaptureStatusKind):CaptureFeedback=>({title,hint,tone:'wait',kind});
  const running=():CaptureFeedback=>({title:'캡처 실행 중',hint:'',tone:'wait',kind:'running'});
  if(d.testUntil>now)return {title:'오버레이 표시 테스트 중',hint:'테스트 문구를 5초간 표시합니다. 지도 인식과 별개이며 클릭은 게임으로 통과합니다.',tone:'ok',kind:'test'};
  if(d.inputError)return {title:'캡처 오류',hint:d.inputError,tone:'error',kind:'error'};
  if(d.engineState==='failed')return {title:'캡처 오류',hint:d.detail || '엔진을 다시 실행해야 합니다.',tone:'error',kind:'error'};
  if(!d.engineReady)return wait('엔진 준비 중','기준 지도와 특징점 데이터를 불러오는 중입니다.','preparing');
  if(d.selection==='pending')return wait('창 선택 확인 중','엔진이 선택한 창의 ID를 확인하는 중입니다.','selecting');
  if(d.selection==='failed')return {title:'창 선택 실패',hint:d.detail || '창 목록을 새로 고치고 다시 선택해야 합니다.',tone:'error',kind:'selection_failed'};
  if(!d.selected)return wait('게임 창 선택 필요','아래 목록에서 실제 게임 화면이 있는 창을 선택해야 합니다.','needs_selection');
  if(!d.requested)return wait('캡처 중지','창 선택됨. 캡처 시작을 누른 뒤 게임으로 돌아가야 합니다.','stopped');
  const reason=d.window?.reason ?? '';
  if(reason==='window_lost')return {title:'캡처 오류',hint:'게임 창이 다시 생성되었을 수 있습니다. 새로 고침 후 창을 다시 선택해야 합니다.',tone:'error',kind:'error'};
  if(reason.includes('permission'))return {title:'캡처 오류',hint:'macOS 시스템 설정 → 개인정보 보호 및 보안 → 화면 및 시스템 오디오 녹화에서 Electron을 허용한 뒤 앱을 재시작해야 합니다.',tone:'error',kind:'error'};
  if(reason.startsWith('capture_failed'))return {title:'캡처 오류',hint:reason,tone:'error',kind:'error'};
  return running();
}
