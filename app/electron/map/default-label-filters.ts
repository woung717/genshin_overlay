// 처음 실행/새 프로필의 기본 마커 표시 필터.
// 마커 유형그룹(루트 라벨) 중 아래 그룹과 그 하위 유형은 기본으로 숨긴다.
export interface DefaultFilterLabelRow {
  label_id: number;
  name: string;
  parent_id: number;
}

export const DEFAULT_HIDDEN_MARKER_GROUP_NAMES = [
  '광물',
  '적',
  '지역 특산물',
  '배낭/소재',
  '낚시',
  '동물',
  '목재',
] as const;

/** 번들 라벨 트리에서 확인된 루트 그룹 ID(이름 변경/로케일 차이 대비). */
export const DEFAULT_HIDDEN_MARKER_GROUP_IDS = [10, 50, 60, 232, 11, 273, 173] as const;

const HIDDEN_NAMES = new Set<string>(DEFAULT_HIDDEN_MARKER_GROUP_NAMES);
const HIDDEN_IDS = new Set<number>(DEFAULT_HIDDEN_MARKER_GROUP_IDS);

/** 그룹 이름 비교용 정규화(공백 종류/슬래시 주변 공백 차이 무시). */
export function normalizeMarkerGroupName(name: string): string {
  return name.replace(/[\s\u00a0]+/g, ' ').replace(/\s*\/\s*/g, '/').trim();
}

function isHiddenGroupRoot(row: DefaultFilterLabelRow): boolean {
  if (row.parent_id !== 0) return false;
  return HIDDEN_IDS.has(row.label_id) || HIDDEN_NAMES.has(normalizeMarkerGroupName(row.name));
}

/**
 * 기본으로 숨길 라벨 ID 목록(숨김 그룹 루트 + 모든 하위 유형).
 * 번들 라벨 트리는 루트 그룹 아래에 유형 라벨이 바로 붙지만,
 * 중첩 구조가 생겨도 재귀로 모두 포함한다.
 */
export function defaultHiddenLabelIds(labels: Iterable<DefaultFilterLabelRow>): number[] {
  const rows = [...labels];
  const children = new Map<number, DefaultFilterLabelRow[]>();
  for (const row of rows) {
    if (row.parent_id <= 0) continue;
    const list = children.get(row.parent_id);
    if (list) list.push(row);
    else children.set(row.parent_id, [row]);
  }
  const hidden = new Set<number>();
  const stack = rows.filter(isHiddenGroupRoot).map((row) => row.label_id);
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (hidden.has(id)) continue;
    hidden.add(id);
    for (const child of children.get(id) ?? []) stack.push(child.label_id);
  }
  return [...hidden].sort((a, b) => a - b);
}
