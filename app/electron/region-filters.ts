// 지역별 종류 필터. 명시한 지역 값이 기존 전역 종류 필터보다 우선한다.
export interface RegionLabel {map_id:number;area_id:number;label_id:number}
export function regionFilterKey(mapId:number,areaId:number,labelId:number):string {
  return `${mapId}:${areaId}:${labelId}`;
}
export function regionLabelEnabled(global:Record<string,boolean>,regional:Record<string,boolean>,row:RegionLabel):boolean {
  return regional[regionFilterKey(row.map_id,row.area_id,row.label_id)] ?? global[String(row.label_id)] ?? true;
}
export function setRegionLabels(current:Record<string,boolean>,mapId:number,areaId:number,labelIds:number[],enabled:boolean):Record<string,boolean> {
  const next={...current};
  for(const id of labelIds)next[regionFilterKey(mapId,areaId,id)]=enabled;
  return next;
}
