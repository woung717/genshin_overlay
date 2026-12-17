// store.ts 직접 테스트: 합성 인터페이스의 평면 상태 접근과 액션 동작.
import { beforeEach, describe, expect, it } from 'vitest';
import { useApp } from '../../../src/store';

const initial = useApp.getInitialState();

beforeEach(() => {
  useApp.setState({
    capture: initial.capture,
    profile: null, profiles: [], profileEpoch: 0,
    engine: { state: 'idle', detail: '' },
    map: { open: false, located: false, zoom: null, floor: null, map_id: null },
    minimap: initial.minimap,
    hoyolabMap: initial.hoyolabMap,
    sync: initial.sync,
    gameWindows: [],
    filters: {},
    labels: [],
    markers: [],
    collapsed: false,
    panel: { opacity: 0.9, markerSize: 1.0, hideCollected: false },
    panelTab: 'markers',
    counts: null,
    armed: false,
    clickChord: 'Shift',
    chordMask: 2,
    receiving: false,
    clickMode: false,
    inputState: 0,
  });
});

describe('store', () => {
  it('exposes flat composed state fields and defaults', () => {
    const state = useApp.getState();
    expect(state.panel).toMatchObject({ opacity: 0.9, markerSize: 1.0, hideCollected: false });
    expect(state.panelTab).toBe('markers');
    expect(state.minimap).toMatchObject({ enabled: true, auto: true, active: false, scale: 1 });
    expect(state.hoyolabMap).toMatchObject({ enabled: false, follow: true, opacity: 0.8, size_max_width: 720 });
    expect(state.clickChord).toBe('Shift');
    expect(state.chordMask).toBe(2);
    expect(state.engine).toEqual({ state: 'idle', detail: '' });
  });

  it('updates composed slices through actions', () => {
    const state = useApp.getState();
    state.setEngine({ state: 'tracking', detail: 'ok' });
    state.setMap({ open: true, located: true, zoom: 2, floor: 1, map_id: 2 });
    state.setArmed(true);
    state.setClickChord('Ctrl', 1);
    state.setPanel({ opacity: 0.7, markerSize: 1.4, hideCollected: true });
    state.setFilters({ '4': false });
    state.setMarkers([{ map_id: 2, point_id: 1, label_id: 4, x: 1, y: 2, collected: false, favorite: false }]);
    const next = useApp.getState();
    expect(next.engine.state).toBe('tracking');
    expect(next.map).toMatchObject({ open: true, located: true, zoom: 2, floor: 1, map_id: 2 });
    expect(next.armed).toBe(true);
    expect(next.clickChord).toBe('Ctrl');
    expect(next.chordMask).toBe(1);
    expect(next.panel.markerSize).toBe(1.4);
    expect(next.filters).toEqual({ '4': false });
    expect(next.markers).toHaveLength(1);
  });
});
