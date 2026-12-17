// 프로필 백업 문서 타입. persist/progress 양쪽의 순환 의존을 피하기 위해 분리한다.
export type ProgressCollectedRow = { map_id: number; point_id: number; collected: boolean };
export type ProgressFavoriteRow = { map_id: number; point_id: number; favorite: boolean; note?: string };

export interface ProgressDisplay {
  opacity: number;
  markerSize: number;
  hideCollected: boolean;
  collapsed: boolean;
  regionFilters?: Record<string, boolean>;
  treeExpanded?: Record<string, boolean>;
}

export interface ProgressDocument {
  format: 'genshin-overlay-progress';
  version: 2;
  name: string;
  collected: ProgressCollectedRow[];
  favorites: ProgressFavoriteRow[];
  filters: Record<string, boolean>;
  display: ProgressDisplay;
}
