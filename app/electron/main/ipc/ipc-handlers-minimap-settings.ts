// IPC 핸들러: 미니맵 설정 저장/장소 캐시 삭제 채널.
import fs from 'node:fs';
import path from 'node:path';
import { log } from '../../data/db';
import { minimapScaleToReference, minimapScaleKey } from '../../map/minimap/scale';
import { broadcastMinimapState, minimapStatePayload } from '../minimap/minimap-state-payload';
import { minimapCaptureWidth } from '../minimap/minimap-pose-projection';
import { broadcast } from '../overlay/broadcast';
import { minimapDataActive, minimapSettings } from '../minimap/minimap-runtime-state';
import { clearMinimapRoster, invalidateMarkerDataCaches, pushMarkers } from '../minimap/minimap-roster-push';
import { notifyEngineMinimapAnchor } from '../minimap/engine-anchor-sync';
import { hideOverlay, showOverlay } from '../overlay/overlay-visibility';
import { publishCaptureDiagnostics } from '../overlay/capture-diagnostics';
import { clearOverlayInputTargets } from '../overlay/overlay-input-targets';
import { saveMinimapSettings } from '../minimap/minimap-settings-apply';
import type { MinimapSettingsState } from '../../main-types';
import { S } from '../../main-state';

interface MinimapSettingsPatch {
  enabled?: unknown;
  auto?: unknown;
  dynamicScale?: unknown;
  placeCache?: unknown;
  scale?: unknown;
}

const MIN_MINIMAP_SCALE = 0.1;
const MAX_MINIMAP_SCALE = 8;

function readMinimapBoolean(value: unknown, fallback: boolean, errorMessage: string): { ok: true; value: boolean } | { ok: false; error: string } {
  if (value === undefined) return { ok: true, value: fallback };
  if (typeof value !== 'boolean') return { ok: false, error: errorMessage };
  return { ok: true, value };
}

function parseMinimapSettingsPatch(p: MinimapSettingsPatch): { error: string } | { settings: MinimapSettingsState } {
  const cur = minimapSettings();
  const enabled = readMinimapBoolean(p.enabled, cur.enabled, '미니맵 사용 값 오류');
  if (!enabled.ok) return { error: enabled.error };
  const auto = readMinimapBoolean(p.auto, cur.auto, '미니맵 자동 보정 값 오류');
  if (!auto.ok) return { error: auto.error };
  const dynamicScale = readMinimapBoolean(p.dynamicScale, cur.dynamicScale, '미니맵 동적 배율 보정 값 오류');
  if (!dynamicScale.ok) return { error: dynamicScale.error };
  const placeCache = readMinimapBoolean(p.placeCache, cur.placeCache, '미니맵 장소 캐시 값 오류');
  if (!placeCache.ok) return { error: placeCache.error };
  return { settings: { enabled: enabled.value, auto: auto.value, dynamicScale: dynamicScale.value, placeCache: placeCache.value, scaleByMap: { ...cur.scaleByMap } } };
}

function updateAutoStatusWithoutScale(p: MinimapSettingsPatch, settings: MinimapSettingsState): void {
  if (!settings.auto) S.minimapAutoStatus = { state: 'off' };
  else if (p.auto === true) S.minimapAutoStatus = { state: 'idle' };
}

function validateMinimapScaleValue(value: number): string | null {
  if (!Number.isFinite(value) || value < MIN_MINIMAP_SCALE || value > MAX_MINIMAP_SCALE) return '미니맵 배율은 0.1~8 사이여야 합니다';
  return null;
}

function resolveMinimapScaleTarget(): { mapId: number; floor: number | null } | { error: string } {
  const mapId = S.minimapAnchor?.mapId ?? S.currentMapId ?? S.manualMapId;
  if (mapId === null) return { error: '미니맵 배율을 저장할 지도가 없습니다. 먼저 큰 지도를 열어 주세요.' };
  const floor = S.minimapAnchor?.floor ?? (S.mapOpen ? S.lastFloor : null);
  return { mapId, floor };
}

function storeMinimapScale(value: number, mapId: number, floor: number | null, settings: MinimapSettingsState): string | null {
  const stored = minimapScaleToReference(value, minimapCaptureWidth());
  if (stored === null) return '미니맵 배율을 저장할 수 없습니다';
  settings.scaleByMap[minimapScaleKey(mapId, floor)] = S.roundScale(stored);
  log(S.db, 'info', 'minimap', `배율 저장 map=${mapId} floor=${floor ?? '-'} scale=${value.toFixed(3)} stored=${S.roundScale(stored)}`);
  S.minimapAutoStatus = { state: 'manual', scale: value, reason: null, at: Date.now() };
  return null;
}

function applyMinimapScaleSetting(p: MinimapSettingsPatch, settings: MinimapSettingsState): string | null {
  if (p.scale === undefined) {
    updateAutoStatusWithoutScale(p, settings);
    return null;
  }
  if (typeof p.scale !== 'number' || !Number.isFinite(p.scale)) return '미니맵 배율은 숫자여야 합니다';
  const value = p.scale;
  const rangeError = validateMinimapScaleValue(value);
  if (rangeError) return rangeError;
  const target = resolveMinimapScaleTarget();
  if ('error' in target) return target.error;
  return storeMinimapScale(value, target.mapId, target.floor, settings);
}

function refreshMinimapOverlayAfterSettings(): void {
  if (!S.mapOpen) {
    if (minimapDataActive()) {
      showOverlay();
      pushMarkers(false);
      return;
    }
    hideOverlay();
    clearMinimapRoster();
    clearOverlayInputTargets();
    S.currentMarkers = [];
    S.rosterSignature = '';
    broadcast('markers:set', []);
    return;
  }
  pushMarkers(false);
}

function updateMinimapSettingsFromPatch(p: MinimapSettingsPatch): string | null {
  const parsed = parseMinimapSettingsPatch(p);
  if ('error' in parsed) return parsed.error;
  const settings = parsed.settings;
  const scaleError = applyMinimapScaleSetting(p, settings);
  if (scaleError) return scaleError;
  saveMinimapSettings(settings);
  notifyEngineMinimapAnchor(S.minimapAnchorSource, true);
  invalidateMarkerDataCaches();
  broadcastMinimapState();
  refreshMinimapOverlayAfterSettings();
  return null;
}

function clearMinimapPlaceCache(): { error: string } | { ok: true; entries: 0 } {
  const client = S.engineHandleRef?.client;
  const entries = S.minimapPlaceStats?.entries ?? 0;
  if (client?.connected) {
    client.clearMinimapPlaces();
  } else {
    // 엔진이 아직 연결되지 않았으면 앱이 직접 캐시 디렉터리를 비운다.
    try {
      fs.rmSync(path.join(S.userDataDir, 'minimap-places'), { recursive: true, force: true });
    } catch (err) {
      return { error: `장소 캐시 삭제 실패: ${String(err)}` };
    }
  }
  S.minimapPlaceStats = {
    entries: 0,
    lookups: S.minimapPlaceStats?.lookups ?? 0,
    hits: S.minimapPlaceStats?.hits ?? 0,
    restores: S.minimapPlaceStats?.restores ?? 0,
    last_reason: 'manual',
    disk: Boolean(client?.connected),
  };
  S.minimapPlaceStatsSignature = JSON.stringify(S.minimapPlaceStats);
  broadcastMinimapState();
  log(S.db, 'info', 'minimap', `장소 캐시 삭제 entries=${entries} via=${client?.connected ? 'engine' : 'disk'}`);
  return { ok: true, entries: 0 };
}

function handleMinimapSettings(payload: unknown): unknown {
  const p = payload as MinimapSettingsPatch | null;
  if (!p || typeof p !== 'object') return { error: '미니맵 설정 형식 오류' };
  const error = updateMinimapSettingsFromPatch(p);
  if (error) return { error };
  publishCaptureDiagnostics();
  return { ok: true, ...minimapStatePayload() };
}

export function buildMinimapSettingsHandlers(): Record<string, (payload: unknown, sender?: Electron.WebContents) => Promise<unknown> | unknown> {
  return {
    'minimap:settings': handleMinimapSettings,
    'minimap:place_cache_clear': clearMinimapPlaceCache,
  };
}
