// 설정/제어 렌더러용 전체 상태 스냅샷 구성.
import { hoyolabMapStatePayload } from '../hoyolab/window/hoyolab-map-state';
import { captureOverlayEnabled } from '../overlay/overlay-settings';
import { calibrationStatePayload } from './calibration/calibration-state';
import { captureSnapshot } from '../overlay/capture-diagnostics';
import { inputSnapshot } from '../overlay/overlay-input';
import { minimapStatePayload } from '../minimap/minimap-state-payload';
import { panelPreferences } from '../panel/panel-preferences';
import { isBooleanSetting, isShortcutSettings } from '../../data/persist/persist-base';
import { S } from '../../main-state';

export interface StateSnapshot {
  profile: ReturnType<typeof S.persist.profile>;
  profiles: ReturnType<typeof S.persist.profiles>;
  profileEpoch: typeof S.profileEpoch;
  capture: ReturnType<typeof captureSnapshot>;
  engine: {
    state: typeof S.engineState;
    detail: typeof S.engineDetail;
    started: typeof S.startRequested;
    source: typeof S.currentSource;
    selected_pid: typeof S.selectedPid;
  };
  map: {
    open: typeof S.mapOpen;
    located: typeof S.mapLocated;
    zoom: number | null;
    marker_zoom_scale: typeof S.markerZoomScale;
    floor: typeof S.lastFloor;
    map_id: typeof S.currentMapId;
  };
  sync: typeof S.sync.status;
  debug: { captureOverlay: boolean };
  browserFollow: boolean;
  hoyolabMap: ReturnType<typeof hoyolabMapStatePayload>;
  gameWindows: ReturnType<typeof S.gameWindowsService.list>;
  filters: Record<string, boolean>;
  collapsed: boolean;
  panel: ReturnType<typeof panelPreferences>;
  shortcuts: { toggle?: string; quit?: string };
  input: ReturnType<typeof inputSnapshot>;
  counts: { total: number; collected: number } | null;
  minimap: ReturnType<typeof minimapStatePayload> & {
    map_open: typeof S.mapOpen;
    map_located: typeof S.mapLocated;
    capture: typeof S.startRequested;
  };
  calibration: ReturnType<typeof calibrationStatePayload>;
  markerCount: number;
}

export function buildStateSnapshot(): StateSnapshot {
  const countsMapId = S.currentMapId ?? S.manualMapId;
  return {
    profile: S.persist.profile(), profiles: S.persist.profiles(), profileEpoch: S.profileEpoch,
    capture: captureSnapshot(),
    engine: { state: S.engineState, detail: S.engineDetail, started: S.startRequested, source: S.currentSource, selected_pid: S.selectedPid },
    map: { open: S.mapOpen, located: S.mapLocated, zoom: S.latestLocation?.zoom ?? null, marker_zoom_scale: S.markerZoomScale, floor: S.lastFloor, map_id: S.currentMapId },
    sync: S.sync.status,
    debug: { captureOverlay: captureOverlayEnabled() },
    browserFollow: S.persist.getSettingValidated<boolean>('browser.follow_game', false, isBooleanSetting),
    hoyolabMap: hoyolabMapStatePayload(),
    gameWindows: S.gameWindowsService.list(),
    filters: Object.fromEntries(S.persist.getLabelFilters()),
    collapsed: S.persist.getSettingValidated<boolean>('panel.collapsed', false, isBooleanSetting),
    panel: panelPreferences(),
    // 실제 등록에 성공해 확정된 키를 권위값으로 보고한다(저장된 '의도'가 등록 실패한 케이스 제외).
    shortcuts: S.registeredShortcuts ?? S.persist.getSettingValidated<{ toggle?: string; quit?: string }>('shortcuts.global', { toggle: 'CommandOrControl+Alt+O', quit: 'CommandOrControl+Alt+Shift+O' }, isShortcutSettings),
    input: inputSnapshot(),
    counts: countsMapId != null ? { total: S.persist.markerCountByMap(countsMapId), collected: S.persist.getCollected(countsMapId).size } : null,
    minimap: { ...minimapStatePayload(), map_open: S.mapOpen, map_located: S.mapLocated, capture: S.startRequested },
    calibration: calibrationStatePayload(),
    markerCount: S.currentMarkers.length,
  };
}

export interface ProfileChangedPayload {
  profile: ReturnType<typeof S.persist.profile>;
  profiles: ReturnType<typeof S.persist.profiles>;
  profileEpoch: number;
  filters: Record<string, boolean>;
  panel: ReturnType<typeof panelPreferences>;
  collapsed: boolean;
  markers: typeof S.currentMarkers;
  counts: { total: number; collected: number } | null;
  sync: typeof S.sync.status;
}

export function buildProfileChangedPayload(): ProfileChangedPayload {
  const countsMapId = S.currentMapId ?? S.manualMapId;
  return {
    profile: S.persist.profile(),
    profiles: S.persist.profiles(),
    profileEpoch: S.profileEpoch,
    filters: Object.fromEntries(S.persist.getLabelFilters()),
    panel: panelPreferences(),
    collapsed: S.persist.getSettingValidated<boolean>('panel.collapsed', false, isBooleanSetting),
    markers: S.currentMarkers,
    counts: countsMapId != null ? { total: S.persist.markerCountByMap(countsMapId), collected: S.persist.getCollected(countsMapId).size } : null,
    sync: S.sync.status,
  };
}
