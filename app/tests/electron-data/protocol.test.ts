// 메시지 스키마 검증: 위조 안 되는 유효성 거부 목록.
import { describe, expect, it } from 'vitest';
import { validateEngineMessage, isEngineMessage, PROTOCOL_VERSION } from '../../electron/data/protocol/protocol';
import { isAppCommand } from '../../electron/data/protocol/protocol-commands';
import { DETECTION_METHODS, LOCATION_MODES, PLAYER_STYLES, MINIMAP_CORRECTION_METHODS, MINIMAP_CLOSE_VERIFICATION_METHODS, MINIMAP_PLACE_METHODS } from '../../electron/data/protocol/protocol-messages';
import { ENGINE_STATES } from '../../electron/data/protocol/protocol-game';
import { SYNC_STATES } from '../../electron/hoyolab/hoyolab-types';

describe('engine message validation', () => {
  const ok = { v: PROTOCOL_VERSION, type: 'engine.status', seq: 0, state: 'idle', detail: '', fps: 0 };
  it('정상 메시지는 통과한다', () => {
    expect(validateEngineMessage(ok).ok).toBe(true);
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
    const closeVerify = {
      ok: true, method: 'sift', scale_factor: 1, center_shift: [10, -6],
      inliers: 42, score: .9, reference_track: { dx: 3, dy: -1 }, reference_session: 2,
      map_id: 2, floor_id: 363,
    };
    expect(validateEngineMessage({ ...base, close_verify: closeVerify }).ok).toBe(true);
    expect(validateEngineMessage({ ...base, close_verify: { ok: false, reason: '지형 불일치' } }).ok).toBe(true);
    expect(validateEngineMessage({ ...base, close_verify: { ok: null, reason: '비교 기준 없음' } }).ok).toBe(true);
    // 같은 지형 결과에는 이동량·배율·신뢰도가 모두 필요하다.
    expect(validateEngineMessage({ ...base, close_verify: { ok: true } }).ok).toBe(false);
    expect(validateEngineMessage({ ...base, close_verify: { ...closeVerify, method: 'none' } }).ok).toBe(false);
    expect(validateEngineMessage({ ...base, close_verify: { ...closeVerify, center_shift: [1] } }).ok).toBe(false);
    expect(validateEngineMessage({ ...base, close_verify: { ...closeVerify, floor_id: 0 } }).ok).toBe(false);
    // 실패/비교 불가에는 이유가 필요하다.
    expect(validateEngineMessage({ ...base, close_verify: { ok: false } }).ok).toBe(false);
  });
  it('장소 캐시 복원 메시지는 세션·좌표·배율·안정성을 검증한다', () => {
    const place = {
      v: PROTOCOL_VERSION, type: 'engine.minimap.place', seq: 7,
      session: 4, cache_id: '2:349:123:ab12', map_id: 2, floor_id: 349,
      x: 9468.2, y: 4223.7, scale: 0.278, scale_1920: 0.5,
      method: 'sift', inliers: 74, score: .87, rotation: .001,
      stable: true, captured_at: 1733749200123,
    };
    expect(validateEngineMessage(place).ok).toBe(true);
    expect(validateEngineMessage({ ...place, floor_id: null }).ok).toBe(true);
    expect(validateEngineMessage({ ...place, session: -1 }).ok).toBe(false);
    expect(validateEngineMessage({ ...place, session: 1.5 }).ok).toBe(false);
    expect(validateEngineMessage({ ...place, cache_id: '' }).ok).toBe(false);
    expect(validateEngineMessage({ ...place, map_id: 0 }).ok).toBe(false);
    expect(validateEngineMessage({ ...place, floor_id: 0 }).ok).toBe(false);
    expect(validateEngineMessage({ ...place, x: NaN }).ok).toBe(false);
    expect(validateEngineMessage({ ...place, scale: 0 }).ok).toBe(false);
    expect(validateEngineMessage({ ...place, scale_1920: -1 }).ok).toBe(false);
    expect(validateEngineMessage({ ...place, method: 'orb' }).ok).toBe(false);
    expect(validateEngineMessage({ ...place, inliers: -1 }).ok).toBe(false);
    expect(validateEngineMessage({ ...place, score: Infinity }).ok).toBe(false);
    expect(validateEngineMessage({ ...place, stable: false }).ok).toBe(false);
    expect(validateEngineMessage({ ...place, captured_at: 0 }).ok).toBe(false);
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
  it('게임 지도 아이콘 목록은 선택 필드이며 유효한 값만 통과한다', () => {
    const base = {
      v: PROTOCOL_VERSION, type: 'engine.location', seq: 0, affine: [1, 0, 0, 0, 1, 0], zoom: 1,
      inliers: 20, score: .8, floor_id: null, map_id: 2, seeded: false,
    };
    const icons = [
      { kind: 'waypoint', x: 1098.2, y: 925.4, confidence: .93 },
      { kind: 'statue', x: 1450.1, y: 1120.7, confidence: .91 },
    ];
    // icons가 없으면 기존 메시지와 동일하게 유효하다(하위 호환).
    expect(validateEngineMessage(base).ok).toBe(true);
    expect(validateEngineMessage({ ...base, icons }).ok).toBe(true);
    expect(validateEngineMessage({ ...base, icons: [] }).ok).toBe(true);
    // 잘못된 목록/필드는 메시지 전체를 거부한다.
    expect(validateEngineMessage({ ...base, icons: 'waypoint' }).ok).toBe(false);
    expect(validateEngineMessage({ ...base, icons: [null] }).ok).toBe(false);
    expect(validateEngineMessage({ ...base, icons: [{ ...icons[0], kind: 'chest' }] }).ok).toBe(false);
    expect(validateEngineMessage({ ...base, icons: [{ ...icons[0], x: NaN }] }).ok).toBe(false);
    expect(validateEngineMessage({ ...base, icons: [{ ...icons[0], y: -1 }] }).ok).toBe(false);
    expect(validateEngineMessage({ ...base, icons: [{ ...icons[0], confidence: -0.1 }] }).ok).toBe(false);
    expect(validateEngineMessage({ ...base, icons: [{ ...icons[0], confidence: 1.1 }] }).ok).toBe(false);
    // 같은 종류 20개 초과와 전체 200개 초과 프레임은 버린다.
    expect(validateEngineMessage({ ...base, icons: Array.from({ length: 21 }, () => icons[0]) }).ok).toBe(false);
    const mixed = Array.from({ length: 201 }, (_, i) => ({ ...icons[i % icons.length] }));
    expect(validateEngineMessage({ ...base, icons: mixed }).ok).toBe(false);
  });
  it('게시된 game_window content_rect 누락은 거부한다', () => {
    const r = validateEngineMessage({
      v: PROTOCOL_VERSION, type: 'engine.game_window', seq: 0, window_title: 'x',
      content_rect: null, scale_x: 1, scale_y: 1, visible: true, minimized: false, ok: true, reason: null,
    });
    expect(r.ok).toBe(false);
  });
});

describe('app command validation', () => {
  it('장소 캐시 삭제 명령을 허용한다', () => {
    expect(isAppCommand({ v: PROTOCOL_VERSION, type: 'app.minimap_place_clear' })).toBe(true);
    expect(isAppCommand({ v: PROTOCOL_VERSION, type: 'app.minimap_place_clear_bad' })).toBe(false);
  });

  it('rejects commands without protocol version or with malformed shape', () => {
    expect(isAppCommand({ type: 'app.minimap_place_clear' })).toBe(false);
    expect(isAppCommand({ v: 1, type: 'app.minimap_place_clear' })).toBe(false);
    expect(isAppCommand(null)).toBe(false);
  });

  it('validates required payload fields for each app command shape', () => {
    expect(isAppCommand({ v: PROTOCOL_VERSION, type: 'app.ping' })).toBe(false);
    expect(isAppCommand({ v: PROTOCOL_VERSION, type: 'app.ping', t: 123 })).toBe(true);
    expect(isAppCommand({ v: PROTOCOL_VERSION, type: 'app.select_window', pid: 0, title: 'x' })).toBe(false);
    expect(isAppCommand({ v: PROTOCOL_VERSION, type: 'app.select_window', pid: 12, title: 'x' })).toBe(true);
    expect(isAppCommand({ v: PROTOCOL_VERSION, type: 'app.set_masks', rects: [{ x: 0, y: 0, width: -1, height: 1 }] })).toBe(false);
    expect(isAppCommand({ v: PROTOCOL_VERSION, type: 'app.set_masks', rects: [{ x: 0, y: 0, width: 1, height: 1 }] })).toBe(true);
    expect(isAppCommand({ v: PROTOCOL_VERSION, type: 'app.minimap_anchor', anchored: true, source: 'bogus' })).toBe(false);
    expect(isAppCommand({ v: PROTOCOL_VERSION, type: 'app.minimap_anchor', anchored: true, source: 'auto', map_id: 2 })).toBe(true);
    expect(isAppCommand({ v: PROTOCOL_VERSION, type: 'app.configure', config: {} })).toBe(false);
    expect(isAppCommand({ v: PROTOCOL_VERSION, type: 'app.configure', config: {
      template_dir: 't', index_paths: { map: 'm' }, atlas_path: 'a', capture_source: 'window', fps: 10,
      tracker: { open_frames: 4, close_frames: 5, open_score: 0.8, close_score: 0.7, max_fps_when_idle: 4 },
    } })).toBe(true);
    expect(isAppCommand({ v: PROTOCOL_VERSION, type: 'app.configure', config: {
      template_dir: 't', index_paths: { map: 'm' }, atlas_path: 'a', capture_source: 'window', fps: 10,
      minimap_fps: 60,
      tracker: { open_frames: 4, close_frames: 5, open_score: 0.8, close_score: 0.7, max_fps_when_idle: 4 },
    } })).toBe(true);
    expect(isAppCommand({ v: PROTOCOL_VERSION, type: 'app.configure', config: {
      template_dir: 't', index_paths: { map: 'm' }, atlas_path: 'a', capture_source: 'window', fps: 10,
      minimap_fps: 0,
      tracker: { open_frames: 4, close_frames: 5, open_score: 0.8, close_score: 0.7, max_fps_when_idle: 4 },
    } })).toBe(false);
    expect(isAppCommand({ v: PROTOCOL_VERSION, type: 'app.set_minimap_fps', fps: 45 })).toBe(true);
    expect(isAppCommand({ v: PROTOCOL_VERSION, type: 'app.set_minimap_fps', fps: 0 })).toBe(false);
    expect(isAppCommand({ v: PROTOCOL_VERSION, type: 'app.set_minimap_fps', fps: '45' })).toBe(false);
  });

  it('isEngineMessage validates the full message shape instead of only the type tag', () => {
    expect(isEngineMessage({ type: 'engine.location' })).toBe(false);
    expect(isEngineMessage({ v: PROTOCOL_VERSION, type: 'engine.status', seq: 0, state: 'idle', detail: '', fps: 1 })).toBe(true);
    expect(isEngineMessage({ v: PROTOCOL_VERSION, type: 'engine.status', seq: 0, state: 'bogus', detail: '', fps: 1 })).toBe(false);
    expect(isEngineMessage({ v: PROTOCOL_VERSION, type: 'engine.error', seq: 0, scope: 'bogus', message: 'x', circumstance: {} })).toBe(false);
    expect(isEngineMessage({ v: PROTOCOL_VERSION, type: 'engine.detection', seq: 0, map_open: false, method: 'bogus', score: 0, open_frames: 0, close_frames: 0, masked_regions: [] })).toBe(false);
    expect(isEngineMessage({ v: PROTOCOL_VERSION, type: 'engine.detection', seq: 0, map_open: false, method: 'template_close', score: 0, open_frames: -1, close_frames: 0, masked_regions: [] })).toBe(false);
  });
});

describe('capture protocol additions', () => {
  it('accepts stable window IDs and declared physical coordinate space in enumeration', () => {
    expect(validateEngineMessage({ v:2, type:'engine.game_windows', seq:1, windows:[{ window_id:'123', pid:10, title:'Genshin', process_name:'game', visible:true, minimized:false, content_rect:{x:-100,y:0,width:100,height:100}, coordinate_space:'physical' }] }).ok).toBe(true);
  });
  it('rejects invalid visibility and scales instead of moving the overlay from malformed data', () => {
    const base = {v:2,type:'engine.game_window',seq:1,window_title:'x',reason:null,content_rect:{x:0,y:0,width:100,height:100},scale_x:1,scale_y:1,visible:true,minimized:false,ok:true};
    expect(validateEngineMessage(base).ok).toBe(true);
    expect(validateEngineMessage({...base, active:'yes'}).ok).toBe(false);
    expect(validateEngineMessage({...base, scale_x:0}).ok).toBe(false);
    expect(validateEngineMessage({...base, coordinate_space:'unknown'}).ok).toBe(false);
    expect(validateEngineMessage({...base, capture_width:NaN}).ok).toBe(false);
  });
  it('rejects a fake location scope and malformed exclusion rectangles', () => {
    const loc={v:2,type:'engine.location',seq:1,affine:[1,0,0,0,1,0],zoom:1,inliers:12,score:.9,map_id:2,floor_id:null,seeded:false};
    expect(validateEngineMessage(loc).ok).toBe(true);
    expect(validateEngineMessage({...loc,provisional:true}).ok).toBe(true);
    expect(validateEngineMessage({...loc,provisional:'yes'}).ok).toBe(false);
    expect(validateEngineMessage({...loc,map_id:NaN}).ok).toBe(false);
    expect(validateEngineMessage({v:2,type:'engine.detection',seq:1,map_open:true,score:1,masked_regions:[[1,2,3,4]]}).ok).toBe(false);
  });
});

describe('protocol-messages direct exports', () => {
  it('exports the canonical detection method list accepted by the message validator', () => {
    expect(DETECTION_METHODS).toEqual(['template_close', 'template_anchors', 'template_panel', 'scene_cut']);
    for (const method of DETECTION_METHODS) {
      expect(validateEngineMessage({
        v: PROTOCOL_VERSION,
        type: 'engine.detection',
        seq: 0,
        map_open: false,
        method,
        score: 0,
        open_frames: 0,
        close_frames: 0,
        masked_regions: [],
      }).ok).toBe(true);
    }
  });
});

describe('canonical literal lists', () => {
  it('exports exhaustive runtime lists for protocol and sync unions', () => {
    expect(ENGINE_STATES).toEqual(['starting', 'idle', 'capturing', 'primary_ok', 'tracking', 'map_open_no_position', 'failed']);
    expect(SYNC_STATES).toEqual(['disconnected', 'reading', 'ready', 'writing', 'error', 'account_unknown']);
    expect(LOCATION_MODES).toEqual(['sift', 'flow']);
    expect(PLAYER_STYLES).toEqual(['disk', 'glow']);
    expect(MINIMAP_CORRECTION_METHODS).toEqual(['sift', 'orb']);
    expect(MINIMAP_CLOSE_VERIFICATION_METHODS).toEqual(['sift', 'orb', 'ncc', 'phase']);
    expect(MINIMAP_PLACE_METHODS).toEqual(['sift']);
  });

  it('validates every exported location mode and player style value', () => {
    const base = {
      v: PROTOCOL_VERSION, type: 'engine.location', seq: 0, affine: [1, 0, 0, 0, 1, 0], zoom: 1,
      inliers: 20, score: 0.8, floor_id: null, map_id: 2, seeded: false,
    };
    for (const mode of LOCATION_MODES) expect(validateEngineMessage({ ...base, mode }).ok).toBe(true);
    expect(validateEngineMessage({ ...base, mode: 'bogus' }).ok).toBe(false);
    for (const style of PLAYER_STYLES) {
      expect(validateEngineMessage({ ...base, player: { x: 1, y: 2, radius: 3, score: 0.9, style } }).ok).toBe(true);
    }
    expect(validateEngineMessage({ ...base, player: { x: 1, y: 2, radius: 3, score: 0.9, style: 'ring' } }).ok).toBe(false);
  });
});
