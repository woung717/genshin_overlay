// IPC 핸들러: HoYoLAB 지도/관리 창 채널.
import { isRecord } from '../../data/number-guards';
import { HOYOLAB_MAP_FOLLOW_SETTING, sanitizeHoyolabMapOpacity, HOYOLAB_MAP_OPACITY_SETTING } from '../../hoyolab/hoyolab-map';
import { centerHoyolabMap } from '../hoyolab/window/hoyolab-map-open';
import { broadcastHoyolabMapState, hoyolabMapStatePayload } from '../hoyolab/window/hoyolab-map-state';
import { isControlSender } from '../panel/panel-preferences';
import { applyHoyolabMapOpacity, openHoyolabManagerWindow, setHoyolabMapEnabled } from '../hoyolab/window/hoyolab-map-window';
import { ensureHoyolabManagerReady } from '../hoyolab/window/hoyolab-manager-window';
import { resizeHoyolabMapToWidth, showHoyolabMapSizePreview } from '../hoyolab/window/hoyolab-map-resize';
import { setHoyolabMapInteraction } from '../hoyolab/window/hoyolab-map-interaction';
import { applyHoyolabMapFollow, syncHoyolabMapVisibility } from '../hoyolab/window/hoyolab-map-tracking';
import { clearHoyolabMapSizePreview } from '../hoyolab/window/hoyolab-page-view';
import { resetHoyolabMapBounds } from '../hoyolab/window/hoyolab-collapse';
import { refreshHoyolabMapAccount } from '../hoyolab/hoyolab-manager-state';
import { hoyolabWebContents } from '../hoyolab/hoyolab-page-bridge';
import { logIpcFailure } from '../../support/errorhandler';
import { S } from '../../main-state';

function readEnabledPayload(payload: unknown, error: string): { ok: true; value: boolean } | { ok: false; error: string } {
  if (!isRecord(payload) || typeof payload.enabled !== 'boolean') return { ok: false, error };
  return { ok: true, value: payload.enabled };
}

function controlDenied(message: string): { ok: false; error: string } {
  return { ok: false, error: message };
}

function handleHoyolabMapToggle(payload: unknown, sender?: Electron.WebContents): unknown {
  if (!isControlSender(sender)) return { error: '설정 창에서만 HoYoLAB 지도 창을 전환할 수 있습니다.' };
  const enabled = readEnabledPayload(payload, '지도 창 표시 값 오류');
  if (!enabled.ok) return { ok: false, error: enabled.error };
  return setHoyolabMapEnabled(enabled.value, '설정 창');
}

function handleHoyolabMapInteraction(payload: unknown, sender?: Electron.WebContents): unknown {
  if (!isControlSender(sender)) return { error: '설정 창에서만 지도 조작 모드를 전환할 수 있습니다.' };
  const enabled = readEnabledPayload(payload, '지도 조작 모드 값 오류');
  if (!enabled.ok) return { ok: false, error: enabled.error };
  return setHoyolabMapInteraction(enabled.value);
}

async function handleHoyolabMapFocusNow(_payload: unknown, sender?: Electron.WebContents): Promise<unknown> {
  if (!isControlSender(sender)) return controlDenied('설정 창에서만 지도 중심을 이동할 수 있습니다.');
  return await centerHoyolabMap(true);
}

function handleHoyolabMapFollow(payload: unknown, sender?: Electron.WebContents): unknown {
  if (!isControlSender(sender)) return controlDenied('설정 창에서만 위치 추적을 전환할 수 있습니다.');
  const enabled = readEnabledPayload(payload, '위치 추적 설정 값 오류');
  if (!enabled.ok) return { ok: false, error: enabled.error };
  try { S.persist.setSetting(HOYOLAB_MAP_FOLLOW_SETTING, enabled.value); } catch (error) {
    logIpcFailure(S.db, 'ipc', 'hoyolab_map:follow', error);
    return { ok: false, error: String(error) };
  }
  if (enabled.value) applyHoyolabMapFollow(true);
  broadcastHoyolabMapState(true);
  return { ok: true, follow: enabled.value };
}

function handleHoyolabManagerOpen(_payload: unknown, sender?: Electron.WebContents): unknown {
  if (!isControlSender(sender)) return controlDenied('설정 창에서만 HoYoLAB 관리 창을 열 수 있습니다.');
  return openHoyolabManagerWindow(true);
}

function handleHoyolabMapOpacity(payload: unknown, sender?: Electron.WebContents): unknown {
  if (!isControlSender(sender)) return controlDenied('설정 창에서만 지도 창 투명도를 바꿀 수 있습니다.');
  const raw = isRecord(payload) ? payload.opacity : undefined;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return controlDenied('지도 창 투명도 값이 올바르지 않습니다.');
  const opacity = sanitizeHoyolabMapOpacity(raw);
  try { S.persist.setSetting(HOYOLAB_MAP_OPACITY_SETTING, opacity); } catch (error) {
    logIpcFailure(S.db, 'ipc', 'hoyolab_map:opacity', error);
    return { ok: false, error: String(error) };
  }
  const win = S.hoyolabMapWin;
  if (win && !win.isDestroyed()) applyHoyolabMapOpacity(win, opacity);
  broadcastHoyolabMapState(true);
  return { ok: true, opacity };
}

function handleHoyolabMapSize(payload: unknown, sender?: Electron.WebContents): unknown {
  if (!isControlSender(sender)) return controlDenied('설정 창에서만 지도 창 크기를 바꿀 수 있습니다.');
  const raw = isRecord(payload) ? payload.width : undefined;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return controlDenied('지도 창 크기 값이 올바르지 않습니다.');
  return resizeHoyolabMapToWidth(raw);
}

function handleHoyolabMapSizePreview(payload: unknown, sender?: Electron.WebContents): unknown {
  if (!isControlSender(sender)) return controlDenied('설정 창에서만 지도 창 크기를 조절할 수 있습니다.');
  if (isRecord(payload) && payload.show !== undefined && typeof payload.show !== 'boolean') {
    return controlDenied('지도 창 크기 미리보기 값이 올바르지 않습니다.');
  }
  if (isRecord(payload) && payload.show === false) {
    clearHoyolabMapSizePreview();
    syncHoyolabMapVisibility();
  } else {
    showHoyolabMapSizePreview(2500);
  }
  broadcastHoyolabMapState(true);
  return { ok: true };
}

function handleHoyolabMapResetBounds(_payload: unknown, sender?: Electron.WebContents): unknown {
  if (!isControlSender(sender)) return controlDenied('설정 창에서만 창 위치를 초기화할 수 있습니다.');
  return resetHoyolabMapBounds();
}

async function handleHoyolabMapAccount(_payload: unknown, sender?: Electron.WebContents): Promise<unknown> {
  if (!isControlSender(sender)) return controlDenied('설정 창에서만 로그인 상태를 확인할 수 있습니다.');
  const ready = await ensureHoyolabManagerReady();
  if (!ready.ok) return controlDenied(ready.error ?? 'HoYoLAB 지도 페이지가 준비되지 않았습니다.');
  return refreshHoyolabMapAccount('manual');
}

function handleHoyolabMapReload(_payload: unknown, sender?: Electron.WebContents): unknown {
  if (!isControlSender(sender)) return controlDenied('설정 창에서만 지도 페이지를 새로고침할 수 있습니다.');
  const wc = hoyolabWebContents();
  if (!wc) return controlDenied('HoYoLAB 지도 창이 열려 있지 않습니다.');
  wc.reload();
  return { ok: true };
}

export function buildHoyolabMapHandlers(): Record<string, (payload: unknown, sender?: Electron.WebContents) => Promise<unknown> | unknown> {
  return {
    'hoyolab_map:status': hoyolabMapStatePayload,
    'hoyolab_map:toggle': handleHoyolabMapToggle,
    'hoyolab_map:interaction': handleHoyolabMapInteraction,
    'hoyolab_map:focus_now': handleHoyolabMapFocusNow,
    'hoyolab_map:follow': handleHoyolabMapFollow,
    'hoyolab_manager:open': handleHoyolabManagerOpen,
    'hoyolab_map:opacity': handleHoyolabMapOpacity,
    'hoyolab_map:size': handleHoyolabMapSize,
    'hoyolab_map:size_preview': handleHoyolabMapSizePreview,
    'hoyolab_map:reset_bounds': handleHoyolabMapResetBounds,
    'hoyolab_map:account': handleHoyolabMapAccount,
    'hoyolab_map:reload': handleHoyolabMapReload,
  };
}
