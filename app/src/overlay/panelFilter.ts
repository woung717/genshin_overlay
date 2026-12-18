// 패널 마커 필터 트리의 순수 로직(종류/세부종류 부모-자식 연동, UI 상태 도출).
// - 저장은 label_id별 boolean(main persist.label_filters)이고, UI 표시 상태는 이 모듈이 도출한다.
// - 부모 체크박스는 "부모 자신 AND 모든 자식이 켜짐"일 때만 켜진 것으로 표시한다.
// - 부모 토글은 자식 전체에 같은 값을 적용한다(main filters:set이 전파). 자식 토글은 자기 row만.
// - 필터는 화면 표시 필터일 뿐 collected/favorite 기록을 변경하지 않는다.
import type { LabelMeta } from '../store';

export interface LabelRowLike {
  label_id: number;
  parent_id: number | null;
}

/** label_id → 자식 label 목록(트리 부모-자식). */
export function childrenOf(labels: LabelRowLike[], parentId: number): number[] {
  return labels.filter((l) => l.parent_id === parentId).map((l) => l.label_id);
}

/** 자식이 하나라도 있는 label(부모 카테고리). */
export function isCategory(labels: LabelRowLike[], labelId: number): boolean {
  return labels.some((l) => l.parent_id === labelId);
}

/** 부모 체크박스 표시값: 부모 자신도 켜져 있고 모든 자식도 다 켜져 있어야 켜짐. */
export function parentChecked(filters: Record<string, boolean>, parentId: number, children: number[]): boolean {
  if (!(filters[String(parentId)] ?? true)) return false;
  return children.every((cid) => filters[String(cid)] ?? true);
}

/** 켜진 세부종류/종류 개수(표시용) — 미저장 항목은 기본 켜짐으로 간주한다. */
export function enabledCount(filters: Record<string, boolean>, labels: LabelRowLike[]): number {
  const off = new Set(Object.entries(filters).filter(([, on]) => on === false).map(([k]) => Number(k)));
  return labels.filter((l) => !off.has(l.label_id)).length;
}

/** UI에서 누락된 항목까지 채워 넣은 전체 필터 맵(부모-자식 규칙 반영해 하나의 빌드로 저장/송신). */
export function expandFilters(
  labels: LabelRowLike[],
  set: { parentId: number; enabled: boolean; withChildren: boolean },
  current: Record<string, boolean>,
): Record<string, boolean> {
  const next = { ...current };
  const key = String(set.parentId);
  next[key] = set.enabled;
  if (set.withChildren) {
    for (const childId of childrenOf(labels, set.parentId)) next[String(childId)] = set.enabled;
  }
  return next;
}

export interface RegionGroup {
  key:string;map_id:number;area_id:number;name:string;
  categories:Array<{label:LabelMeta;items:LabelMeta[]}>;
}
/** 실제 데이터가 있는 지역/종류만 표시한다. 루트 자체에 마커가 있으면 항목으로 보존. */
export function regionGroups(labels:LabelMeta[]):RegionGroup[] {
  const regions=new Map<string,RegionGroup>();
  const byId=new Map(labels.map(l=>[l.label_id,l]));
  for(const label of labels)for(const r of label.regions??[]){
    const key=`${r.map_id}:${r.area_id}`;
    let region=regions.get(key);
    if(!region){region={key,...r,categories:[]};regions.set(key,region);}
    const root=byId.get(label.parent_id)||label;
    let category=region.categories.find(c=>c.label.label_id===root.label_id);
    if(!category){category={label:root,items:[]};region.categories.push(category);}
    category.items.push(label);
  }
  // 공식 지역 목록의 일반적인 탐험 순서. 새 지역/알 수 없는 지역도 누락하지 않는다.
  const order=[1,2,3,4,8,11,13,16,5,6,9,12,14,15];
  return [...regions.values()].sort((a,b)=>(order.indexOf(a.area_id)<0?999:order.indexOf(a.area_id))-(order.indexOf(b.area_id)<0?999:order.indexOf(b.area_id)));
}
