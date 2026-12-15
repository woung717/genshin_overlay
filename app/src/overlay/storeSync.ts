// main → renderer 이벤트 구독을 zustand store로 연결하는 순수 배선 모듈.
// OverlayApp 등 렌더러 진입점에서 한 번만 호출한다(초기화 중복 금지).
// 경쟁 방지: 채널별 revision gate — 이벤트 수신이 snapshot 응답 도착보다 늦었으면
// snapshot이 최신 이벤트를 덮지 않는다. snapshot에 없는 필드는 기존 store를 지우지 않는다.
// 테스트: tests/store-sync.test.ts — snapshot/이벤트/해제 경쟁 + deferred 응답.
import { bridge } from '../bridge';
import {projectMarkerDip,type Affine6,type Scale} from '../../electron/projection';
import {HOYOLAB_MAP_MAX_WIDTH,HOYOLAB_MAP_MIN_WIDTH} from '../../electron/hoyolab-map';
import { useApp, type AppState, type HoyolabMapState, type LabelMeta, type MarkerItem, type MinimapState } from '../store';

/** preload INPUT_API와 동일한 모양의 구독 가능 브리지(테스트에서 fake로 대체). */
export interface WirableBridge {
  invoke: <T = unknown>(channel: string, payload?: unknown) => Promise<T>;
  input: {
    onGameWindows?: (cb:(v:unknown)=>void)=>()=>void;
    onCapture?: (cb:(v:unknown)=>void)=>()=>void;
    onCounts?: (cb: (v: unknown) => void) => () => void;
    onProfile?: (cb: (v: unknown) => void) => () => void;
    onState: (cb: (s: { armed: boolean; healthy: boolean; receiving: boolean; chord?: string; chordMask?: number; clickMode?: boolean; state?: number }) => void) => () => void;
    onCollapse: (cb: (v: boolean) => void) => () => void;
    onSettings: (cb: (v: unknown) => void) => () => void;
    onMarkers: (cb: (v: unknown) => void) => () => void;
    onFilters: (cb: (v: unknown) => void) => () => void;
    onPanelTab: (cb: (v: unknown) => void) => () => void;
    onLocation: (cb: (v: unknown) => void) => () => void;
    onEngineStatus: (cb: (v: unknown) => void) => () => void;
    onGameContent: (cb: (v: unknown) => void) => () => void;
    onMapState: (cb: (v: unknown) => void) => () => void;
    onMinimap?: (cb: (v: unknown) => void) => () => void;
    onHoyolabMap?: (cb: (v: unknown) => void) => () => void;
  };
}

function sanitizeMinimap(v: unknown): MinimapState {
  const m = v && typeof v === 'object' ? v as Partial<MinimapState> : {};
  const c = m.circle;
  const circle = c && ['x', 'y', 'radius'].every(k => typeof (c as unknown as Record<string, unknown>)[k] === 'number' && Number.isFinite((c as unknown as Record<string, number>)[k])) && c.radius > 0
    ? { x: c.x, y: c.y, radius: c.radius }
    : null;
  const rawCal = m.calibration;
  const calState = rawCal && ['idle', 'applied', 'failed', 'manual', 'off'].includes(String(rawCal.state))
    ? rawCal.state as NonNullable<MinimapState['calibration']>['state']
    : 'idle';
  const calibration = {
    state: calState,
    scale: Number.isFinite(rawCal?.scale) ? Number(rawCal?.scale) : null,
    inliers: Number.isFinite(rawCal?.inliers) ? Number(rawCal?.inliers) : null,
    score: Number.isFinite(rawCal?.score) ? Number(rawCal?.score) : null,
    reason: typeof rawCal?.reason === 'string' ? rawCal.reason : null,
    at: Number.isFinite(rawCal?.at) ? Number(rawCal?.at) : null,
  };
  const rawPlace = m.place_cache;
  const placeCache = rawPlace && typeof rawPlace === 'object'
    && ['entries', 'lookups', 'hits', 'restores'].every((key) => Number.isFinite((rawPlace as unknown as Record<string, unknown>)[key]))
    ? {
      entries: Math.max(0, Math.round(Number(rawPlace.entries))),
      lookups: Math.max(0, Math.round(Number(rawPlace.lookups))),
      hits: Math.max(0, Math.round(Number(rawPlace.hits))),
      restores: Math.max(0, Math.round(Number(rawPlace.restores))),
      last_reason: typeof rawPlace.last_reason === 'string' ? rawPlace.last_reason : undefined,
      disk: rawPlace.disk === true,
    }
    : null;
  return {
    enabled: m.enabled !== false,
    auto: m.auto !== false,
    dynamicScale: m.dynamicScale !== false,
    placeCache: m.placeCache === true,
    place_cache: placeCache,
    calibration,
    active: Boolean(m.active),
    anchored: Boolean(m.anchored),
    anchor_map_id: typeof m.anchor_map_id === 'number' ? m.anchor_map_id : null,
    anchor_floor: Number.isSafeInteger(m.anchor_floor) && Number(m.anchor_floor) > 0 ? Number(m.anchor_floor) : null,
    anchor_source: m.anchor_source === 'player' || m.anchor_source === 'center' || m.anchor_source === 'manual' || m.anchor_source === 'auto' || m.anchor_source === 'place' ? m.anchor_source : null,
    visible: Boolean(m.visible),
    lost: Boolean(m.lost),
    tracking: Boolean(m.tracking),
    circle,
    scale: Number.isFinite(m.scale) && Number(m.scale) > 0 ? Number(m.scale) : 1,
    dx: Number.isFinite(m.dx) ? Number(m.dx) : 0,
    dy: Number.isFinite(m.dy) ? Number(m.dy) : 0,
    visible_markers: Number.isFinite(m.visible_markers) ? Math.max(0, Math.round(Number(m.visible_markers))) : 0,
    calibrating: Boolean(m.calibrating),
    pending: Boolean(m.pending),
    captured_at: typeof m.captured_at === 'number' ? m.captured_at : undefined,
  };
}

const isMarkerList = (v: unknown): v is MarkerItem[] =>
  Array.isArray(v) && v.every((m) => m && typeof m === 'object' && typeof (m as MarkerItem).point_id === 'number');

function sanitizeHoyolabMap(v: unknown): HoyolabMapState {
  const m = v && typeof v === 'object' ? v as Partial<HoyolabMapState> : {};
  const b = m.bounds;
  const bounds = b && ['x', 'y', 'width', 'height'].every((key) => Number.isFinite((b as unknown as Record<string, unknown>)[key]))
    ? { x: Number(b.x), y: Number(b.y), width: Number(b.width), height: Number(b.height) }
    : null;
  const opacity = Number.isFinite(m.opacity)
    ? Math.round(Math.min(1, Math.max(0.3, Number(m.opacity))) * 100) / 100
    : 0.8;
  return {
    enabled: m.enabled === true,
    open: m.open === true,
    visible: m.visible === true,
    follow: m.follow !== false,
    manager_open: m.manager_open === true,
    manager_visible: m.manager_visible === true,
    manager_ready: m.manager_ready === true,
    manager_loading: m.manager_loading === true,
    manager_error: typeof m.manager_error === 'string' && m.manager_error ? m.manager_error : null,
    opacity,
    account: typeof m.account === 'string' && m.account ? m.account : null,
    account_name: typeof m.account_name === 'string' && m.account_name ? m.account_name : null,
    session_source: m.session_source === 'manager' ? 'manager' : null,
    page_ready: m.page_ready === true,
    tracking: m.tracking === true,
    interaction: m.interaction === true,
    map_id: Number.isSafeInteger(m.map_id) && Number(m.map_id) > 0 ? Number(m.map_id) : null,
    area_id: Number.isSafeInteger(m.area_id) && Number(m.area_id) >= 0 ? Number(m.area_id) : null,
    area_name: typeof m.area_name === 'string' && m.area_name ? m.area_name : null,
    floor: Number.isSafeInteger(m.floor) && Number(m.floor) > 0 ? Number(m.floor) : null,
    last_center_at: Number.isFinite(m.last_center_at) ? Number(m.last_center_at) : null,
    last_error: typeof m.last_error === 'string' ? m.last_error : null,
    bounds,
    size_max_width: Number.isFinite(m.size_max_width)
      ? Math.round(Math.min(HOYOLAB_MAP_MAX_WIDTH, Math.max(HOYOLAB_MAP_MIN_WIDTH, Number(m.size_max_width))))
      : HOYOLAB_MAP_MAX_WIDTH,
  };
}

const apply = (patch: Partial<AppState>) => useApp.setState(patch);

/** store 셋터를 이벤트에 연결. 해제 함수를 반환한다(React cleanup용). */
export function wireStore(b: WirableBridge, onSnapshotApplied?: () => void): () => void {
  const offs: Array<() => void> = [];
  let disposed = false;
  let latestPose: {affine:Affine6;scale:Scale;map_id:number|null}|null=null;

  // 채널별 revision: 이벤트는 반드시 rev를 증가시킨다. snapshot은 발송 시점 rev 기록 후
  // 도착 시 자기 필드 rev가 증가해 있으면 폐기한다 → 이벤트가 snapshot을 덮지 않는다.
  let rev = 0;
  const fieldRev = new Map<string, number>();

  const on = (field: string, fn: (cb: (v: unknown) => void) => () => void, cb: (v: unknown) => void): void => {
    fieldRev.set(field, ++rev);
    offs.push(fn((v: unknown) => { if (!disposed) { fieldRev.set(field, ++rev); cb(v); } }));
  };

  if (b.input.onProfile) on('profile', b.input.onProfile, v => {
    const state = v as Partial<AppState>;
    // One authority snapshot for the newly selected profile. Fence every older async snapshot.
    for (const key of ['profile','profiles','profileEpoch','filters','panel','collapsed','markers','counts','sync']) fieldRev.set(key, ++rev);
    apply({profile:state.profile,profiles:state.profiles,profileEpoch:state.profileEpoch,
      filters:state.filters,panel:state.panel,collapsed:state.collapsed,counts:state.counts,sync:state.sync,markers:isMarkerList(state.markers) ? state.markers : []});
  });
  if(b.input.onGameWindows)on('gameWindows',b.input.onGameWindows,v=>apply({gameWindows:v as AppState['gameWindows']}));
  if(b.input.onCapture)on('capture',b.input.onCapture,v=>{const d=v as AppState['capture'];if((d.revision??0)>=(useApp.getState().capture.revision??0))apply({capture:d});});
  if (b.input.onCounts) on('counts',b.input.onCounts,v=>apply({counts:v as AppState['counts']}));
  on('state', b.input.onState, (s) => {
    const st = s as { armed: boolean; healthy: boolean; receiving: boolean; chord?: string; chordMask?: number; clickMode?: boolean; state?: number };
    const patch: Partial<AppState> = { armed: Boolean(st.armed), receiving: Boolean(st.receiving) };
    if (typeof st.chord === 'string' && st.chord) {
      patch.clickChord = st.chord;
      fieldRev.set('input', ++rev);
    }
    if (typeof st.chordMask === 'number' && Number.isInteger(st.chordMask)) patch.chordMask = st.chordMask;
    if (st.clickMode !== undefined) patch.clickMode = Boolean(st.clickMode);
    if (typeof st.state === 'number' && Number.isInteger(st.state)) patch.inputState = st.state;
    apply(patch);
  });
  // revision 키 정책: 'map' 필드 하나가 map.open(개폐)+located/zoom/floor/map_id(위치)를 함께 커버한다.
  // engine:map 과 engine:location 이벤트 둘 다 'map' rev를 올려 snapshot이 어떤 최신 상태도 덮지 않게 한다.
  on('collapsed', b.input.onCollapse, (v) => apply({ collapsed: Boolean(v) }));
  on('panel', b.input.onSettings, (v) => { if (v && typeof v === 'object') apply({ panel: v as AppState['panel'] }); });
  on('markers', b.input.onMarkers, (v) => { apply({ markers: isMarkerList(v) ? v : [] }); });
  on('filters', b.input.onFilters, (v) => {
    // 필터는 main이 권위값(부모-자식 전파 포함)으로 유지한다 — press route로 변경되면 즉시 반영.
    if (v && typeof v === 'object') apply({ filters: v as Record<string, boolean> });
  });
  on('panelTab', b.input.onPanelTab, (v) => {
    // 활성 탭도 press-route의 권위값이다(색상 하이라이트는 store 기준).
    if (v === 'markers' || v === 'settings') apply({ panelTab: v });
  });
  on('map', b.input.onLocation, (v) => {
    const m = v as { located?: boolean; zoom?: number | null; floor?: number | null; map_id?: number | null; affine?:Affine6; scale?:Scale; captured_at?:number;marker_zoom_scale?:number } | null;
    if (!m || typeof m !== 'object') return;
    const located = Boolean(m.located);
    latestPose=located && m.affine && m.scale ? {affine:m.affine,scale:m.scale,map_id:m.map_id??null}:null;
    const cur = useApp.getState();
    const nextMap: AppState['map'] = { ...cur.map, located, zoom: located ? (m.zoom ?? cur.map.zoom) : null };
    if (located) {
      nextMap.marker_zoom_scale=m.marker_zoom_scale??1;
      if (m.floor !== undefined) nextMap.floor = m.floor ?? null;
      nextMap.map_id = m.map_id ?? null;
    }
    nextMap.captured_at=m.captured_at;
    const markers=located && m.affine && m.scale ? cur.markers.map(marker=>{
      if(marker.atlas_x===undefined || marker.atlas_y===undefined)return marker;
      const p=projectMarkerDip({x:marker.atlas_x,y:marker.atlas_y},m.affine!,m.scale!);
      return p ? {...marker,x:p.x,y:p.y}:marker;
    }):cur.markers;
    if(markers.length && latestPose)fieldRev.set('markers',++rev);
    apply({ map: nextMap,markers });
  });
  on('engine', b.input.onEngineStatus, (v) => {
    const s = v as { state?: string; detail?: string } | null;
    if (!s || typeof s !== 'object') return;
    apply({ engine: { state: String(s.state ?? 'idle'), detail: String(s.detail ?? '') } });
  });
  if (b.input.onMinimap) on('minimap', b.input.onMinimap, (v) => apply({ minimap: sanitizeMinimap(v) }));
  if (b.input.onHoyolabMap) on('hoyolabMap', b.input.onHoyolabMap, (v) => apply({ hoyolabMap: sanitizeHoyolabMap(v) }));
  on('gameContent', b.input.onGameContent, (_v) => { /* rect는 메인이 창 bounds를 조정하므로 store엔 반영하지 않는다 */ });
  on('map', b.input.onMapState, (v) => {
    const m = v as { open?: boolean } | null;
    if (!m || typeof m !== 'object') return;
    apply({ map: { ...useApp.getState().map, open: Boolean(m.open) } });
  });

  // 초기 snapshot: state:get(엔진/지도/패널/필터) + markers:current + labels:list.
  // 필드별로 snapshot이 "요청 이후 증가한 이벤트"를 덮는 것을 막기 위해 각 필드에 gate를 거친다.
  const snapRev = rev;
  const setIfCurrent = (field: string, value: unknown, applyFn: (v: unknown) => void): void => {
    const cur = fieldRev.get(field) ?? 0;
    if (cur > snapRev) return; // snapshot 도착 전에 더 최신 이벤트가 이미 적용됨 → 폐기
    applyFn(value);
  };
  void Promise.all([
    b.invoke<Record<string, unknown> | null>('state:get').catch(() => null),
    b.invoke<MarkerItem[]>('markers:current').catch(() => null),
    b.invoke<LabelMeta[]>('labels:list').catch(() => null),
  ]).then(([state, markers, labels]) => {
    if (disposed) return; // 구독 해제 후 도착한 snapshot은 폐기
    if (state && typeof state === 'object') {
      for (const key of ['profile','profiles','profileEpoch'] as const) {
        if (state[key] !== undefined) setIfCurrent(key,state[key], v => apply({[key]:v} as Partial<AppState>));
      }
      if(state.gameWindows !== undefined)setIfCurrent('gameWindows',state.gameWindows,v=>apply({gameWindows:v as AppState['gameWindows']}));
      if(state.minimap !== undefined)setIfCurrent('minimap',state.minimap,v=>apply({minimap:sanitizeMinimap(v)}));
      if(state.hoyolabMap !== undefined)setIfCurrent('hoyolabMap',state.hoyolabMap,v=>apply({hoyolabMap:sanitizeHoyolabMap(v)}));
      if(state.capture !== undefined)setIfCurrent('capture',state.capture,v=>apply({capture:v as AppState['capture']}));
      if (state.engine !== undefined) setIfCurrent('engine', state.engine, (v) => apply({ engine: v as AppState['engine'] }));
      if (state.map !== undefined) setIfCurrent('map', state.map, (v) => apply({ map: v as AppState['map'] }));
      if (state.sync !== undefined) setIfCurrent('sync', state.sync, (v) => apply({ sync: v as AppState['sync'] }));
      if (state.filters !== undefined) setIfCurrent('filters', state.filters, (v) => apply({ filters: v as Record<string, boolean> }));
      if (state.collapsed !== undefined) setIfCurrent('collapsed', state.collapsed, (v) => apply({ collapsed: Boolean(v) }));
      if (state.panel !== undefined) setIfCurrent('panel', state.panel, (v) => apply({ panel: v as AppState['panel'] }));
      const input = state.input as {clickChord?: unknown; clickChordMask?: unknown; clickMode?: unknown} | undefined;
      if (input && typeof input.clickChord === 'string' && input.clickChord) {
        setIfCurrent('input', input, (v) => {
          const info = v as {clickChord: string; clickChordMask?: number; clickMode?: unknown};
          const mask = typeof info.clickChordMask === 'number' && Number.isInteger(info.clickChordMask) ? info.clickChordMask : useApp.getState().chordMask;
          apply({clickChord: info.clickChord, chordMask: mask, clickMode: info.clickMode === true});
        });
      }
      if (state.counts !== undefined) setIfCurrent('counts', state.counts, (v) => apply({ counts: v as AppState['counts'] }));
    }
    if (Array.isArray(markers)) setIfCurrent('markers', markers, (v) => {
      // A pose can arrive while the initial marker snapshot is still in flight.
      // Reproject that snapshot using the newest pose instead of restoring old positions.
      const pose=latestPose;
      const rows=(v as MarkerItem[]).map(marker=>{
        if(!pose || marker.map_id!==pose.map_id || marker.atlas_x===undefined || marker.atlas_y===undefined)return marker;
        const p=projectMarkerDip({x:marker.atlas_x,y:marker.atlas_y},pose.affine,pose.scale);
        return p ? {...marker,x:p.x,y:p.y}:marker;
      });
      apply({markers:rows});
    });
    if (Array.isArray(labels)) setIfCurrent('labels', labels, (v) => apply({ labels: v as LabelMeta[] }));
    onSnapshotApplied?.();
  });

  return () => {
    disposed = true;
    for (const off of offs) { try { off(); } catch { /* noop */ } }
    offs.length = 0;
  };
}

/** 실제 Electron bridge로 배선(오버레이·컨트롤 창 모두). */
export function wireStoreElectron(onSnapshotApplied?: () => void): () => void {
  return wireStore(bridge as unknown as WirableBridge, onSnapshotApplied);
}
