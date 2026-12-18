// 오버레이 캡처 포함 설정과 콘텐츠 보호 반영.
import { CAPTURE_OVERLAY_SETTING } from '../../support/debug-settings';
import { isBooleanSetting } from '../../data/persist/persist-base';
import { S } from '../../main-state';

/** 저장된 디버그 설정을 캡처 대상 창(오버레이·HoYoLAB 지도 창)에 즉시 반영한다. */
export function applyOverlayContentProtection(): void {
  const protect = !captureOverlayEnabled();
  if (S.overlay && !S.overlay.isDestroyed()) S.overlay.setContentProtection(protect);
  if (S.hoyolabMapWin && !S.hoyolabMapWin.isDestroyed()) S.hoyolabMapWin.setContentProtection(protect);
  if (S.hoyolabManagerShell && !S.hoyolabManagerShell.isDestroyed()) S.hoyolabManagerShell.setContentProtection(protect);
}

/** 디버그: 오버레이 창을 화면 캡처에 포함할지. 기본값은 캡처 제외. */
export function captureOverlayEnabled(): boolean {
  return S.persist.getSettingValidated<boolean>(CAPTURE_OVERLAY_SETTING, false, isBooleanSetting);
}
