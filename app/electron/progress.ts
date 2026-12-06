// Portable profile backup. Imports always create a local-only profile, without account/queue data.
import { Persist } from './persist';

type Collected = { map_id: number; point_id: number; collected: boolean };
type Favorite = { map_id: number; point_id: number; favorite: boolean; note?: string };
export interface ProgressDocument {
  format: 'genshin-overlay-progress'; version: 2; name: string;
  collected: Collected[]; favorites: Favorite[];
  filters: Record<string, boolean>;
  display: { opacity: number; markerSize: number; hideCollected: boolean; collapsed: boolean; regionFilters?:Record<string,boolean>; treeExpanded?:Record<string,boolean> };
}
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const id = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) > 0;
const defaults = { opacity: 0.9, markerSize: 1, hideCollected: false, collapsed: false };

export function parseProgress(input: unknown, legacyMap?: number | null): ProgressDocument {
  const doc: ProgressDocument = { format: 'genshin-overlay-progress', version: 2, name: '가져온 프로필', collected: [], favorites: [], filters: {}, display: { ...defaults } };
  if (Array.isArray(input)) {
    if (!id(legacyMap)) throw new Error('기존 progress.json은 지도 선택이 필요합니다');
    doc.collected = input.map(row => {
      if (!object(row) || !id(row.point_id) || typeof row.collected !== 'boolean') throw new Error('기존 수집 기록 형식 오류');
      return { map_id: legacyMap, point_id: row.point_id, collected: row.collected };
    });
    return doc;
  }
  if (!object(input) || input.format !== 'genshin-overlay-progress') throw new Error('지원하지 않는 파일 형식');
  if (input.version === 1) {
    if (!object(input.maps)) throw new Error('지도 기록 형식 오류');
    for (const [mid, value] of Object.entries(input.maps)) {
      if (!id(Number(mid)) || !object(value) || !Array.isArray(value.collected) || !value.collected.every(id)) throw new Error('지도/포인트 ID 오류');
      for (const point_id of value.collected) doc.collected.push({ map_id: Number(mid), point_id, collected: true });
    }
    return doc;
  }
  if (input.version !== 2) throw new Error('지원하지 않는 백업 버전');
  if (typeof input.name !== 'string' || !input.name.trim() || input.name.length > 80) throw new Error('프로필 이름 오류');
  doc.name = input.name;
  if (!Array.isArray(input.collected) || !Array.isArray(input.favorites) || input.collected.length + input.favorites.length > 1000000) throw new Error('기록 목록 오류');
  for (const row of input.collected) {
    if (!object(row) || !id(row.map_id) || !id(row.point_id) || typeof row.collected !== 'boolean') throw new Error('수집 기록 오류');
    doc.collected.push({ map_id: row.map_id, point_id: row.point_id, collected: row.collected });
  }
  for (const row of input.favorites) {
    if (!object(row) || !id(row.map_id) || !id(row.point_id) || typeof row.favorite !== 'boolean' || (row.note !== undefined && (typeof row.note !== 'string' || row.note.length > 10000))) throw new Error('즐겨찾기 기록 오류');
    doc.favorites.push({ map_id: row.map_id, point_id: row.point_id, favorite: row.favorite, ...(row.note === undefined ? {} : { note: row.note as string }) });
  }
  for (const list of [doc.collected, doc.favorites]) {
    const keys = list.map(r => `${r.map_id}:${r.point_id}`);
    if (new Set(keys).size !== keys.length) throw new Error('중복 마커 기록');
  }
  if (!object(input.filters) || !Object.entries(input.filters).every(([k, v]) => id(Number(k)) && typeof v === 'boolean')) throw new Error('필터 형식 오류');
  doc.filters = input.filters as Record<string, boolean>;
  const d = input.display;
  if (!object(d) || typeof d.opacity !== 'number' || !Number.isFinite(d.opacity) || d.opacity < 0.3 || d.opacity > 1 || typeof d.markerSize !== 'number' || !Number.isFinite(d.markerSize) || d.markerSize < 0.6 || d.markerSize > 2 || typeof d.hideCollected !== 'boolean' || typeof d.collapsed !== 'boolean') throw new Error('표시 설정 오류');
  for(const key of ['regionFilters','treeExpanded'] as const){
    if(d[key]!==undefined&&(!object(d[key])||!Object.entries(d[key]).every(([k,v])=>(key==='regionFilters'?/^\d+:\d+:\d+$/:/^\d+:\d+(?::\d+)?$/).test(k)&&typeof v==='boolean')))throw new Error('지역 표시 설정 오류');
  }
  doc.display = d as ProgressDocument['display'];
  return doc;
}

export function importProfile(persist: Persist, input: unknown, legacyMap?: number | null): Persist {
  // Validate the entire file before the first mutation. Partial imports are rolled back.
  const doc = parseProgress(input, legacyMap);
  return persist.atomic(() => {
    const target = persist.createProfile(doc.name);
    for (const map_id of new Set(doc.collected.map(r => r.map_id))) target.applyCollected(map_id, doc.collected.filter(r => r.map_id === map_id));
    for (const map_id of new Set(doc.favorites.map(r => r.map_id))) target.applyFavorites(map_id, doc.favorites.filter(r => r.map_id === map_id));
    for (const [label, enabled] of Object.entries(doc.filters)) target.setLabelFilter(Number(label), enabled);
    const { collapsed, ...panel } = doc.display;
    target.setSetting('panel', panel);
    target.setSetting('panel.collapsed', collapsed);
    return target;
  });
}
