import { contextBridge, ipcRenderer } from 'electron';

// 제한된 preload IPC: 정해진 채널만 노출, 임의 문자열 채널은 전달하지 않는다.
let profileEpoch = 0;
ipcRenderer.on('profile:changed', (_e, state) => { profileEpoch = state.profileEpoch; });
const INPUT_API = {
  onGameWindows: (cb:(v:unknown)=>void)=>{const l=(_e:unknown,v:unknown)=>cb(v);ipcRenderer.on('game:windows',l);return ()=>ipcRenderer.removeListener('game:windows',l);},
  onCapture: (cb: (v: unknown) => void) => {
    const l=(_e:unknown,v:unknown)=>cb(v);ipcRenderer.on('capture:status',l);
    return ()=>ipcRenderer.removeListener('capture:status',l);
  },
  onCounts: (cb: (v: unknown) => void) => {
    const l = (_e: unknown, v: unknown) => cb(v);
    ipcRenderer.on('counts:set',l);
    return () => ipcRenderer.removeListener('counts:set',l);
  },
  onProfile: (cb: (v: unknown) => void) => {
    const l = (_e: unknown, v: unknown) => cb(v);
    ipcRenderer.on('profile:changed', l);
    return () => ipcRenderer.removeListener('profile:changed', l);
  },
  // 클릭 대상 rect 등록(오버레이 로컬 DIP, 클리핑 통과분) + 등록된 마커 정체 집합
  setTargets: (payload: { rects: Array<{ x: number; y: number; width: number; height: number }>; markerKeys: string[]; occlusions?: Array<{ x: number; y: number; width: number; height: number }> }) =>
    ipcRenderer.send('overlay:input_targets', payload),
  setReady: () => ipcRenderer.send('overlay:ready'),
  onState: (cb: (s: { armed: boolean; healthy: boolean; receiving: boolean; chord?: string; chordMask?: number; clickMode?: boolean }) => void) => {
    const l = (_e: unknown, s: { armed: boolean; healthy: boolean; receiving: boolean; chord?: string; chordMask?: number; clickMode?: boolean }) => cb(s);
    ipcRenderer.on('overlay:state', l);
    return () => ipcRenderer.removeListener('overlay:state', l);
  },
  onCollapse: (cb: (v: boolean) => void) => {
    const l = (_e: unknown, v: boolean) => cb(v);
    ipcRenderer.on('panel:collapse', l);
    return () => ipcRenderer.removeListener('panel:collapse', l);
  },
  onSettings: (cb: (v: unknown) => void) => {
    const l = (_e: unknown, v: unknown) => cb(v);
    ipcRenderer.on('panel:settings', l);
    return () => ipcRenderer.removeListener('panel:settings', l);
  },
  onMarkers: (cb: (v: unknown) => void) => {
    const l = (_e: unknown, v: unknown) => cb(v);
    ipcRenderer.on('markers:set', l);
    return () => ipcRenderer.removeListener('markers:set', l);
  },
  // 미니맵 마커 로스터 전체를 이동시키는 경량 per-frame 메시지.
  // React/Zustand를 거치지 않고 MarkerCanvas가 ref로 직접 적용한다.
  onMarkersShift: (cb: (v: unknown) => void) => {
    const l = (_e: unknown, v: unknown) => cb(v);
    ipcRenderer.on('markers:shift', l);
    return () => ipcRenderer.removeListener('markers:shift', l);
  },
  onFilters: (cb: (v: unknown) => void) => {
    const l = (_e: unknown, v: unknown) => cb(v);
    ipcRenderer.on('filters:set', l);
    return () => ipcRenderer.removeListener('filters:set', l);
  },
  onPanelTab: (cb: (v: unknown) => void) => {
    const l = (_e: unknown, v: unknown) => cb(v);
    ipcRenderer.on('panel:tab', l);
    return () => ipcRenderer.removeListener('panel:tab', l);
  },
  onLocation: (cb: (v: unknown) => void) => {
    const l = (_e: unknown, v: unknown) => cb(v);
    ipcRenderer.on('engine:location', l);
    return () => ipcRenderer.removeListener('engine:location', l);
  },
  onEngineStatus: (cb: (v: unknown) => void) => {
    const l = (_e: unknown, v: unknown) => cb(v);
    ipcRenderer.on('engine:status', l);
    return () => ipcRenderer.removeListener('engine:status', l);
  },
  onGameContent: (cb: (v: unknown) => void) => {
    const l = (_e: unknown, v: unknown) => cb(v);
    ipcRenderer.on('game:content', l);
    return () => ipcRenderer.removeListener('game:content', l);
  },
  onMapState: (cb: (v: unknown) => void) => {
    const l = (_e: unknown, v: unknown) => cb(v);
    ipcRenderer.on('engine:map', l);
    return () => ipcRenderer.removeListener('engine:map', l);
  },
  onMinimap: (cb: (v: unknown) => void) => {
    const l = (_e: unknown, v: unknown) => cb(v);
    ipcRenderer.on('minimap:state', l);
    return () => ipcRenderer.removeListener('minimap:state', l);
  },
  onHoyolabMap: (cb: (v: unknown) => void) => {
    const l = (_e: unknown, v: unknown) => cb(v);
    ipcRenderer.on('hoyolab_map:state', l);
    return () => ipcRenderer.removeListener('hoyolab_map:state', l);
  },
};

const API = {
  input: INPUT_API,
  invoke: <T = unknown>(channel: string, payload?: unknown): Promise<T> => {
    const allowed = new Set([
      'profiles:create', 'profiles:switch', 'profiles:rename', 'profiles:backup', 'profiles:export_file', 'profiles:import_file',
      'game:preview_enabled', 'game:thumbnails', 'capture:status', 'overlay:test', 'app:quit', 'app:info', 'state:get', 'debug:capture_overlay', 'filters:set', 'filters:set_all', 'panel:collapse', 'panel:settings', 'minimap:settings', 'minimap:anchor_now', 'minimap:place_cache_clear', 'map_calibration:settings', 'map_calibration:clear',
      'extension:install', 'extension:open_folder', 'extension:status',
      'update:check', 'update:download', 'update:status', 'update:cancel', 'update:apply', 'update:open_release',
      'collected:set', 'collected:batch', 'favorites:set', 'undo',
      'game:window_select', 'game:window_list', 'capture:start', 'capture:stop', 'capture:source',
      'recognition:catalog', 'recognition:layer', 'floor:set', 'map:select', 'logs:recent',
      'performance:rendered', 'markers:current', 'markers:input', 'hoyolab:detail', 'labels:list', 'sync:connect', 'sync:refresh', 'sync:diff', 'sync:apply_remote', 'sync:push_all', 'sync:flush', 'sync:follow', 'sync:focus_now', 'sync:filters_pull', 'sync:filters_push',
      'hoyolab_map:status', 'hoyolab_map:toggle', 'hoyolab_map:interaction', 'hoyolab_map:focus_now', 'hoyolab_map:follow', 'hoyolab_map:extension_account', 'hoyolab_map:opacity', 'hoyolab_map:size', 'hoyolab_map:size_preview', 'hoyolab_map:import_session', 'hoyolab_map:reset_bounds', 'hoyolab_map:account', 'hoyolab_map:reload',
      'import:progress', 'export:progress', 'panel:input', 'shortcuts:set', 'input:set_click_mode',
    ]);
    if (!allowed.has(channel)) return Promise.reject(new Error(`허용되지 않은 IPC 채널: ${channel}`));
    const scoped = /^(profiles:|filters:|panel:|collected:|favorites:|markers:input$|undo$|import:|export:|sync:(connect|diff|apply_remote|push_all|flush)$)/.test(channel);
    return ipcRenderer.invoke(channel, scoped ? {__genshinOverlayProfile:profileEpoch,payload} : payload).then(result => {
      if (channel === 'state:get' && typeof result?.profileEpoch === 'number') profileEpoch = Math.max(profileEpoch,result.profileEpoch);
      return result;
    });
  },
};

contextBridge.exposeInMainWorld('genshinOverlay', API);
export type GenshinOverlayBridge = typeof API;
