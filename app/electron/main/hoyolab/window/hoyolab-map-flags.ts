// HoYoLAB 지도 창 설정/표시 여부와 최근 입력 라우팅 결과.
import path from 'node:path';
import { log } from '../../../data/db';
import { setWindowActivationProtection } from '../../../capture/overlay-window';
import { HOYOLAB_MAP_SETTING } from '../../../hoyolab/hoyolab-map';
import { isBooleanSetting } from '../../../data/persist/persist-base';
import { logFailure } from '../../../support/errorhandler';
import { S } from '../../../main-state';

let lastHoyolabSettingWarnAt = 0;

export function warnHoyolabMapSettingFailure(context: string, error: unknown): void {
  const now = Date.now();
  if (now - lastHoyolabSettingWarnAt < S.MARKER_LOG_THROTTLE_MS) return;
  lastHoyolabSettingWarnAt = now;
  logFailure(S.db, 'warn', 'hoyolab-map', context, error);
}

export function hoyolabMapEnabled(): boolean {
  try { return S.persist.getSettingValidated<boolean>(HOYOLAB_MAP_SETTING, false, isBooleanSetting); } catch (error) {
    warnHoyolabMapSettingFailure('지도 창 설정 읽기 실패', error);
    return false;
  }
}

export function hoyolabMapVisible(): boolean {
  return Boolean(S.hoyolabMapWin && !S.hoyolabMapWin.isDestroyed() && S.hoyolabMapWin.isVisible());
}

export function disableHoyolabMapSetting(): void {
  try { S.persist.setSetting(HOYOLAB_MAP_SETTING, false); } catch (error) {
    warnHoyolabMapSettingFailure('지도 창 설정 저장 실패', error);
  }
}

export function setHoyolabActivationProtection(
  win: Parameters<typeof setWindowActivationProtection>[0],
  enabled: boolean,
): Promise<{ ok: boolean; error?: string }> {
  return setWindowActivationProtection(win, path.join(S.APP_ROOT, 'native'), enabled).then((result) => {
    if (!result.ok) {
      log(S.db, 'warn', 'hoyolab-map', `지도 창 활성화 보호 ${enabled ? '적용' : '해제'} 실패: ${result.error ?? ''}`);
    }
    return result;
  });
}

export function hoyolabMapSuppressesMinimapMarkers(): boolean {
  return hoyolabMapVisible() && hoyolabMapEnabled();
}

/** 마지막 route 결정(거부 사유 disambiguation용). */
export function lastRouteOk(): boolean { return S.inputRouteLog[S.inputRouteLog.length - 1]?.ok ?? false; }

export function lastRouteReason(): string | null { return S.inputRouteLog[S.inputRouteLog.length - 1]?.reason ?? null; }
