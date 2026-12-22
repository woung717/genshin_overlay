// HoYoLAB 지도 창 상태 페이로드/방송/표시 설정 조회.
import { screen } from 'electron';
import {
  HOYOLAB_MAP_BOUNDS_SETTING,
  HOYOLAB_MAP_TRACK_PLAYER_SETTING,
  HOYOLAB_MAP_OPACITY_SETTING,
  HOYOLAB_MAP_DEFAULT_OPACITY,
  HOYOLAB_MAP_MAX_WIDTH,
  sanitizeHoyolabMapOpacity,
  hoyolabMapSizeForWidth,
  type WindowBounds,
} from '../../../hoyolab/hoyolab-map';
import { isFiniteNumber } from '../../../data/number-guards';
import { isBooleanSetting } from '../../../data/persist/persist-base';
import { broadcast } from '../../overlay/broadcast';
import { hoyolabMapEnabled, hoyolabMapVisible, warnHoyolabMapSettingFailure } from './hoyolab-map-flags';
import { hoyolabManagerOpen } from '../hoyolab-page-bridge';
import { S } from '../../../main-state';

export function isWindowBounds(value: unknown): value is WindowBounds {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const b = value as Record<string, unknown>;
  return ['x', 'y', 'width', 'height'].every((key) => typeof b[key] === 'number' && Number.isFinite(b[key]));
}

export function broadcastHoyolabMapState(force = false): void {
  if (S.shuttingDown) return;
  const payload = hoyolabMapStatePayload();
  const signature = JSON.stringify([
    payload.enabled, payload.open, payload.visible, payload.collapsed, payload.follow,
    payload.manager_open, payload.manager_visible, payload.manager_ready, payload.manager_loading,
    payload.opacity,
    payload.account, payload.account_name, payload.session_source, payload.page_ready,
    payload.tracking, payload.map_id, payload.floor,
    payload.area_id, payload.area_name,
    // 중심 이동 시각은 초 단위로만 UI에 반영한다. 20Hz tick마다 설정 창을
    // 다시 렌더링하지 않도록 signature에서는 초로 내림한다.
    payload.last_center_at ? Math.floor(Number(payload.last_center_at) / S.MS_PER_SECOND) : null,
    payload.last_error,
    payload.manager_error,
    payload.size_max_width,
  ]);
  if (!force && signature === S.hoyolabMapStateSignature) return;
  S.hoyolabMapStateSignature = signature;
  broadcast('hoyolab_map:state', payload);
}

function resolveMapStateBounds(savedBounds: WindowBounds | null): WindowBounds | null {
  let bounds: WindowBounds | null = savedBounds;
  const mapWin = S.hoyolabMapWin;
  if (hoyolabMapOpen() && mapWin) {
    try { bounds = mapWin.getBounds(); } catch { bounds = savedBounds; }
  }
  if (S.hoyolabMapCollapsed && S.hoyolabMapExpandedBounds) return { ...S.hoyolabMapExpandedBounds };
  return bounds;
}

export function hoyolabMapStatePayload(): Record<string, unknown> {
  const now = Date.now();
  const trackPlayer = hoyolabMapTrackPlayer();
  const targetFresh = trackPlayer && S.hoyolabMapLastTargetAt > 0 && now - S.hoyolabMapLastTargetAt < S.HOYOLAB_TARGET_FRESH_MS;
  let savedBounds: WindowBounds | null = null;
  try { savedBounds = S.persist.getSettingValidated<WindowBounds | null>(HOYOLAB_MAP_BOUNDS_SETTING, null, (value): value is WindowBounds | null => value === null || isWindowBounds(value)); } catch (error) { warnHoyolabMapSettingFailure('지도 창 경계 읽기 실패', error); }
  const bounds = resolveMapStateBounds(savedBounds);
  return {
    enabled: hoyolabMapEnabled(),
    open: hoyolabMapOpen(),
    visible: hoyolabMapVisible(),
    collapsed: S.hoyolabMapCollapsed,
    follow: trackPlayer,
    manager_open: hoyolabManagerOpen(),
    manager_visible: hoyolabManagerVisible(),
    manager_ready: S.hoyolabManagerReady,
    manager_loading: S.hoyolabManagerLoading,
    manager_error: S.hoyolabManagerLastError,
    opacity: hoyolabMapOpacity(),
    account: S.hoyolabMapAccount,
    account_name: S.hoyolabMapAccountName,
    session_source: S.hoyolabMapSessionSource,
    page_ready: S.hoyolabMapPageReady,
    tracking: targetFresh,
    map_id: S.hoyolabMapLastMapId,
    floor: S.hoyolabMapLastFloor,
    area_id: S.hoyolabMapLastAreaId,
    area_name: S.hoyolabMapLastAreaName,
    last_center_at: S.hoyolabMapLastCenterAt || null,
    last_error: S.hoyolabMapLastError,
    bounds,
    size_max_width: hoyolabMapMaxWidthForBounds(bounds),
  };
}

export function hoyolabMapOpen(): boolean {
  return Boolean(S.hoyolabMapWin && !S.hoyolabMapWin.isDestroyed());
}

export function hoyolabMapTrackPlayer(): boolean {
  try { return S.persist.getSettingValidated<boolean>(HOYOLAB_MAP_TRACK_PLAYER_SETTING, true, isBooleanSetting); } catch (error) {
    warnHoyolabMapSettingFailure('지도 플레이어 위치 추적 설정 읽기 실패', error);
    return true;
  }
}

export function hoyolabMapOpacity(): number {
  try {
    return sanitizeHoyolabMapOpacity(
      S.persist.getSettingValidated<number>(HOYOLAB_MAP_OPACITY_SETTING, HOYOLAB_MAP_DEFAULT_OPACITY, isFiniteNumber),
    );
  } catch (error) {
    warnHoyolabMapSettingFailure('지도 창 투명도 읽기 실패', error);
    return HOYOLAB_MAP_DEFAULT_OPACITY;
  }
}

export function hoyolabManagerVisible(): boolean {
  return Boolean(
    S.hoyolabManagerMode
    && S.hoyolabManagerShell
    && !S.hoyolabManagerShell.isDestroyed()
    && S.hoyolabManagerShell.isVisible(),
  );
}

/** 현재 창이 놓인 화면에서 기본 비율을 유지할 수 있는 최대 가로 폭. */
export function hoyolabMapMaxWidthForBounds(bounds: WindowBounds | null): number {
  let area: WindowBounds = screen.getPrimaryDisplay().workArea;
  if (bounds) {
    try { area = screen.getDisplayMatching(bounds).workArea; } catch { /* ignore */ }
  }
  return hoyolabMapSizeForWidth(HOYOLAB_MAP_MAX_WIDTH, area).width;
}

