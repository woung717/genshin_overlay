// 미니맵 앵커 전환(설정/초기화/대기)의 공통 상태 갱신.
import type { MinimapAnchor, MinimapAnchorSource, MinimapTrack } from '../../map/minimap/types';
import { invalidateMarkerDataCaches } from './minimap-roster-push';
import { S } from '../../main-state';

export interface CommitMinimapAnchorOptions {
  anchor: MinimapAnchor;
  source?: MinimapAnchorSource;
  track?: MinimapTrack | null;
  invalidateCaches?: boolean;
}

/** 앵커를 확정하고 대기/재기준화 상태를 정리한다. */
export function commitMinimapAnchor(options: CommitMinimapAnchorOptions): void {
  S.minimapAnchor = options.anchor;
  if ('source' in options) S.minimapAnchorSource = options.source ?? null;
  if ('track' in options) S.minimapTrack = options.track ?? null;
  S.minimapAnchorPending = false;
  S.minimapRebasePending = null;
  S.minimapHoldUntil = 0;
  if (options.invalidateCaches) invalidateMarkerDataCaches();
}

/** 앵커와 추적 기준을 모두 비운다. */
export function clearMinimapAnchor(): void {
  S.minimapAnchor = null;
  S.minimapAnchorSource = null;
  S.minimapAnchorPending = false;
  S.minimapRebasePending = null;
  S.minimapHoldUntil = 0;
  S.minimapTrack = null;
}

/** 기존 앵커는 보존한 채 다음 위치 검출에서 재검증하도록 표시한다. */
export function markMinimapAnchorPending(): void {
  S.minimapAnchorPending = true;
}

/** 맵/층 스코프가 바뀌어 기존 앵커·추적 기준을 버리고 새 위치 검출을 기다린다. */
export function dropMinimapAnchorForScopeChange(): void {
  clearMinimapAnchor();
  markMinimapAnchorPending();
}

/** 검증된 위치로 앵커를 확정한 뒤 pending/rebase/hold 상태를 한 번에 정리한다. */
export function clearMinimapAnchorPending(): void {
  S.minimapAnchorPending = false;
  S.minimapRebasePending = null;
  S.minimapHoldUntil = 0;
}
