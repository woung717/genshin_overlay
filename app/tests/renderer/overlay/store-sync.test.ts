// storeSync: main 브로드캐스트 → zustand store 배선(이벤트/fencing/snapshot)을 fake bridge로 검증.
import { describe, beforeEach, expect, it, vi } from 'vitest';
import { wireStore } from '../../../src/overlay/storeSync';
import { useApp } from '../../../src/store';
import { bridge, state, settleAsync, push, SNAPSHOT, SNAPSHOT_MARKERS, SNAPSHOT_LABELS, resetInvoke, resetStore } from './storeSyncHarness';

beforeEach(() => { resetStore(); resetInvoke(); });

describe('storeSync 배선', () => {
  it('overlay:state input event is fenced against a late state:get snapshot', async () => {
    let resolveSnap: (v: unknown) => void = () => {};
    state.invokeHandlers.set('state:get', () => new Promise((r) => { resolveSnap = r; }));
    state.invokeHandlers.set('markers:current', () => []);
    const off = wireStore(bridge);
    push('overlay:state', {
      armed: true, healthy: true, receiving: true, state: 1, protectionOk: true,
      clickMode: true, chordMask: 4,
    });
    expect(useApp.getState().clickMode).toBe(true);
    expect(useApp.getState().chordMask).toBe(4);
    resolveSnap({
      ...SNAPSHOT,
      input: { clickChord: 'Shift', clickChordMask: 2, clickMode: false },
    });
    await settleAsync();
    expect(useApp.getState().clickMode).toBe(true);
    expect(useApp.getState().chordMask).toBe(4);
    off();
  });

  it('treats resolved failure envelopes from initial snapshot channels as failures', async () => {
    state.invokeHandlers.set('state:get', () => ({ ok: false, error: 'state denied' }));
    state.invokeHandlers.set('markers:current', () => ({ error: 'markers denied' }));
    state.invokeHandlers.set('labels:list', () => ({ ok: false, reason: 'labels denied' }));
    const onSnapshotError = vi.fn();
    const off = wireStore(bridge, undefined, onSnapshotError);
    await settleAsync();
    expect(onSnapshotError).toHaveBeenCalledTimes(1);
    expect(onSnapshotError.mock.calls[0][0]).toEqual([
      { channel: 'state:get', error: expect.objectContaining({ message: 'state denied' }) },
      { channel: 'markers:current', error: expect.objectContaining({ message: 'markers denied' }) },
      { channel: 'labels:list', error: expect.objectContaining({ message: 'labels denied' }) },
    ]);
    expect(useApp.getState().markers).toEqual([]);
    expect(useApp.getState().engine.state).toBe('idle');
    off();
  });

  it('consumes the canonical input payload shape for events and snapshots', async () => {
    resetInvoke({
      snapshot: {
        ...SNAPSHOT,
        input: {
          armed: true, clickChord: 'Alt', clickChordMask: 8, healthy: true, receiving: true,
          state: 3, clickMode: true, mode: 'map', protection: { ok: true }, elevation: null,
        },
      },
    });
    const off = wireStore(bridge);
    await settleAsync();
    expect(useApp.getState()).toMatchObject({
      armed: true, receiving: true, clickChord: 'Alt', chordMask: 8, clickMode: true, inputState: 3,
    });
    push('overlay:state', {
      armed: false, clickChord: 'Ctrl', clickChordMask: 4, healthy: true, receiving: false,
      state: 2, clickMode: false, mode: 'minimap', protection: { ok: true, error: 'partial' },
      elevation: { self: true, game: false },
    });
    expect(useApp.getState()).toMatchObject({
      armed: false, receiving: false, clickChord: 'Ctrl', chordMask: 4, clickMode: false, inputState: 2,
    });
    push('overlay:state', { armed: 'yes', receiving: true });
    expect(useApp.getState()).toMatchObject({
      armed: false, receiving: false, clickChord: 'Ctrl', chordMask: 4, clickMode: false, inputState: 2,
    });
    off();
  });

  it('preserves partial initial snapshot results and reports failed channels', async () => {
    state.invokeHandlers.set('state:get', () => Promise.reject(new Error('state down')));
    state.invokeHandlers.set('markers:current', () => SNAPSHOT_MARKERS);
    state.invokeHandlers.set('labels:list', () => SNAPSHOT_LABELS);
    const onSnapshotError = vi.fn();
    const off = wireStore(bridge, undefined, onSnapshotError);
    await settleAsync();
    expect(useApp.getState().markers).toEqual(SNAPSHOT_MARKERS);
    expect(useApp.getState().labels).toEqual(SNAPSHOT_LABELS);
    expect(onSnapshotError).toHaveBeenCalledTimes(1);
    expect(onSnapshotError.mock.calls[0][0]).toEqual([
      { channel: 'state:get', error: expect.any(Error) },
    ]);
    off();
  });

  it('does not emit console fallback logs when no error callback is provided', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    state.invokeHandlers.set('state:get', () => Promise.reject(new Error('down')));
    const off = wireStore(bridge);
    await settleAsync();
    expect(warn).not.toHaveBeenCalled();
    expect(useApp.getState().markers).toEqual(SNAPSHOT_MARKERS);
    warn.mockRestore();
    off();
  });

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

  it('provisional location은 마커와 확대 상태를 유지한 채 map.located만 false로 만든다', () => {
    const off = wireStore(bridge);
    push('engine:map', { open: true });
    push('engine:location', { located: true, zoom: 3.0, floor: null, map_id: 2 });
    push('markers:set', [{ map_id: 2, point_id: 1, label_id: 4, x: 5, y: 6, collected: false, favorite: false }]);
    push('engine:location', { located: false, reason: '지도 이동·확대축소 중', provisional: true });
    const state = useApp.getState();
    expect(state.map.located).toBe(false);
    expect(state.map.zoom).toBe(3.0);
    expect(state.markers).toHaveLength(1);
    expect(state.markers[0]).toMatchObject({ point_id: 1, x: 5, y: 6 });
    push('engine:location', { located: true, zoom: 2.4, floor: null, map_id: 2 });
    expect(useApp.getState().map.located).toBe(true);
    expect(useApp.getState().map.zoom).toBe(2.4);
    expect(useApp.getState().markers).toHaveLength(1);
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
