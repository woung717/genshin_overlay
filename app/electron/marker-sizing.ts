import type {Scale} from './projection';

const MIN_DIAMETER=25;
const MAX_DIAMETER=36;
/** 미니맵에서는 지도 이동 배율과 무관하게 작고 읽을 수 있는 크기를 쓴다. */
const MINIMAP_DIAMETER=17;
const MINIMAP_ICON_FACTOR=1.6;

/** Shared by rendering, hit targets and HUD clipping. Manual size is a separate multiplier. */
export function markerMetrics(manualSize=1,zoomScale=1):{radius:number;hitHalf:number} {
  const manual=Number.isFinite(manualSize)&&manualSize>0?manualSize:1;
  const zoom=Number.isFinite(zoomScale)?Math.min(MAX_DIAMETER/MIN_DIAMETER,Math.max(1,zoomScale)):1;
  const radius=MIN_DIAMETER/2*manual*zoom;
  return {radius,hitHalf:Math.max(10,Math.ceil(radius))};
}

/** 미니맵 마커: 아이콘은 알아볼 수 있게, 원/클릭 영역은 지도 HUD에 맞게 작게. */
export function minimapMarkerMetrics(manualSize=1):{radius:number;hitHalf:number;iconFactor:number} {
  const manual=Number.isFinite(manualSize)&&manualSize>0?Math.min(1.5,Math.max(.7,manualSize)):1;
  const radius=MINIMAP_DIAMETER/2*manual;
  return {radius,hitHalf:Math.max(9,Math.ceil(radius*MINIMAP_ICON_FACTOR)),iconFactor:MINIMAP_ICON_FACTOR};
}

/** Capture zoom is physical px/atlas px; size must follow DIP/atlas px. */
export class MarkerZoomSizer {
  private references=new Map<number,number>();
  update(mapId:number,zoom:number,scale:Scale):number {
    if(![zoom,scale.x,scale.y].every(n=>Number.isFinite(n)&&n>0))return 1;
    const current=zoom/Math.sqrt(scale.x*scale.y);
    // Starting already zoomed in must not pin every later view to the minimum.
    // Rebase only when a wider view is actually observed; panning/reopening at
    // the same zoom keeps the reference, and returning inwards grows the icons.
    const reference=Math.min(this.references.get(mapId)??current,current);
    this.references.set(mapId,reference);
    return Math.min(MAX_DIAMETER/MIN_DIAMETER,Math.max(1,current/reference));
  }
  reset():void {this.references.clear();}
}
