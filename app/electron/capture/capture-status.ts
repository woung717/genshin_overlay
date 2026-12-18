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
const STALE_FRAME_MS = 3000;
export const emptyCaptureDiagnostics = ():CaptureDiagnostics => ({selected:null,selection:'none',requested:false,engineReady:false,engineState:'starting',detail:'',frames:0,lastFrameAt:0,width:0,height:0,window:null,mapOpen:false,located:false,mapId:null,floorId:null,score:0,markers:0,overlayVisible:false,testUntil:0,events:[]});
export function captureFeedback(d:CaptureDiagnostics, now=Date.now()):{title:string;hint:string;tone:'ok'|'wait'|'error'} {
  const wait=(title:string,hint:string)=>({title,hint,tone:'wait' as const});
  if(d.testUntil>now)return {title:'오버레이 표시 테스트 중',hint:'테스트 문구를 5초간 표시합니다. 지도 인식과 별개이며 클릭은 게임으로 통과합니다.',tone:'ok'};
  if(d.inputError)return {title:'오버레이 클릭 수신 중지',hint:d.inputError,tone:'error'};
  if(d.engineState==='failed')return {title:'캡처 / 엔진 오류',hint:d.detail || '엔진을 다시 실행해 주세요.',tone:'error'};
  if(!d.engineReady)return wait('엔진 준비 중','기준 지도와 특징점 데이터를 불러오는 중입니다.');
  if(d.selection==='pending')return wait('창 선택 확인 중','엔진이 선택한 창의 ID를 확인하는 중입니다.');
  if(d.selection==='failed')return {title:'창 선택 실패',hint:d.detail || '창 목록을 새로 고치고 다시 선택해 주세요.',tone:'error'};
  if(!d.selected)return wait('게임 창 선택 필요','아래 목록에서 실제 게임 화면이 있는 창을 선택해 주세요.');
  if(!d.requested)return wait('캡처 중지','창 선택이 완료되었습니다. 캡처 시작을 누른 뒤 게임으로 돌아가세요.');
  const reason=d.window?.reason ?? '';
  if(reason==='window_lost')return {title:'선택한 창을 찾을 수 없음',hint:'게임 창이 다시 생성되었을 수 있습니다. 새로 고침 후 창을 다시 선택해 주세요.',tone:'error'};
  if(reason.includes('permission'))return {title:'화면 기록 권한 필요',hint:'macOS 시스템 설정 → 개인정보 보호 및 보안 → 화면 및 시스템 오디오 녹화에서 Electron을 허용한 뒤 앱을 재시작하세요.',tone:'error'};
  if(reason.startsWith('capture_failed'))return {title:'프레임 캡처 실패',hint:reason,tone:'error'};
  if(d.window?.minimized)return wait('게임 창 최소화됨','게임 창을 복원하면 캡처를 재개합니다.');
  if(d.window && !d.window.visible)return wait('게임 창이 화면에 보이지 않음','게임이 있는 데스크톱 / 전체 화면 공간으로 이동하세요. Wine 보조 창이 아닌 실제 게임 창인지 확인해 주세요.');
  if(d.window?.active===false)return wait('게임으로 돌아가세요','설정 창이 활성화된 동안 캡처를 보류합니다. 선택한 게임 창을 클릭하면 자동으로 재개합니다.');
  if(!d.lastFrameAt)return wait('첫 프레임 대기','시작 요청은 접수되었습니다. 게임으로 돌아가세요. 프레임이 수신되면 크기와 횟수가 표시됩니다.');
  if(now-d.lastFrameAt>STALE_FRAME_MS)return wait('새 프레임 대기','최근 프레임이 3초 이상 갱신되지 않았습니다. 게임 활성 상태와 아래 엔진 메시지를 확인하세요.');
  if(!d.mapOpen)return wait('캡처 중 · 큰 지도 인식 대기','프레임은 수신 중입니다. 게임에서 큰 지도를 여세요. 지도를 열었는데도 유지되면 지도 UI 인식 단계에서 멈춘 상태입니다.');
  if(!d.located && d.detail.startsWith('지도 화면 전환'))return wait('지도 화면 전환 중 · 마커 숨김','지도 화면인지 확인하는 동안 마커를 먼저 숨깁니다. 지도가 유지되면 현재 위치를 다시 확인해 표시합니다.');
  if(!d.located && d.detail.startsWith('지도 이동'))return wait('지도 이동·확대축소 중 · 마커 숨김','화면이 약 20ms 동안 안정되면 최신 화면의 위치를 확인해 마커를 표시합니다.');
  if(!d.located)return wait('지도 열림 감지 · 위치 / 층 확인 중','오른쪽 패널을 표시합니다. 마커는 위치가 확인된 뒤 표시됩니다. 필요하면 지도·층을 수동 선택하세요.');
  if(!d.overlayVisible)return wait('위치 인식 완료 · 오버레이 숨김','오버레이 표시 전환 단축키와 게임 활성 상태를 확인하세요.');
  return {title:`오버레이 표시 중 · 마커 ${d.markers}개`,hint:d.markers ? '지도 위치와 층이 확인되었습니다.' : '현재 범위에 표시할 마커가 없습니다. 종류 필터와 수집 완료 숨김을 확인하세요.',tone:'ok'};
}
