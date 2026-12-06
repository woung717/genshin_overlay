// Electron 창의 통과 정책과 별개로 잔여 wheel/관성 이벤트도 조합키를 재확인한다.
export function canScrollOverlay(armed:boolean,event:{ctrlKey:boolean;shiftKey:boolean;altKey:boolean;metaKey:boolean}):boolean {
  return armed && event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey;
}

export function installOverlayWheelGate(root:Document,isArmed:()=>boolean):()=>void {
  const wheel=(event:WheelEvent)=>{
    // Ctrl+wheel의 Chromium 확대 및 슬라이더 값 변경도 막고 목록 스크롤만 수행한다.
    event.preventDefault();
    if(!canScrollOverlay(isArmed(),event)||!(event.target instanceof Element))return;
    const panel=event.target.closest<HTMLElement>('[data-panel-root="1"]');
    if(!panel)return;
    let node:HTMLElement|null=event.target instanceof HTMLElement?event.target:event.target.parentElement;
    while(node&&panel.contains(node)){
      const style=getComputedStyle(node);
      if(/auto|scroll/.test(style.overflowY)&&node.scrollHeight>node.clientHeight){
        const unit=event.deltaMode===1?16:event.deltaMode===2?node.clientHeight:1;
        // Shift+휠은 OS/Chromium에서 가로축으로 전달될 수 있다.
        // 목록은 세로이므로 세로 입력을 우선하고, 없으면 가로 입력을 사용한다.
        node.scrollTop+=(event.deltaY||event.deltaX)*unit;
        return;
      }
      node=node.parentElement;
    }
  };
  root.addEventListener('wheel',wheel,{capture:true,passive:false});
  return ()=>root.removeEventListener('wheel',wheel,true);
}
