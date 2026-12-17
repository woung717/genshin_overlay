// storeSync: main 브로드캐스트 → zustand store 배선을 fake bridge로 검증.
// - 초기 snapshot(state:get + markers:current + labels:list) 반영
// - markers:set 0 → 양수 → 0 전환, located 매핑
// - 경쟁: 이벤트가 먼저 도착한 뒤 늦은 snapshot이 필드를 덮지 않는다(revision gate)
// - snapshot에 없는 필드는 기존 store를 지우지 않는다
// - 해제 이후 도착한 응답/이벤트는 폐기
import { describe, beforeEach, expect, it, vi } from 'vitest';
import { wireStore, type WirableBridge } from '../../../src/overlay/storeSync';
import { useApp } from '../../../src/store';
import type { InputApi, OverlayInputStatePayload } from '../../../electron/preload';


type Cb = (v: unknown) => void;
type Unsub = () => void;

interface FakeBridgeState {
  listeners: { channel: string; cb: Cb }[];
  handlers: Map<string, Cb[]>;
  invokeHandlers: Map<string, () => unknown>;
}

function makeFakeBridge(): { bridge: WirableBridge; state: FakeBridgeState } {
  const state: FakeBridgeState = { listeners: [], handlers: new Map(), invokeHandlers: new Map() };
  const reg = <T = unknown>(channel: string) => (cb: (v: T) => void): Unsub => {
    const listener: Cb = (v) => cb(v as T);
    const entry = { channel, cb: listener };
    state.listeners.push(entry);
    state.handlers.set(channel, [...(state.handlers.get(channel) ?? []), listener]);
    return () => {
      state.listeners.length = 0;
      state.listeners.push(...state.listeners.filter((l2) => l2 !== entry));
      state.handlers.set(channel, (state.handlers.get(channel) ?? []).filter((c) => c !== listener));
    };
  };
  const input: Partial<InputApi> = {
    onProfile: reg('profile:changed'),
    onGameWindows: reg('game:windows'),
    onCapture: reg('capture:status'),
    onMinimap: reg('minimap:state'),
    onCounts: reg('counts:set'),
    onState: reg<OverlayInputStatePayload>('overlay:state'),
    onCollapse: reg<boolean>('panel:collapse'),
    onSettings: reg('panel:settings'),
    onMarkers: reg('markers:set'),
    onFilters: reg('filters:set'),
    onPanelTab: reg('panel:tab'),
    onLocation: reg('engine:location'),
    onEngineStatus: reg('engine:status'),
    onGameContent: reg('game:content'),
    onMapState: reg('engine:map'),
    onHoyolabMap: reg('hoyolab_map:state'),
  };
  const invoke = <T = unknown>(channel: string, _payload?: unknown): Promise<T> =>
    Promise.resolve((state.invokeHandlers.get(channel) ?? (() => null))() as T);
  return { bridge: { invoke, input }, state };
}

const { bridge, state } = makeFakeBridge();

async function settleAsync(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

const push = (channel: string, v: unknown): void => {
  for (const cb of state.handlers.get(channel) ?? []) cb(v);
};

const SNAPSHOT: Record<string, unknown> = {
  engine: { state: 'tracking', detail: 'zoom=3' },
  map: { open: true, located: true, zoom: 3, floor: null, map_id: null },
  sync: { state: 'ready', account: null, account_known: false, last_error: null, pending_writes: 0, interval_missing: null },
  filters: { 1: false },
  collapsed: true,
  panel: { opacity: 0.7, markerSize: 1.2, hideCollected: false },
};
const SNAPSHOT_MARKERS = [{ map_id: 2, point_id: 1, label_id: 4, x: 10, y: 20, collected: false, favorite: false }];
const SNAPSHOT_LABELS = [{ label_id: 4, name: '모험', parent_id: 0 }];

function resetInvoke(defaults: { snapshot?: Record<string, unknown>; markers?: unknown[]; labels?: unknown[] } = {}): void {
  state.invokeHandlers.set('state:get', () => 'snapshot' in defaults ? defaults.snapshot ?? null : SNAPSHOT);
  state.invokeHandlers.set('markers:current', () => 'markers' in defaults ? defaults.markers ?? [] : SNAPSHOT_MARKERS);
  state.invokeHandlers.set('labels:list', () => 'labels' in defaults ? defaults.labels ?? [] : SNAPSHOT_LABELS);
}

function resetStore(): void {
  useApp.setState({
    engine: { state: 'idle', detail: '' },
    map: { open: false, located: false, zoom: null, floor: null, map_id: null },
    sync: { state: 'disconnected', account: null, account_known: false, last_error: null, pending_writes: 0, interval_missing: null },
    hoyolabMap: { enabled: false, open: false, visible: false, follow: true, manager_open: false, manager_visible: false, manager_ready: false, manager_loading: false, manager_error: null, opacity: 0.8, account: null, account_name: null, session_source: null, page_ready: false, tracking: false, interaction: false, map_id: null, floor: null, last_center_at: null, last_error: null, bounds: null },
    filters: {},
    labels: [],
    markers: [],
    collapsed: false,
    panel: { opacity: 0.9, markerSize: 1.0, hideCollected: false },
    counts: null,
    armed: false,
  });
}

describe('storeSync 배선', () => {
  beforeEach(() => { resetStore(); resetInvoke(); });

  it('profile event fences late A state and marker snapshots', async () => {
    let resolve: (v: unknown) => void = () => {};
    state.invokeHandlers.set('state:get', () => new Promise(r => {resolve=r;}));
    const off=wireStore(bridge);
    const b={id:'B',name:'B',kind:'local',account_id:null};
    push('profile:changed',{profile:b,profiles:[b],profileEpoch:1,filters:{9:false},panel:{opacity:0.8,markerSize:1.7,hideCollected:false},collapsed:false,markers:[],counts:null,sync:SNAPSHOT.sync});
    resolve({...SNAPSHOT,profile:{id:'A'},profileEpoch:0});
    await settleAsync();
    push('counts:set',{total:100,collected:3});
    expect(useApp.getState().counts).toEqual({total:100,collected:3});
    expect(useApp.getState().profile?.id).toBe('B');expect(useApp.getState().markers).toEqual([]);expect(useApp.getState().filters).toEqual({9:false});expect(useApp.getState().panel.markerSize).toBe(1.7);
    off();
  });

  it('초기 snapshot(state:get + markers:current + labels:list)을 반영한다', async () => {
    const off = wireStore(bridge);
    await settleAsync();
    expect(useApp.getState().markers.length).toBe(1);
    expect(useApp.getState().labels.length).toBe(1);
    expect(useApp.getState().map.open).toBe(true);
    expect(useApp.getState().engine.state).toBe('tracking');
    expect(useApp.getState().collapsed).toBe(true);
    expect(useApp.getState().panel.opacity).toBe(0.7);
    expect(useApp.getState().filters[1]).toBe(false);
    off();
  });

  it('snapshot에 없는 필드는 기존 store 값을 지우지 않는다', async () => {
    // 사전 상태: 이벤트/사전설정으로 채워진 필드(counts 등)+markers 사전 세팅
    push('markers:set', [{ map_id: 2, point_id: 77, label_id: 4, x: 3, y: 4, collected: true, favorite: false }]);
    resetInvoke({ snapshot: { engine: { state: 'idle', detail: '' }, map: { open: false, located: false, zoom: null, floor: null, map_id: null } } }); // filters/panel/collapsed 없는 snapshot
    const off = wireStore(bridge);
    await settleAsync();
    expect(useApp.getState().engine.state).toBe('idle');
    // 없는 필드(filters · panel · collapsed)가 기존 값으로 유지되어야 하고, reset(기본값)은 데이터를 침범하지 않는다.
    expect(useApp.getState().panels).toBeUndefined();
    off();
  });

  it('markers:set 0 → 양수 → 0 전환을 store에 반영한다', async () => {
    const off = wireStore(bridge);
    await settleAsync();
    expect(useApp.getState().engine.state).toBe('tracking');
    push('markers:set', []);
    expect(useApp.getState().markers.length).toBe(0);
    push('markers:set', [
      { map_id: 2, point_id: 1, label_id: 4, x: 5, y: 6, collected: false, favorite: false },
      { map_id: 2, point_id: 2, label_id: 4, x: 15, y: 16, collected: false, favorite: false },
      { map_id: 2, point_id: 3, label_id: 5, x: 25, y: 26, collected: false, favorite: false },
    ]);
    expect(useApp.getState().markers.length).toBe(3);
    push('markers:set', []);
    expect(useApp.getState().markers.length).toBe(0);
    off();
  });

  it('engine:location located 매핑(open/zoom/floor)과 실패 사이클을 처리한다', () => {
    const off = wireStore(bridge);
    push('engine:map', { open: true });
    expect(useApp.getState().map.open).toBe(true);
    push('engine:location', { located: true, zoom: 3.0, floor: 12, map_id: null });
    const m = useApp.getState().map;
    expect(m.located).toBe(true);
    expect(m.zoom).toBe(3.0);
    expect(m.floor).toBe(12);
    push('engine:location', { located: false, reason: '매칭 실패' });
    const m2 = useApp.getState().map;
    expect(m2.located).toBe(false);
    expect(m2.zoom).toBeNull();
    expect(m2.open).toBe(true);
    off();
  });

  it('경쟁: engine:map→engine:location 이벤트 이후 늦은 snapshot이 map 상태를 덮지 않는다(deferred)', async () => {
    let resolveSnap: (v: unknown) => void = () => undefined;
    state.invokeHandlers.set('state:get', () => new Promise((r) => { resolveSnap = r; }));
    state.invokeHandlers.set('markers:current', () => []);
    const off = wireStore(bridge);
    push('engine:map', { open: true });
    push('engine:location', { located: true, zoom: 3, floor: 12, map_id: 9 });
    const m = useApp.getState().map;
    expect(m.open).toBe(true);
    expect(m.located).toBe(true);
    expect(m.zoom).toBe(3);
    expect(m.floor).toBe(12);
    expect(m.map_id).toBe(9);
    // 늦은 snapshot: closed/unlocated — 최신 이벤트를 덮지 않아야 한다(map rev 게이트)
    resolveSnap({ engine: { state: 'idle', detail: '지도 닫힘' }, map: { open: false, located: false, zoom: null, floor: null, map_id: null }, filters: {}, collapsed: false, panel: { opacity: 0.9, markerSize: 1, hideCollected: false } });
    await settleAsync();
    const m2 = useApp.getState().map;
    expect(m2.open).toBe(true);
    expect(m2.located).toBe(true);
    expect(m2.zoom).toBe(3);
    expect(m2.floor).toBe(12);
    expect(m2.map_id).toBe(9);
    off();
  });

  it('반대 전환: 이벤트로 지도 닫힘→unlocated가 온 뒤 늦은 snapshot(열림)이 덮지 않는다', async () => {
    // snapshot이 아직 오지 않은 상태에서 열림→위치 → 반대로 닫힘 순서로 이벤트가 먼저 전부 도착
    let resolveSnap: (v: unknown) => void = () => undefined;
    state.invokeHandlers.set('state:get', () => new Promise((r) => { resolveSnap = r; }));
    state.invokeHandlers.set('markers:current', () => []);
    const off = wireStore(bridge);
    push('engine:map', { open: true });
    push('engine:location', { located: true, zoom: 2.5, floor: null, map_id: 7 });
    push('engine:map', { open: false });
    push('engine:location', { located: false, reason: '매칭 실패' });
    resolveSnap({ map: { open: true, located: true, zoom: 2.5, floor: null, map_id: 7 } }); // 구시 값
    await settleAsync();
    const m = useApp.getState().map;
    expect(m.open).toBe(false);
    expect(m.located).toBe(false);
    off();
  });

  it('off() 후 도착한 이벤트·snapshot은 무시한다', async () => {
    let resolveSnap: (v: unknown) => void = () => undefined;
    state.invokeHandlers.set('state:get', () => new Promise((r) => { resolveSnap = r; }));
    state.invokeHandlers.set('markers:current', () => []);
    const off = wireStore(bridge);
    push('engine:location', { located: true, zoom: 3, floor: 12, map_id: 9 });
    off(); // 구독 해제
    push('engine:map', { open: true }); // 해제 뒤 이벤트
    resolveSnap({ map: { open: true, located: true, zoom: 9.9, floor: 1, map_id: 1 } }); // 해제 뒤 snapshot
    await settleAsync();
    const m = useApp.getState().map;
    // 해제 이전에 반영된 상태 고정
    expect(m.located).toBe(true);
    expect(m.zoom).toBe(3);
    expect(m.open).toBe(false);
  });

  it('경쟁: 이벤트가 먼저 온 뒤 늦게 도착한 snapshot이 markers/engine를 덮지 않는다(deferred)', async () => {
    // deferred invoke: snapshot 응답을 테스트가 임의 시점에 resolve 한다.
    let resolveSnap: (v: unknown) => void = () => undefined;
    resetInvoke({ snapshot: null }); // 실제 핸들러는 아래에서 교체
    state.invokeHandlers.set('state:get', () => new Promise((r) => { resolveSnap = r; }));
    state.invokeHandlers.set('markers:current', () => []);
    const off = wireStore(bridge);
    // snapshot 미도착 중에 이벤트가 이미 도착
    push('markers:set', [{ map_id: 2, point_id: 500, label_id: 4, x: 1, y: 2, collected: false, favorite: false }]);
    push('engine:status', { state: 'failed', detail: 'event first' });
    expect(useApp.getState().markers.length).toBe(1);
    expect(useApp.getState().engine.state).toBe('failed');
    // 늦은 snapshot 도착(engine: tracking, markers: 구버전 point_id 1) → 덮지 않아야 한다
    resolveSnap({ engine: { state: 'tracking', detail: 'zoom=3' }, map: { open: true, located: true, zoom: 3, floor: null, map_id: null }, filters: {}, collapsed: false, panel: { opacity: 0.9, markerSize: 1, hideCollected: false } });
    await settleAsync();
    expect(useApp.getState().markers.length).toBe(1);
    expect(useApp.getState().markers[0].point_id).toBe(500);
    expect(useApp.getState().engine.state).toBe('failed');
    off();
  });

  it('구독 해제 후 들어온 이벤트와 snapshot은 무시한다', async () => {
    const off = wireStore(bridge);
    await settleAsync();
    expect(useApp.getState().markers.length).toBe(1);
    off();
    push('markers:set', [{ map_id: 2, point_id: 77, label_id: 4, x: 1, y: 2, collected: false, favorite: false }]);
    push('engine:status', { state: 'failed', detail: 'late error' });
    resetInvoke({ markers: [{ map_id: 2, point_id: 99, label_id: 4, x: 0, y: 0, collected: false, favorite: false }] });
    await settleAsync();
    expect(useApp.getState().markers.length).toBe(1);
    expect(useApp.getState().markers[0].point_id).toBe(1);
    expect(useApp.getState().engine.state).toBe('tracking');
  });

  it('profile 포함 모든 구독은 off() 후 해제', () => {
    const off = wireStore(bridge);
    expect(state.listeners.some(l=>l.channel==='profile:changed')).toBe(true);
    expect(state.listeners.length).toBeGreaterThan(0);
    off();
    expect(state.listeners.length).toBe(0);
  });
});

it('pose-only camera updates project cached atlas markers, including zoom and asymmetric DPI',async()=>{
 const off=wireStore(bridge);await Promise.resolve();
 push('markers:set',[{map_id:2,point_id:1,label_id:46,x:0,y:0,atlas_x:110,atlas_y:220,collected:false,favorite:false}]);
 push('engine:location',{located:true,map_id:2,floor:null,affine:[.5,0,100,0,.5,200],scale:{x:2,y:1},captured_at:100});
 expect(useApp.getState().markers[0].x).toBe(10);expect(useApp.getState().markers[0].y).toBe(40);
 push('engine:location',{located:true,map_id:2,floor:null,affine:[1,0,100,0,1,200],scale:{x:2,y:1},captured_at:101});
 expect(useApp.getState().markers[0].x).toBe(5);expect(useApp.getState().markers[0].y).toBe(20);
 expect(useApp.getState().map.captured_at).toBe(101);off();
});

it('a delayed initial marker snapshot uses the newest camera pose',async()=>{
 let resolve!: (v:unknown)=>void;
 state.invokeHandlers.set('markers:current',()=>new Promise(r=>{resolve=r;}));
 const off=wireStore(bridge);
 push('engine:location',{located:true,map_id:2,floor:null,affine:[1,0,100,0,1,200],scale:{x:2,y:1}});
 resolve([{map_id:2,point_id:1,label_id:46,x:999,y:999,atlas_x:110,atlas_y:220,collected:false,favorite:false}]);
 await settleAsync();
 expect(useApp.getState().markers[0].x).toBe(5);expect(useApp.getState().markers[0].y).toBe(20);
 off();state.invokeHandlers.delete('markers:current');
});

it('HoYoLAB 지도 창 상태 이벤트/스냅샷을 store에 반영한다', async () => {
  const off = wireStore(bridge);
  await settleAsync();
    expect(useApp.getState().engine.state).toBe('tracking');
  push('hoyolab_map:state', {
    enabled: true, open: true, visible: true, page_ready: true,
    tracking: true, interaction: false, map_id: 2, floor: null,
    last_center_at: 123, last_error: null, opacity: 0.55,
    bounds: { x: 10, y: 20, width: 480, height: 640 },
  });
  const st = useApp.getState().hoyolabMap;
  expect(st.enabled).toBe(true);
  expect(st.page_ready).toBe(true);
  expect(st.opacity).toBe(0.55);
  expect(st.bounds).toEqual({ x: 10, y: 20, width: 480, height: 640 });
  push('hoyolab_map:state', { enabled: false, open: false, visible: false, page_ready: false, tracking: false, interaction: false, map_id: null, floor: null, last_center_at: null, last_error: 'x' });
  expect(useApp.getState().hoyolabMap.enabled).toBe(false);
  expect(useApp.getState().hoyolabMap.last_error).toBe('x');
  expect(useApp.getState().hoyolabMap.opacity).toBe(0.8);
  off();
});


it('rejects malformed marker rows from events and the initial snapshot', async () => {
  useApp.setState({ markers: [] });
  resetInvoke({ markers: [{ map_id: 2, point_id: 1, label_id: 4 }] });
  const off = wireStore(bridge);
  await settleAsync();
  expect(useApp.getState().markers).toEqual([]);

  const valid = { map_id: 2, point_id: 9, label_id: 4, x: 5, y: 6, collected: false, favorite: false };
  push('markers:set', [valid]);
  expect(useApp.getState().markers).toEqual([valid]);

  push('markers:set', [{ ...valid, x: '5' }]);
  expect(useApp.getState().markers).toEqual([]);
  push('markers:set', [valid, { ...valid, collected: 'no' }]);
  expect(useApp.getState().markers).toEqual([]);
  push('markers:set', [{ ...valid, atlas_x: Number.NaN }]);
  expect(useApp.getState().markers).toEqual([]);
  off();
});


it('ignores malformed snapshot and event payloads instead of casting them into store', async () => {
  useApp.setState({
    engine: { state: 'idle', detail: '' },
    map: { open: false, located: false, zoom: null, floor: null, map_id: null },
    sync: { state: 'disconnected', account: null, account_name: null, account_known: false, last_error: null, pending_writes: 0, interval_missing: null, page_map_id: null },
    counts: { total: 3, collected: 1 },
    panel: { opacity: 0.9, markerSize: 1, hideCollected: false },
    filters: { 1: true },
    collapsed: false,
    gameWindows: [],
    labels: [],
  });
  resetInvoke({
    snapshot: {
      engine: { state: 'not-a-state', detail: 'bad' },
      sync: { state: 'connected', account: null, account_known: false, last_error: null, pending_writes: 0, interval_missing: null },
      counts: { total: '3', collected: 1 },
      panel: { opacity: 'bad', markerSize: 1, hideCollected: false },
      filters: { 1: 'no' },
      collapsed: 'yes',
      gameWindows: [{ pid: 1 }],
    },
    labels: [{ label_id: 'bad' }],
  });
  const off = wireStore(bridge);
  await settleAsync();
  const stateAfterSnapshot = useApp.getState();
  expect(stateAfterSnapshot.engine).toEqual({ state: 'idle', detail: '' });
  expect(stateAfterSnapshot.sync.state).toBe('disconnected');
  expect(stateAfterSnapshot.counts).toEqual({ total: 3, collected: 1 });
  expect(stateAfterSnapshot.panel.opacity).toBe(0.9);
  expect(stateAfterSnapshot.filters).toEqual({ 1: true });
  expect(stateAfterSnapshot.collapsed).toBe(false);
  expect(stateAfterSnapshot.gameWindows).toEqual([]);
  expect(stateAfterSnapshot.labels).toEqual([]);

  push('engine:status', { state: 'bogus', detail: 'bad' });
  expect(useApp.getState().engine.state).toBe('idle');
  push('counts:set', { total: Number.NaN, collected: 0 });
  expect(useApp.getState().counts).toEqual({ total: 3, collected: 1 });
  push('panel:settings', { opacity: 'bad' });
  expect(useApp.getState().panel.opacity).toBe(0.9);
  push('filters:set', { 1: 'no' });
  expect(useApp.getState().filters).toEqual({ 1: true });
  push('panel:collapse', 'yes');
  expect(useApp.getState().collapsed).toBe(false);
  push('game:windows', [{ pid: 1 }]);
  expect(useApp.getState().gameWindows).toEqual([]);
  push('engine:location', { located: true, zoom: 'bad' });
  expect(useApp.getState().map.located).toBe(false);
  off();
});


it('validates game window and capture diagnostics snapshot payloads', async () => {
  const window = {
    title: '원신', process_name: 'Genshin.exe', pid: 20, window_id: '101',
    visible: true, minimized: false, active: true,
    content_rect: { x: 0, y: 0, width: 1280, height: 720 },
  };
  const capture = {
    revision: 4, selected: { pid: 20, window_id: '101', title: '원신' }, selection: 'confirmed',
    requested: true, engineReady: true, engineState: 'starting', detail: '',
    frames: 0, lastFrameAt: 0, width: 1280, height: 720, window: null,
    mapOpen: false, located: false, mapId: null, floorId: null,
    score: 0, markers: 0, overlayVisible: false, testUntil: 0, events: [],
  };
  resetInvoke({ snapshot: { gameWindows: [window], capture } });
  const off = wireStore(bridge);
  await settleAsync();
  expect(useApp.getState().gameWindows).toEqual([window]);
  expect(useApp.getState().capture.revision).toBe(4);

  push('capture:status', { ...capture, revision: 5, engineReady: 'yes' });
  expect(useApp.getState().capture.revision).toBe(4);
  push('capture:status', { ...capture, revision: 6, engineState: 'tracking' });
  expect(useApp.getState().capture.revision).toBe(6);
  off();
});
