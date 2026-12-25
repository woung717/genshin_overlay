// HoYoLAB 지도 창 폭 조절과 크기 미리보기.
import { screen } from 'electron';
import { WindowBounds, hoyolabMapSizeForWidth } from '../../../hoyolab/hoyolab-map';
import { broadcastHoyolabMapState } from './hoyolab-map-state';
import { restoreCollapsedBoundsAfterFailure, setHoyolabMapCollapsed } from './hoyolab-collapse';
import { scheduleHoyolabMapBoundsSave } from './hoyolab-page-view';
import { applyHoyolabMapFollow, hoyolabMapPlacementForSize, syncHoyolabMapVisibility } from './hoyolab-map-tracking';
import { logFailure } from '../../../support/errorhandler';
import { S } from '../../../main-state';

function clampToWorkArea(current: WindowBounds, workArea: WindowBounds | null, size: { width: number; height: number }): { x: number; y: number } {
  if (!workArea) return { x: current.x, y: current.y };
  const x = Math.min(Math.max(current.x, workArea.x), workArea.x + workArea.width - size.width);
  const y = Math.min(Math.max(current.y, workArea.y), workArea.y + workArea.height - size.height);
  return { x, y };
}

function nextResizedBounds(current: WindowBounds, requestedWidth: number): WindowBounds {
  let workArea: WindowBounds | null = null;
  try { workArea = screen.getDisplayMatching(current).workArea; } catch { /* ignore */ }
  const size = hoyolabMapSizeForWidth(requestedWidth, workArea);
  const { x, y } = clampToWorkArea(current, workArea, size);
  return { x: Math.round(x), y: Math.round(y), width: size.width, height: size.height };
}

/** 슬라이더가 요청한 가로 폭으로 지도 창을 조절한다. 세로는 기본 비율(432:600)을 따른다. */
export function resizeHoyolabMapToWidth(requestedWidth: number): {
  ok: boolean;
  width?: number;
  height?: number;
  bounds?: WindowBounds;
  error?: string;
} {
  const win = S.hoyolabMapWin;
  if (!win || win.isDestroyed()) return { ok: false, error: 'HoYoLAB 지도 창이 열려 있지 않습니다.' };
  // 크기 조절은 펼친 상태를 기준으로 적용한다(접힌 셸 높이를 저장하지 않는다).
  const previousCollapsed = S.hoyolabMapCollapsed;
  const previousExpanded = S.hoyolabMapExpandedBounds;
  if (previousCollapsed) {
    const expanded = setHoyolabMapCollapsed(false, false);
    if (!expanded.ok) {
      const error = expanded.error ?? '지도 창을 펼쳐 폭을 조절하지 못했습니다.';
      logFailure(S.db, 'warn', 'hoyolab-map', '지도 창 폭 조절 준비 실패', error);
      return { ok: false, error };
    }
  }
  let current: WindowBounds;
  try {
    current = win.getBounds();
  } catch (error) {
    logFailure(S.db, 'warn', 'hoyolab-map', '지도 창 크기 읽기 실패', error);
    if (previousCollapsed) restoreCollapsedBoundsAfterFailure(win, previousExpanded, null);
    return { ok: false, error: String(error) };
  }
  // 조절 중에는 게임이 떠 있을 때의 정상 위치(게임 왼쪽)에서 시작해 위쪽 위치를 고정한 채 크기만 바꾼다.
  const previewActive = Date.now() < S.hoyolabMapSizePreviewUntil;
  const base = previewActive ? null : hoyolabMapPlacementForSize({ width: current.width, height: current.height });
  const positioned = base ? { ...current, x: base.x, y: base.y } : current;
  const next = nextResizedBounds(positioned, requestedWidth);
  try {
    win.setBounds(next, false);
  } catch (error) {
    logFailure(S.db, 'warn', 'hoyolab-map', '지도 창 폭 조절 실패', error);
    if (previousCollapsed) restoreCollapsedBoundsAfterFailure(win, previousExpanded, current);
    return { ok: false, error: String(error) };
  }
  // 슬라이더는 입력마다 호출되므로 SQLite 저장은 잠시 합쳐서 한 번만 한다.
  scheduleHoyolabMapBoundsSave();
  // 이미 배치한 위치를 유지한다(새 높이로 다시 세로 중앙 정렬하지 않음).
  showHoyolabMapSizePreview(2500, false);
  broadcastHoyolabMapState(true);
  return { ok: true, width: next.width, height: next.height, bounds: next };
}

function clearMapSizePreviewTimeout(): void {
  S.hoyolabMapSizePreviewTimer = undefined;
  S.hoyolabMapSizePreviewUntil = 0;
  syncHoyolabMapVisibility();
  broadcastHoyolabMapState(true);
}

/**
 * 슬라이더를 조절하는 동안에는 캡처 중지/큰 지도/게임 최소화 상태와 무관하게 지도 창을
 * 보여 준다. 마지막 조절 후 durationMs가 지나면 평소 표시 규칙으로 돌아간다.
 */
export function showHoyolabMapSizePreview(durationMs = 2500, reposition = true): void {
  const win = S.hoyolabMapWin;
  if (!win || win.isDestroyed()) return;
  if (S.hoyolabManagerMode) {
    // 같은 페이지가 관리용 일반 창에 붙어 있는 동안에는 빈 오버레이 셸을 띄우지 않는다.
    broadcastHoyolabMapState(true);
    return;
  }
  // 조절 시작 시점에만 숨겨진 창의 옛 위치를 게임 위 정상 위치로 옮긴다.
  if (reposition && !S.hoyolabMapCollapsed) {
    try {
      const current = win.getBounds();
      const placed = hoyolabMapPlacementForSize({ width: current.width, height: current.height });
      if (placed) win.setBounds({ x: placed.x, y: placed.y, width: current.width, height: current.height }, false);
    } catch { /* window may be closing */ }
  }
  const holdMs = Math.max(0, durationMs);
  S.hoyolabMapSizePreviewUntil = Date.now() + holdMs;
  if (S.hoyolabMapSizePreviewTimer) clearTimeout(S.hoyolabMapSizePreviewTimer);
  S.hoyolabMapSizePreviewTimer = setTimeout(clearMapSizePreviewTimeout, holdMs + 80);
  if (!win.isVisible()) {
    try { win.showInactive(); } catch { /* window may be closing */ }
  }
  broadcastHoyolabMapState(true);
}
