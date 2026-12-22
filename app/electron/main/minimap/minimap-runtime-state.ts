// 미니맵 표시/설정/입력 상태 판정.
import { app } from 'electron';
import type { MarkerRow, MinimapRoster, MinimapSettingsState } from '../../main-types';
import { anyMarkerHitAtPoint } from '../../map/marker-geometry';
import { S } from '../../main-state';
import { MINIMAP_FPS_DEFAULT, clampMinimapFps } from '../../map/minimap/fps';

/** 커서(오버레이 로컬 DIP)가 현재 미니맵 마커 히트 영역 위인지. */
export function minimapCursorOverMarker(local: { x: number; y: number }): boolean {
  const roster = S.minimapRoster;
  if (!roster) return false;
  return anyMarkerHitAtPoint(
    roster.markers,
    { minimap: true, markerSize: roster.markerSize, shift: S.minimapRosterShift },
    local,
    // renderer가 숨긴(원 밖) 마커는 클릭 대상이 아니다.
    (m) => minimapRosterMarkerVisible(roster, m),
  );
}

export function minimapRosterMarkerVisible(roster: MinimapRoster, m: MarkerRow, shift = S.minimapRosterShift): boolean {
  const limit = roster.circleDip.radius - roster.half - 1;
  if (!(limit > 0)) return false;
  const x = m.x + shift.x, y = m.y + shift.y;
  return Math.hypot(x - roster.circleDip.x, y - roster.circleDip.y) <= limit;
}

export function isMinimapInputMode(): boolean {
  // 배율 보정을 위해 설정 창이 활성화된 동안에는 마커를 보여 주기만 하고,
  // 게임으로 돌아간 뒤에만 Command+클릭 입력을 받는다.
  return S.gameWindowActive && minimapDataActive() && S.overlayVisible;
}

function minimapBaseActive(): boolean {
  return S.startRequested && !S.mapOpen && minimapSettings().enabled && minimapPoseAvailable();
}

export function minimapDataActive(): boolean {
  // 지도 닫힘 지형 확인이 끝나기 전에는 옛 앵커의 마커를 표시하지 않는다.
  if (S.minimapCloseVerifyPending) return false;
  // 정상 게임 창이 활성일 때, 또는 설정 창에서 보정하는 동안(게임 창이 가려져도).
  return minimapBaseActive() && (S.gameWindowReady || minimapCalibrationHold());
}

export function minimapCalibrationHold(): boolean {
  return !S.mapOpen && settingsWindowFocused() && selectedGameProcessAlive() && S.startRequested &&
    (S.minimapHoldUntil === 0 || Date.now() < S.minimapHoldUntil) &&
    minimapSettings().enabled && minimapPoseAvailable();
}

interface MinimapSettingsRaw {
  enabled?: boolean;
  auto?: boolean;
  dynamicScale?: boolean;
  placeCache?: boolean;
  fps?: number;
  scaleByMap?: Record<string, unknown>;
}

function isMinimapSettingsRaw(value: unknown): value is MinimapSettingsRaw {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const raw = value as Record<string, unknown>;
  for (const key of ['enabled', 'auto', 'dynamicScale', 'placeCache']) {
    if (raw[key] !== undefined && typeof raw[key] !== 'boolean') return false;
  }
  if (raw.fps !== undefined && (typeof raw.fps !== 'number' || !Number.isFinite(raw.fps))) return false;
  if (raw.scaleByMap !== undefined) {
    if (!raw.scaleByMap || typeof raw.scaleByMap !== 'object' || Array.isArray(raw.scaleByMap)) return false;
  }
  return true;
}

function readScaleByMap(raw: Record<string, unknown> | undefined): Record<string, number> {
  const scaleByMap: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw ?? {})) {
    // 1920px 기준 저장값이므로 4K 캡처에서는 실제 배율의 2배까지 나올 수 있다. (기준 폭 1920)
    if (Number.isFinite(value) && Number(value) > .05 && Number(value) <= 32) scaleByMap[key] = Number(value);
  }
  return scaleByMap;
}

function buildMinimapSettings(raw: { enabled?: boolean; auto?: boolean; dynamicScale?: boolean; placeCache?: boolean; fps?: number; scaleByMap?: Record<string, unknown> } | undefined): MinimapSettingsState {
  return {
    enabled: raw?.enabled !== false,
    // 자동 크기 맞추기는 항상 켜짐. 예전 설정에 auto:false가 남아 있어도 무시한다.
    auto: true,
    dynamicScale: raw?.dynamicScale !== false,
    // Phase 1은 개발 빌드에서만 기본 활성화하고, 패키지 빌드는 opt-in이다.
    placeCache: typeof raw?.placeCache === 'boolean' ? raw.placeCache : !app.isPackaged,
    fps: clampMinimapFps(raw?.fps ?? MINIMAP_FPS_DEFAULT),
    scaleByMap: readScaleByMap(raw?.scaleByMap),
  };
}

export function minimapSettings(): MinimapSettingsState {
  if (!S.minimapSettingsCache) {
    const raw = S.persist.getSettingValidated<MinimapSettingsRaw>('minimap', { enabled: true, auto: true, fps: MINIMAP_FPS_DEFAULT, scaleByMap: {} }, isMinimapSettingsRaw);
    S.minimapSettingsCache = buildMinimapSettings(raw);
  }
  return S.minimapSettingsCache;
}

export function settingsWindowFocused(): boolean {
  return Boolean(S.mainWin && !S.mainWin.isDestroyed() && S.mainWin.isVisible() && S.mainWin.isFocused());
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM도 프로세스가 존재한다는 뜻이다.
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** 선택한 게임 프로세스가 아직 살아 있는지(창이 다른 Space로 가려져도 보정 유지). */
export function selectedGameProcessAlive(): boolean {
  const pid = S.selectedWindow?.pid;
  if (!Number.isSafeInteger(pid) || !pid || pid <= 0) return false;
  const now = Date.now();
  if (S.selectedPidAliveCache.pid === pid && now - S.selectedPidAliveCache.at < S.PID_ALIVE_CACHE_MS) return S.selectedPidAliveCache.alive;
  const alive = processExists(pid);
  S.selectedPidAliveCache = { pid, at: now, alive };
  return alive;
}

function minimapRecentCloseGrace(): boolean {
  return S.minimapMapClosedAt > 0 && Date.now() - S.minimapMapClosedAt < S.MINIMAP_CLOSE_GRACE_MS;
}

/** 설정 창에서 배율을 맞추는 동안에는 게임 창이 비활성·가려져도 마지막 앵커/포즈를 유지한다. */
export function minimapPoseAvailable(): boolean {
  // 지도 닫힘 직후 쿨다운(visible=false)에는 엔진의 첫 미니맵 프레임이 아직
  // 없지만, 지도가 열린 동안 플레이어는 이동하지 않았으므로 직전 포즈가 유효하다.
  const visible = S.minimapVisible || minimapRecentCloseGrace();
  return S.minimapAnchor !== null && visible && !S.minimapLost && S.minimapCircleDip !== null && S.minimapTrack !== null;
}

