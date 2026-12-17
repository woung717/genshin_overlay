// HoYoLAB 지도 창 설정/표시 여부와 최근 입력 라우팅 결과.
import { log } from '../../../data/db';
import { HOYOLAB_MAP_SETTING } from '../../../hoyolab/hoyolab-map';
import { S } from '../../../main-state';

export function hoyolabMapEnabled(): boolean {
  try { return S.persist.getSetting<boolean>(HOYOLAB_MAP_SETTING, false) === true; } catch { return false; }
}

export function hoyolabMapVisible(): boolean {
  return Boolean(S.hoyolabMapWin && !S.hoyolabMapWin.isDestroyed() && S.hoyolabMapWin.isVisible());
}

export function disableHoyolabMapSetting(): void {
  try { S.persist.setSetting(HOYOLAB_MAP_SETTING, false); } catch (error) { log(S.db, 'warn', 'hoyolab-map', `지도 창 설정 저장 실패: ${String(error)}`); }
}

export function hoyolabMapSuppressesMinimapMarkers(): boolean {
  return hoyolabMapVisible() && hoyolabMapEnabled();
}

/** 마지막 route 결정(거부 사유 disambiguation용). */
export function lastRouteOk(): boolean { return S.inputRouteLog[S.inputRouteLog.length - 1]?.ok ?? false; }

export function lastRouteReason(): string | null { return S.inputRouteLog[S.inputRouteLog.length - 1]?.reason ?? null; }
