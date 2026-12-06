import {useEffect,useState} from 'react';
import {bridge} from '../bridge';
import type {GameWindowEntry} from '../store';
import type {WindowThumbnail} from '../../electron/window-thumbnails';
export const thumbnailKey=(pid:number,id?:string)=>`${pid}:${id??''}`;
export function useWindowThumbnails(windows:GameWindowEntry[],enabled:boolean):{images:Record<string,WindowThumbnail>;notice:string}{
  const [images,setImages]=useState<Record<string,WindowThumbnail>>({});
  const [notice,setNotice]=useState('미리보기 준비 중');
  useEffect(()=>{
    void bridge.invoke('game:preview_enabled',enabled).catch(()=>{});
    return ()=>{void bridge.invoke('game:preview_enabled',false).catch(()=>{});};
  },[enabled]);
  const signature=JSON.stringify(windows.map(w=>[w.pid,w.window_id,w.visible,w.minimized]));
  useEffect(()=>{
    let disposed=false,busy=false;
    let timer:ReturnType<typeof setTimeout>|undefined;
    const ids=new Set(windows.map(w=>thumbnailKey(w.pid,w.window_id)));
    setImages({});
    if(!enabled){setNotice('미리보기 꺼짐');return;}
    if(!windows.length){setNotice('창 목록을 기다리는 중');return;}
    const isVisible=()=>document.visibilityState!=='hidden';
    const refresh=async()=>{
      if(disposed)return;
      if(!isVisible()){if(timer)clearTimeout(timer);setImages({});setNotice('설정 창이 보이면 갱신합니다');return;}
      if(busy)return;
      if(timer)clearTimeout(timer);
      busy=true;
      try{
        await bridge.invoke('game:window_list');
        const rows=await bridge.invoke<WindowThumbnail[]|{error?:string}>('game:thumbnails');
        if(disposed)return;
        if(!Array.isArray(rows))throw new Error(rows?.error??'미리보기 응답 오류');
        const next:Record<string,WindowThumbnail>={};
        for(const row of rows){const key=thumbnailKey(row.pid,row.window_id);if(ids.has(key))next[key]=row;}
        const backend=rows.find(row=>row.backend)?.backend;
        setImages(next);setNotice((backend?backend+' · ':'')+'5초마다 자동 갱신 · 이미지는 파일로 저장하지 않습니다');
      }catch(error){if(!disposed){setImages({});setNotice(error instanceof Error?error.message:String(error));}}
      finally{
        busy=false;
        // Count five seconds from the completed IPC request. A fixed interval
        // can reach main just before its five-second cache expires and skip a refresh.
        if(!disposed && isVisible())timer=setTimeout(()=>void refresh(),5000);
      }
    };
    void refresh();
    const visible=()=>void refresh();document.addEventListener('visibilitychange',visible);
    return ()=>{disposed=true;if(timer)clearTimeout(timer);document.removeEventListener('visibilitychange',visible);};
  },[signature,enabled]);
  return {images,notice};
}
