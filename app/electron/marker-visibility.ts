/** Display/input clipping only. Does not change atlas matching or saved markers. */
export interface Viewport {width:number;height:number}
export interface Exclusion {x:number;y:number;width:number;height:number}

/** Observed game HUD anchors scale with viewport height, not Retina pixels.
 * Keep the upper-center map open; only protect the occupied edge regions.
 */
export function gameHudExclusions(view:Viewport, floorControls=true):Exclusion[] {
  const {width:w,height:h}=view;
  const zones:Exclusion[]=[
    {x:0,y:0,width:h*.32,height:h*.11},                         // event banner
    {x:0,y:h*.11,width:h*.34,height:h*.22},                    // notification rows
    {x:w-h*.68,y:0,width:h*.68,height:h*.075},                 // resources + close
    {x:0,y:h*.37,width:h*.065,height:h*.27},                   // zoom slider
    {x:0,y:h*.915,width:h*.075,height:h*.085},                 // settings
    {x:w/2-h*.17,y:h*.915,width:h*.34,height:h*.085},           // bottom action
    {x:w-h*.30,y:h*.90,width:h*.30,height:h*.10},              // region / compass / UID
  ];
  if(floorControls)zones.push({x:w-h*.105,y:h*.43,width:h*.105,height:h*.16});
  return zones.map(r=>{
    const x=Math.max(0,r.x),y=Math.max(0,r.y);
    return {x,y,width:Math.max(0,Math.min(w,r.x+r.width)-x),height:Math.max(0,Math.min(h,r.y+r.height)-y)};
  }).filter(r=>r.width>0&&r.height>0);
}

export function markerVisible(point:{x:number;y:number},view:Viewport,zones:Exclusion[],half:number):boolean {
  const {x,y}=point;
  if(![x,y,view.width,view.height,half].every(Number.isFinite)||half<0||view.width<=0||view.height<=0)return false;
  if(x-half<0||y-half<0||x+half>view.width||y+half>view.height)return false;
  return !zones.some(r=>x+half>=r.x&&x-half<=r.x+r.width&&y+half>=r.y&&y-half<=r.y+r.height);
}

/** Convert a capture-pixel detail-panel rect into an overlay-DIP exclusion.
 * The engine reports the panel body as a large mask; generic anchors and
 * small UI hits must never hide a column of markers. */
export function panelExclusionFromCapture(rect:Exclusion|null|undefined,capture:Viewport,scale:{x:number;y:number}):Exclusion|null {
  if(!rect||!(capture.width>0)||!(capture.height>0)||!(scale.x>0)||!(scale.y>0))return null;
  if(rect.width<capture.width*.15||rect.height<capture.height*.5)return null;
  const x=Math.max(0,rect.x/scale.x),y=Math.max(0,rect.y/scale.y);
  const right=Math.min(capture.width/scale.x,(rect.x+rect.width)/scale.x);
  const bottom=Math.min(capture.height/scale.y,(rect.y+rect.height)/scale.y);
  if(right<=x||bottom<=y)return null;
  return {x,y,width:right-x,height:bottom-y};
}
