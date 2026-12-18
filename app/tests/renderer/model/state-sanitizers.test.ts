// storeSync payload 정규화기 직접 테스트: 유효 입력 보존과 손상된 IPC payload 거부.
import { describe, expect, it } from 'vitest';
import {
  isRecordLike, parseCaptureDiagnostics, parseCollapsed, parseCounts, parseFilters,
  parseGameWindows, parseLabels, parseMapViewState, parsePanelState, parseProfileEpoch,
  parseProfileInfo, parseProfiles,
} from '../../../src/overlay/sync/stateSanitizers';

const profile = { id: 'p1', name: '여행자', kind: 'local', account_id: null };

const gameWindow = {
  title: '원신', process_name: 'Genshin.exe', pid: 20, window_id: '101',
  coordinate_space: 'dip', active: true, visible: true, minimized: false,
  content_rect: { x: 0, y: 0, width: 1280, height: 720 },
};

const capture = {
  revision: 4, selected: { pid: 20, window_id: '101', title: '원신' }, selection: 'confirmed',
  requested: true, engineReady: true, engineState: 'starting', detail: '',
  frames: 0, lastFrameAt: 0, width: 1280, height: 720,
  window: { visible: true, minimized: false, active: true, reason: null },
  mapOpen: false, located: false, mapId: null, floorId: null,
  score: 0, markers: 0, overlayVisible: false, testUntil: 0,
  events: [{ at: 1, text: 'ready' }], inputError: 'none',
};

describe('stateSanitizers', () => {
  it('recognizes records and validates profile payloads', () => {
    expect(isRecordLike({})).toBe(true);
    expect(isRecordLike([])).toBe(false);
    expect(isRecordLike(null)).toBe(false);
    expect(isRecordLike('x')).toBe(false);
    expect(parseProfileInfo(profile)).toEqual(profile);
    expect(parseProfileInfo({ ...profile, kind: 'other' })).toBeNull();
    expect(parseProfileInfo({ ...profile, account_id: 5 })).toBeNull();
    expect(parseProfiles([profile])).toEqual([profile]);
    expect(parseProfiles([profile, {}])).toBeNull();
    expect(parseProfiles('x')).toBeNull();
    expect(parseProfileEpoch(3)).toBe(3);
    expect(parseProfileEpoch(0)).toBe(0);
    expect(parseProfileEpoch(-1)).toBeNull();
    expect(parseProfileEpoch(1.5)).toBeNull();
    expect(parseProfileEpoch('3')).toBeNull();
  });

  it('normalizes filters, panel, counts and collapsed values', () => {
    expect(parseFilters({ 1: true, 2: false })).toEqual({ 1: true, 2: false });
    expect(parseFilters({ 1: 'yes' })).toBeNull();
    expect(parseFilters(null)).toBeNull();
    expect(parsePanelState({ opacity: 0.8, markerSize: 1.2, hideCollected: false }))
      .toEqual({ opacity: 0.8, markerSize: 1.2, hideCollected: false });
    expect(parsePanelState({
      opacity: 0.8, markerSize: 1.2, hideCollected: true,
      regionFilters: { 2: true }, treeExpanded: { '2:1': false },
    })).toEqual({
      opacity: 0.8, markerSize: 1.2, hideCollected: true,
      regionFilters: { 2: true }, treeExpanded: { '2:1': false },
    });
    expect(parsePanelState({ opacity: '0.8', markerSize: 1, hideCollected: false })).toBeNull();
    expect(parsePanelState({ opacity: 0.8, markerSize: 1, hideCollected: false, regionFilters: { 2: 1 } })).toBeNull();
    expect(parseCounts(null)).toBeNull();
    expect(parseCounts({ total: 3, collected: 1 })).toEqual({ total: 3, collected: 1 });
    expect(parseCounts({ total: Number.NaN, collected: 1 })).toBeUndefined();
    expect(parseCounts(undefined)).toBeUndefined();
    expect(parseCollapsed(false)).toBe(false);
    expect(parseCollapsed('yes')).toBeNull();
  });

  it('validates game window lists and drops malformed rows', () => {
    expect(parseGameWindows([gameWindow])).toEqual([gameWindow]);
    expect(parseGameWindows([{
      title: '원신', process_name: 'Genshin.exe', pid: 20,
      visible: true, minimized: false, content_rect: null,
    }])).toEqual([{
      title: '원신', process_name: 'Genshin.exe', pid: 20,
      visible: true, minimized: false, content_rect: null,
    }]);
    expect(parseGameWindows('x')).toBeNull();
    expect(parseGameWindows([{ ...gameWindow, title: 1 }])).toBeNull();
    expect(parseGameWindows([{ ...gameWindow, coordinate_space: 'screen' }])).toBeNull();
    expect(parseGameWindows([{ ...gameWindow, active: 'yes' }])).toBeNull();
    expect(parseGameWindows([{ ...gameWindow, content_rect: { x: 0, y: 0, width: 1 } }])).toBeNull();
    expect(parseGameWindows([{ ...gameWindow, window_id: 4 }])).toBeNull();
  });

  it('validates capture diagnostics including optional fields', () => {
    expect(parseCaptureDiagnostics(capture)).toEqual(capture);
    const minimal = { ...capture, selected: null, window: null, inputError: undefined, revision: undefined, events: [] };
    const parsed = parseCaptureDiagnostics(minimal);
    expect(parsed).toMatchObject({ selected: null, window: null, events: [], engineReady: true });
    expect(parsed && 'revision' in parsed).toBe(false);
    expect(parseCaptureDiagnostics({ ...capture, revision: Number.NaN })).toBeNull();
    expect(parseCaptureDiagnostics({ ...capture, selection: 'unknown' })).toBeNull();
    expect(parseCaptureDiagnostics({ ...capture, selected: { pid: 'bad', title: 'x' } })).toBeNull();
    expect(parseCaptureDiagnostics({ ...capture, window: { visible: true, minimized: false, reason: 4 } })).toBeNull();
    expect(parseCaptureDiagnostics({ ...capture, mapId: '2' })).toBeNull();
    expect(parseCaptureDiagnostics({ ...capture, events: [{ at: 1, text: 4 }] })).toBeNull();
    expect(parseCaptureDiagnostics({ ...capture, inputError: 5 })).toBeNull();
    expect(parseCaptureDiagnostics({ ...capture, engineState: 'bogus' })).toBeNull();
    expect(parseCaptureDiagnostics(null)).toBeNull();
  });

  it('validates map state and label lists', () => {
    const map = {
      open: true, located: true, zoom: 2.5, floor: null, map_id: 7,
      captured_at: 123, marker_zoom_scale: 1.2,
    };
    expect(parseMapViewState(map)).toEqual(map);
    expect(parseMapViewState({ open: false, located: false, zoom: null, floor: null, map_id: null }))
      .toEqual({ open: false, located: false, zoom: null, floor: null, map_id: null });
    expect(parseMapViewState({ ...map, zoom: Number.NaN })).toBeNull();
    expect(parseMapViewState({ ...map, open: 'yes' })).toBeNull();
    expect(parseMapViewState({ ...map, captured_at: '1' })).toBeNull();
    expect(parseMapViewState(null)).toBeNull();

    const label = {
      label_id: 4, name: '신상', parent_id: 1, icon: 'icon.png',
      regions: [{ map_id: 2, area_id: 3, name: '몬드' }],
    };
    expect(parseLabels([label])).toEqual([label]);
    expect(parseLabels([{ label_id: 4, name: '신상', parent_id: 1 }]))
      .toEqual([{ label_id: 4, name: '신상', parent_id: 1 }]);
    expect(parseLabels('x')).toBeNull();
    expect(parseLabels([{ ...label, label_id: '4' }])).toBeNull();
    expect(parseLabels([{ ...label, icon: 4 }])).toBeNull();
    expect(parseLabels([{ ...label, regions: [{ map_id: 2, area_id: '3', name: '몬드' }] }])).toBeNull();
    expect(parseLabels([{ ...label, regions: 'bad' }])).toBeNull();
  });
});
