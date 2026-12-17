// 설정/제어 렌더러용 전체 상태 스냅샷 구성.
import { hoyolabMapStatePayload } from '../hoyolab/window/hoyolab-map-state';
import { captureOverlayEnabled } from '../overlay/overlay-settings';
import { calibrationStatePayload } from './calibration/calibration-state';
import { captureSnapshot } from '../overlay/capture-diagnostics';
import { inputSnapshot } from '../overlay/overlay-input';
import { minimapStatePayload } from '../minimap/minimap-state-payload';
import { panelPreferences } from '../panel/panel-preferences';
import { S } from '../../main-state';

export function buildStateSnapshot(): Record<string, unknown> {
  const countsMapId = S.currentMapId ?? S.manualMapId;
  return {
    profile: S.persist.profile(), profiles: S.persist.profiles(), profileEpoch: S.profileEpoch,
    capture: captureSnapshot(),
    engine: { state: S.engineState, detail: S.engineDetail, started: S.startRequested, source: S.currentSource, selected_pid: S.selectedPid },
    map: { open: S.mapOpen, located: S.mapLocated, zoom: S.latestLocation?.zoom ?? null, marker_zoom_scale: S.markerZoomScale, floor: S.lastFloor, map_id: S.currentMapId },
    sync: S.sync.status,
    debug: { captureOverlay: captureOverlayEnabled() },
    browserFollow: S.persist.getSetting('browser.follow_game', false),
    hoyolabMap: hoyolabMapStatePayload(),
    gameWindows: S.gameWindowsService.list(),
    filters: Object.fromEntries(S.persist.getLabelFilters()),
    collapsed: S.persist.getSetting('panel.collapsed', false),
    panel: panelPreferences(),
    // 실제 등록에 성공해 확정된 키를 권위값으로 보고한다(저장된 '의도'가 등록 실패한 케이스 제외).
    shortcuts: S.registeredShortcuts ?? S.persist.getSetting('shortcuts.global', { toggle: 'CommandOrControl+Alt+O', quit: 'CommandOrControl+Alt+Shift+O' }),
    input: inputSnapshot(),
    counts: countsMapId != null ? { total: S.persist.markerCountByMap(countsMapId), collected: S.persist.getCollected(countsMapId).size } : null,
    minimap: { ...minimapStatePayload(), map_open: S.mapOpen, map_located: S.mapLocated, capture: S.startRequested },
    calibration: calibrationStatePayload(),
    markerCount: S.currentMarkers.length,
  };
}

export function buildProfileChangedPayload(): Record<string, unknown> {
  return { ...buildStateSnapshot(), markers: S.currentMarkers };
}
