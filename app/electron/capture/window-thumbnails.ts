// Window previews stay in memory. Match native IDs; titles are never an identity fallback.
export const THUMBNAIL_INTERVAL_MS = 5000;
const MAX_THUMBNAIL_JPEG_CHARS = 200_000;
export interface PreviewWindow {pid:number;window_id?:string;visible:boolean;minimized:boolean;active?:boolean}
export interface WindowThumbnail {pid:number;window_id:string;image:string|null;capturedAt:number;reason:string|null;backend?:string;detail?:string;stale?:boolean}
export interface ThumbnailImage {
  isEmpty():boolean;getSize():{width:number;height:number};
  resize(size:{width:number;height:number;quality:'good'}):ThumbnailImage;
  toJPEG(quality:number):Uint8Array;
}
interface Source {id:string;thumbnail:ThumbnailImage}
const normalize=(id:string)=>{try{return BigInt(id).toString();}catch{return id;}};
export function previewKey(pid: number, id: string): string { return `${pid}:${normalize(id)}`; }
export class WindowThumbnails {
  private cached:WindowThumbnail[]=[];
  private lastGood=new Map<string,WindowThumbnail>();
  private startedAt=-Infinity;
  private signature='';
  private generation=0;
  private abort:AbortController|null=null;
  private inflight:Promise<WindowThumbnail[]>|null=null;
  constructor(private deps:{sources:()=>Promise<Source[]>;direct?:(windows:PreviewWindow[],signal?:AbortSignal)=>Promise<WindowThumbnail[]>;permission:()=>boolean;allowed:()=>boolean;now?:()=>number}){}
  clear(preserveLastGood=false):void {this.abort?.abort();if(!preserveLastGood)this.lastGood.clear();this.generation++;this.cached=[];this.startedAt=-Infinity;this.signature='';}
  seed(row:WindowThumbnail):void {
    if(!row.image || row.reason)return;
    const key=previewKey(row.pid,row.window_id);this.lastGood.set(key,row);
    this.cached=this.cached.map(old=>previewKey(old.pid,old.window_id)===key?row:old);
  }
  peek(windows:PreviewWindow[]):WindowThumbnail[]{
    return windows.filter(w=>w.window_id).map(w=>this.lastGood.get(previewKey(w.pid,w.window_id!))??{pid:w.pid,window_id:w.window_id!,image:null,capturedAt:0,reason:'게임 캡처 프레임을 기다리는 중'});
  }
  async get(windows:PreviewWindow[]):Promise<WindowThumbnail[]>{
    const requested=windows.filter(w=>typeof w.window_id==='string').slice(0,100);
    const unavailable=(reason:string)=>requested.map(w=>({pid:w.pid,window_id:w.window_id!,image:null,capturedAt:0,reason}));
    if(!this.deps.allowed())return unavailable('미리보기 중지');
    if(!requested.length)return [];
    if(requested.every(w=>w.minimized || (!w.visible || w.active===false) && this.lastGood.has(previewKey(w.pid,w.window_id!))))return requested.map(w=>{const old=this.lastGood.get(previewKey(w.pid,w.window_id!));return old?{...old,stale:true,reason:'게임이 비활성 상태입니다 · 최근 정상 화면 표시'}:{pid:w.pid,window_id:w.window_id!,image:null,capturedAt:0,reason:'최소화된 창'};});
    if(this.inflight){await this.inflight;return this.get(windows);}
    const signature=JSON.stringify(requested
      .map(w=>[w.pid,w.window_id,w.visible,w.minimized] as [number,string|undefined,boolean,boolean])
      .sort((a,b)=>a[0]-b[0]||String(a[1]).localeCompare(String(b[1]))));
    const now=(this.deps.now??Date.now)();
    if(this.signature===signature && now-this.startedAt<THUMBNAIL_INTERVAL_MS)return this.cached;
    const generation=this.generation;
    this.startedAt=now;this.signature=signature;
    this.abort=new AbortController();
    const capture=async():Promise<WindowThumbnail[]>=>{
      if(!this.deps.permission())return unavailable('화면 기록 권한이 필요합니다');
      const targets=requested.filter(w=>!w.minimized);
      if(!targets.length)return requested.map(w=>({pid:w.pid,window_id:w.window_id!,image:null,capturedAt:0,reason:'최소화된 창'}));
      if(this.deps.direct){
        const controller=this.abort;
        if(!controller)return [];
        const rows=await this.deps.direct(targets,controller.signal);
        if(generation!==this.generation || !this.deps.allowed())return [];
        return requested.map(w=>w.minimized?{pid:w.pid,window_id:w.window_id!,image:null,capturedAt:0,reason:'최소화된 창'}:rows.find(r=>r.pid===w.pid&&r.window_id===w.window_id)??{pid:w.pid,window_id:w.window_id!,image:null,capturedAt:0,reason:'직접 캡처 결과 없음'});
      }
      let sources:Source[];
      try{sources=await this.deps.sources();}
      catch{return unavailable('창 미리보기를 가져오지 못했습니다. 권한과 창 상태를 확인해야 합니다');}
      if(generation!==this.generation || !this.deps.allowed())return [];
      const byId=new Map<string,Source>();
      for(const source of sources){const match=/^window:([^:]+):[01]$/.exec(source.id);if(match)byId.set(normalize(match[1]),source);}
      return requested.map(w=>{
        const base={pid:w.pid,window_id:w.window_id!,image:null,capturedAt:0};
        if(w.minimized)return {...base,reason:'최소화된 창'};
        const source=byId.get(normalize(w.window_id!));
        if(!source)return {...base,reason:'캡처 목록에 이 창 ID가 없습니다 · 다른 데스크톱/전체 화면 공간 또는 Wine 보조 창인지 확인해야 합니다'};
        const image=source.thumbnail;
        try{
          if(!image || image.isEmpty())return {...base,reason:'창은 찾았지만 이미지가 비어 있습니다 · 화면 기록 권한 또는 렌더링 호환성을 확인해야 합니다'};
          const size=image.getSize();const scale=Math.min(1,320/size.width,180/size.height);
          if(!(scale>0) || !Number.isFinite(scale))return {...base,reason:'미리보기 크기 오류'};
          const jpeg=image.resize({width:Math.max(1,Math.round(size.width*scale)),height:Math.max(1,Math.round(size.height*scale)),quality:'good'}).toJPEG(65);
          if(!jpeg.length || jpeg.length>MAX_THUMBNAIL_JPEG_CHARS)return {...base,reason:'미리보기 인코딩 실패'};
          return {...base,image:'data:image/jpeg;base64,'+Buffer.from(jpeg).toString('base64'),capturedAt:(this.deps.now??Date.now)(),reason:null};
        }catch{return {...base,reason:'미리보기 변환 실패'};}
      });
    };
    this.inflight=capture();
    try{
      const result=await this.inflight;
      if(generation!==this.generation)return [];
      const currentKeys=new Set(requested.map(w=>previewKey(w.pid,w.window_id!)));
      for(const key of this.lastGood.keys())if(!currentKeys.has(key))this.lastGood.delete(key);
      const rows=result.map(row=>{
        const key=previewKey(row.pid,row.window_id);
        if(row.image && !row.reason){this.lastGood.set(key,row);return row;}
        const old=this.lastGood.get(key);
        if(old && /blank_frame/.test(row.detail??''))return {...row,image:old.image,capturedAt:old.capturedAt,stale:true};
        return row;
      });
      this.cached=rows;return rows;
    }
    finally{this.inflight=null;}
  }
}
