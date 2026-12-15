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

/**
 * 가장 넓은(축소된) 일반 지도 화면의 DIP/atlas 기준값.
 * 실촬영 로그의 지도 배율은 gameScale 보정 후 대략 1.4~4.8 DIP/atlas 범위였다.
 * 처음 열린 지도가 이미 확대돼 있어도 최소 크기로 고정되지 않도록 이 값을
 * 시작 기준으로 쓴다. 더 넓게 보면 그때 기준을 낮춰 실제 최소 보기를 따른다.
 */
export const DEFAULT_MARKER_ZOOM_REFERENCE_DIP_PER_ATLAS = 1.4;

/** Capture zoom is physical px/atlas px; size must follow DIP/atlas px. */
export class MarkerZoomSizer {
  private references=new Map<number,number>();
  constructor(private readonly defaultReference=DEFAULT_MARKER_ZOOM_REFERENCE_DIP_PER_ATLAS) {}
  update(mapId:number,zoom:number,scale:Scale):number {
    if(![zoom,scale.x,scale.y].every(n=>Number.isFinite(n)&&n>0))return 1;
    const current=zoom/Math.sqrt(scale.x*scale.y);
    // 첫 프레임부터 절대 배율에 맞는 크기로 그린다. 이후 더 넓은 화면을 보면
    // 그 배율을 해당 지도의 새 기준으로 삼아 최소 크기를 다시 맞춘다.
    const reference=Math.min(this.references.get(mapId)??this.defaultReference,current);
    this.references.set(mapId,reference);
    return Math.min(MAX_DIAMETER/MIN_DIAMETER,Math.max(1,current/reference));
  }
  reset():void {this.references.clear();}
}
