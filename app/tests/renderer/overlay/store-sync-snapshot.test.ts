// storeSync payload/snapshot 경계 테스트: malformed payload 거부, 늦은 snapshot/pose, 캡처·게임 창·HoYoLAB 상태.
import { beforeEach, expect, it } from 'vitest';
import { wireStore } from '../../../src/overlay/storeSync';
import { useApp } from '../../../src/store';
import { bridge, state, settleAsync, push, resetInvoke, resetStore } from './storeSyncHarness';

beforeEach(() => { resetStore(); resetInvoke(); });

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
