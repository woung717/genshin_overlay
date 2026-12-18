// 오버레이 지도 셸 접기/펼치기와 창 위치 초기화.
import { log } from '../../../data/db';
import { WindowBounds, defaultHoyolabMapBounds, HOYOLAB_MAP_BOUNDS_SETTING, HOYOLAB_MAP_COLLAPSED_WIDTH, HOYOLAB_MAP_COLLAPSED_HEIGHT, collapsedShellBounds } from '../../../hoyolab/hoyolab-map';
import { screen } from 'electron';
import { sendHoyolabCollapseState } from '../hoyolab-page-bridge';
import { applyHoyolabMapFollow, syncHoyolabViewBounds } from './hoyolab-map-tracking';
import { broadcastHoyolabMapState } from './hoyolab-map-state';
import { applyHoyolabCollapseVisuals } from './hoyolab-page-view';
import { logFailure } from '../../../support/errorhandler';
import { S } from '../../../main-state';
import { warnHoyolabMapSettingFailure } from './hoyolab-map-flags';

export function resetHoyolabMapBounds(): { ok: true; bounds: WindowBounds } | { ok: false; error: string } {
  const fallback = defaultHoyolabMapBounds(screen.getPrimaryDisplay().workArea);
  const win = S.hoyolabMapWin;
  if (win && !win.isDestroyed()) {
    const previousCollapsed = S.hoyolabMapCollapsed;
    const previousExpandedBounds = S.hoyolabMapExpandedBounds;
    if (previousCollapsed) {
      const expanded = setHoyolabMapCollapsed(false, false);
      if (!expanded.ok) {
        const error = expanded.error ?? '지도 창을 펼쳐 위치를 초기화하지 못했습니다.';
        log(S.db, 'warn', 'hoyolab-map', `지도 창 경계 초기화 실패: ${error}`);
        return { ok: false, error };
      }
    }
    try {
      win.setBounds(fallback);
    } catch (error) {
      logFailure(S.db, 'warn', 'hoyolab-map', '지도 창 경계 초기화 실패', error);
      if (previousCollapsed) restoreCollapsedBoundsAfterFailure(win, previousExpandedBounds, fallback);
      return { ok: false, error: String(error) };
    }
    if (!S.mapOpen) applyHoyolabMapFollow(true);
  }
  try { S.persist.setSetting(HOYOLAB_MAP_BOUNDS_SETTING, fallback); } catch (error) {
    warnHoyolabMapSettingFailure('지도 창 경계 초기화 저장 실패', error);
  }
  broadcastHoyolabMapState(true);
  return { ok: true, bounds: fallback };
}

export function restoreCollapsedBoundsAfterFailure(
  win: NonNullable<typeof S.hoyolabMapWin>,
  previousExpanded: WindowBounds | null,
  fallback: WindowBounds | null,
): void {
  S.hoyolabMapCollapsed = true;
  S.hoyolabMapExpandedBounds = previousExpanded;
  applyHoyolabCollapseVisuals();
  const shellBase = previousExpanded ?? fallback;
  try {
    win.setMinimumSize(HOYOLAB_MAP_COLLAPSED_WIDTH, HOYOLAB_MAP_COLLAPSED_HEIGHT);
    if (shellBase) win.setBounds(collapsedShellBounds(shellBase), false);
  } catch { /* window may be closing */ }
  sendHoyolabCollapseState();
}

function readExpandedBounds(win: NonNullable<typeof S.hoyolabMapWin>): { ok: true; expanded: WindowBounds } | { ok: false; error: string } {
  let current: WindowBounds;
  try { current = win.getBounds(); } catch (error) {
    logFailure(S.db, 'warn', 'hoyolab-map', '지도 창 크기 읽기 실패', error);
    return { ok: false, error: String(error) };
  }
  if (![current.x, current.y, current.width, current.height].every((v) => Number.isFinite(v))) {
    return { ok: false, error: '지도 창 크기를 읽지 못했습니다.' };
  }
  return {
    ok: true,
    expanded: {
      x: Math.round(current.x),
      y: Math.round(current.y),
      width: Math.round(current.width),
      height: Math.round(current.height),
    },
  };
}

function rollbackCollapsedWindow(win: NonNullable<typeof S.hoyolabMapWin>, expanded: WindowBounds): void {
  S.hoyolabMapCollapsed = false;
  S.hoyolabMapExpandedBounds = null;
  applyHoyolabCollapseVisuals();
  try {
    win.setMinimumSize(320, 240);
    win.setBounds(expanded, false);
  } catch { /* window may be closing */ }
  sendHoyolabCollapseState();
}

function collapseHoyolabMapWindow(win: NonNullable<typeof S.hoyolabMapWin>): { ok: boolean; collapsed: boolean; error?: string } {
  const read = readExpandedBounds(win);
  if (!read.ok) return { ok: false, collapsed: S.hoyolabMapCollapsed, error: read.error };
  const expanded = read.expanded;
  if (S.hoyolabMapBoundsTimer) {
    clearTimeout(S.hoyolabMapBoundsTimer);
    S.hoyolabMapBoundsTimer = undefined;
  }
  S.hoyolabMapExpandedBounds = expanded;
  S.hoyolabMapCollapsed = true;
  try {
    applyHoyolabCollapseVisuals();
    sendHoyolabCollapseState();
    // BaseWindow 최소 크기(320×240)가 접힌 셸을 막지 않도록 낮춘다.
    // 셸을 펼친 창의 왼쪽 가장자리 세로 중앙에 두어 버튼 위치가 그대로 유지되고,
    // 폭은 버튼 폭만 남겨 오른쪽 게임 영역 클릭이 막히지 않게 한다.
    win.setMinimumSize(HOYOLAB_MAP_COLLAPSED_WIDTH, HOYOLAB_MAP_COLLAPSED_HEIGHT);
    win.setBounds(collapsedShellBounds(expanded), false);
  } catch (error) {
    rollbackCollapsedWindow(win, expanded);
    return S.collapseFailure(error);
  }
  syncHoyolabViewBounds();
  return { ok: true, collapsed: true };
}

function resolveExpandTarget(win: NonNullable<typeof S.hoyolabMapWin>): { ok: true; target: WindowBounds } | { ok: false; error: string } {
  const saved = S.hoyolabMapExpandedBounds;
  if (saved) return { ok: true, target: saved };
  try {
    const current = win.getBounds();
    return { ok: true, target: { x: current.x, y: current.y, width: current.width, height: Math.max(240, current.height) } };
  } catch (error) {
    logFailure(S.db, 'warn', 'hoyolab-map', '지도 창 펼침 대상 계산 실패', error);
    return { ok: false, error: String(error) };
  }
}

function rollbackExpandedWindow(win: NonNullable<typeof S.hoyolabMapWin>, expanded: WindowBounds): void {
  S.hoyolabMapCollapsed = true;
  S.hoyolabMapExpandedBounds = expanded;
  applyHoyolabCollapseVisuals();
  try {
    win.setMinimumSize(HOYOLAB_MAP_COLLAPSED_WIDTH, HOYOLAB_MAP_COLLAPSED_HEIGHT);
    win.setBounds(collapsedShellBounds(expanded), false);
  } catch { /* window may be closing */ }
  sendHoyolabCollapseState();
}

function expandHoyolabMapWindow(win: NonNullable<typeof S.hoyolabMapWin>): { ok: boolean; collapsed: boolean; error?: string } {
  const resolved = resolveExpandTarget(win);
  if (!resolved.ok) return { ok: false, collapsed: true, error: resolved.error };
  const target = resolved.target;
  S.hoyolabMapCollapsed = false;
  S.hoyolabMapExpandedBounds = null;
  applyHoyolabCollapseVisuals();
  try {
    win.setMinimumSize(320, 240);
    win.setBounds(target, false);
  } catch (error) {
    logFailure(S.db, 'warn', 'hoyolab-map', '지도 창 펼치기 실패', error);
    rollbackExpandedWindow(win, target);
    return { ok: false, collapsed: true, error: String(error) };
  }
  syncHoyolabViewBounds();
  sendHoyolabCollapseState();
  if (!S.mapOpen) applyHoyolabMapFollow();
  return { ok: true, collapsed: false };
}

function finalizeCollapseToggle(logChange: boolean): { ok: boolean; collapsed: boolean; error?: string } {
  sendHoyolabCollapseState();
  broadcastHoyolabMapState(true);
  if (logChange) log(S.db, 'info', 'hoyolab-map', `지도 창 ${S.hoyolabMapCollapsed ? '접힘' : '펼침'}`);
  return { ok: true, collapsed: S.hoyolabMapCollapsed };
}

/**
 * 오버레이 지도 셸을 위쪽 가장자리 기준으로 접거나 펼친다.
 * 셸 높이만 HOYOLAB_MAP_COLLAPSED_HEIGHT로 줄이고 페이지 뷰는 펼친 크기를
 * 유지해 접힘/펼침 때 페이지 레이아웃과 지도 중심이 재계산되지 않게 한다.
 */
export function setHoyolabMapCollapsed(next: boolean, logChange = true): { ok: boolean; collapsed: boolean; error?: string } {
  const win = S.hoyolabMapWin;
  if (!win || win.isDestroyed()) {
    return { ok: false, collapsed: S.hoyolabMapCollapsed, error: 'HoYoLAB 지도 창이 열려 있지 않습니다.' };
  }
  if (S.hoyolabManagerMode) {
    sendHoyolabCollapseState();
    return { ok: false, collapsed: false, error: '관리 창에서는 지도 창을 접을 수 없습니다.' };
  }
  const want = next === true;
  if (want === S.hoyolabMapCollapsed) {
    applyHoyolabCollapseVisuals();
    sendHoyolabCollapseState();
    return { ok: true, collapsed: S.hoyolabMapCollapsed };
  }
  const result = want ? collapseHoyolabMapWindow(win) : expandHoyolabMapWindow(win);
  if (!result.ok) return result;
  return finalizeCollapseToggle(logChange);
}
