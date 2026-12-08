// 메시지 스키마 검증: 위조 안 되는 유효성 거부 목록.
import { describe, expect, it } from 'vitest';
import { validateEngineMessage, isAppCommand, PROTOCOL_VERSION } from '../electron/protocol';

describe('engine message validation', () => {
  const ok = { v: PROTOCOL_VERSION, type: 'engine.status', seq: 0, state: 'idle', detail: '', fps: 0 };
  it('정상 메시지는 통과한다', () => {
    expect(validateEngineMessage(ok).ok).toBe(true);
  });
  it('미니맵 앵커 상태 명령을 허용한다', () => {
    expect(isAppCommand({ v: PROTOCOL_VERSION, type: 'app.minimap_anchor', anchored: true, enabled: true })).toBe(true);
    expect(isAppCommand({ v: PROTOCOL_VERSION, type: 'app.minimap_anchor', anchored: true })).toBe(true);
    expect(isAppCommand({ v: PROTOCOL_VERSION, type: 'app.unknown' })).toBe(false);
  });
  it('버전 불일치는 거부한다', () => {
    const r = validateEngineMessage({ ...ok, v: 1 });
    expect(r.ok).toBe(false);
  });
  it('알 수 없는 type은 거부한다', () => {
    const r = validateEngineMessage({ ...ok, type: 'engine.hack' });
    expect(r.ok).toBe(false);
  });
  it('location에 affine 오류는 거부한다', () => {
    const r = validateEngineMessage({
      v: PROTOCOL_VERSION, type: 'engine.location', seq: 0,
      affine: [1, 0, 0], zoom: 1, inliers: 0, score: 0, floor_id: null, map_id: null, seeded: false,
    });
    expect(r.ok).toBe(false);
  });
  it('미니맵 추적 메시지는 원·이동량·상태를 검증한다', () => {
    const base = { v: PROTOCOL_VERSION, type: 'engine.minimap', seq: 1, visible: true, lost: false, circle: { x: 300, y: 240, radius: 200 }, dx: 4, dy: -2 };
    expect(validateEngineMessage(base).ok).toBe(true);
    // 지도가 열려 미니맵이 없을 때는 반경 0을 허용한다.
    expect(validateEngineMessage({ ...base, visible: false, circle: { x: 0, y: 0, radius: 0 } }).ok).toBe(true);
    expect(validateEngineMessage({ ...base, visible: 'yes' }).ok).toBe(false);
    expect(validateEngineMessage({ ...base, circle: { x: 1, y: 2, radius: -1 } }).ok).toBe(false);
    expect(validateEngineMessage({ ...base, dx: NaN }).ok).toBe(false);
    expect(validateEngineMessage({ ...base, session: 3 }).ok).toBe(true);
    expect(validateEngineMessage({ ...base, session: -1 }).ok).toBe(false);
    expect(validateEngineMessage({ ...base, session: 1.5 }).ok).toBe(false);
    const calibration = { ok: true, scale: 1.4, anchor_x: 100, anchor_y: 200, inliers: 30, score: .8, rotation: .01, dx: 0, dy: 0, map_id: 2, floor_id: null };
    expect(validateEngineMessage({ ...base, calibration }).ok).toBe(true);
    // 지하층 보정 결과는 양의 정수 층을 허용한다.
    expect(validateEngineMessage({ ...base, calibration: { ...calibration, floor_id: 349 } }).ok).toBe(true);
    expect(validateEngineMessage({ ...base, calibration: { ...calibration, floor_id: 0 } }).ok).toBe(false);
    expect(validateEngineMessage({ ...base, calibration: { ...calibration, floor_id: -1 } }).ok).toBe(false);
    expect(validateEngineMessage({ ...base, calibration: { ...calibration, floor_id: 1.5 } }).ok).toBe(false);
    expect(validateEngineMessage({ ...base, calibration: { ...calibration, scale: 0 } }).ok).toBe(false);
    expect(validateEngineMessage({ ...base, calibration: { ok: false, reason: '지형 일치 실패' } }).ok).toBe(true);
    expect(validateEngineMessage({ ...base, calibration: { ok: false } }).ok).toBe(false);
    const correction = {
      id: 1, method: 'sift', scale_factor: 1, center_shift: [2, -1],
      position_correction: true, reference_track: { dx: 0, dy: 0 },
      reference_session: 3, map_id: 2, floor_id: null,
      inliers: 40, rotation: 0, score: .9,
    };
    expect(validateEngineMessage({ ...base, correction }).ok).toBe(true);
    expect(validateEngineMessage({ ...base, correction: { ...correction, position_correction: 'yes' } }).ok).toBe(false);
    const absolute = {
      method: 'sift', kind: 'drift', map_id: 2, floor_id: null,
      x: 11634.7, y: 8029.6, scale: .463, inliers: 52, score: .88,
      rotation: .0006, stable: false,
    };
    expect(validateEngineMessage({ v: PROTOCOL_VERSION, type: 'engine.minimap', seq: 1, visible: true, lost: false, circle: base.circle, dx: 0, dy: 0, correction, absolute }).ok).toBe(true);
    expect(validateEngineMessage({ v: PROTOCOL_VERSION, type: 'engine.minimap', seq: 1, visible: true, lost: false, circle: base.circle, dx: 0, dy: 0, absolute }).ok).toBe(true);
    expect(validateEngineMessage({ ...base, absolute: { ...absolute, kind: 'wrong' } }).ok).toBe(false);
    expect(validateEngineMessage({ ...base, absolute: { ...absolute, map_id: 0 } }).ok).toBe(false);
    expect(validateEngineMessage({ ...base, absolute: { ...absolute, scale: 0 } }).ok).toBe(false);
    expect(validateEngineMessage({ ...base, absolute: { ...absolute, stable: 'yes' } }).ok).toBe(false);
  });
  it('큰 지도 플레이어 마커 좌표를 검증한다', () => {
    const base = {
      v: PROTOCOL_VERSION, type: 'engine.location', seq: 0, affine: [1, 0, 0, 0, 1, 0], zoom: 1,
      inliers: 20, score: .8, floor_id: null, map_id: 2, seeded: false,
    };
    expect(validateEngineMessage({ ...base, player: { x: 100, y: 200, radius: 30, score: .9 } }).ok).toBe(true);
    expect(validateEngineMessage({ ...base, player: { x: 100, y: 200, radius: 0, score: .9 } }).ok).toBe(false);
    expect(validateEngineMessage({ ...base, player: { x: NaN, y: 200, radius: 30, score: .9 } }).ok).toBe(false);
  });
  it('게시된 game_window content_rect 누락은 거부한다', () => {
    const r = validateEngineMessage({
      v: PROTOCOL_VERSION, type: 'engine.game_window', seq: 0, window_title: 'x',
      content_rect: null, scale_x: 1, scale_y: 1, visible: true, minimized: false, ok: true, reason: null,
    });
    expect(r.ok).toBe(false);
  });
});

describe('capture protocol additions', () => {
  it('accepts stable window IDs and declared physical coordinate space in enumeration', () => {
    expect(validateEngineMessage({ v:2, type:'engine.game_windows', seq:1, windows:[{ window_id:'123', pid:10, title:'Genshin', process_name:'game', visible:true, minimized:false, content_rect:{x:-100,y:0,width:100,height:100}, coordinate_space:'physical' }] }).ok).toBe(true);
  });
  it('rejects invalid visibility and scales instead of moving the overlay from malformed data', () => {
    const base = {v:2,type:'engine.game_window',seq:1,content_rect:{x:0,y:0,width:100,height:100},scale_x:1,scale_y:1,visible:true,minimized:false,ok:true};
    expect(validateEngineMessage(base).ok).toBe(true);
    expect(validateEngineMessage({...base, active:'yes'}).ok).toBe(false);
    expect(validateEngineMessage({...base, scale_x:0}).ok).toBe(false);
    expect(validateEngineMessage({...base, coordinate_space:'unknown'}).ok).toBe(false);
    expect(validateEngineMessage({...base, capture_width:NaN}).ok).toBe(false);
  });
  it('rejects a fake location scope and malformed exclusion rectangles', () => {
    const loc={v:2,type:'engine.location',seq:1,affine:[1,0,0,0,1,0],zoom:1,inliers:12,score:.9,map_id:2,floor_id:null,seeded:false};
    expect(validateEngineMessage(loc).ok).toBe(true);
    expect(validateEngineMessage({...loc,map_id:NaN}).ok).toBe(false);
    expect(validateEngineMessage({v:2,type:'engine.detection',seq:1,map_open:true,score:1,masked_regions:[[1,2,3,4]]}).ok).toBe(false);
  });
});
