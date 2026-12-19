// 지도 모드 overTarget은 패널/툴팁 DOM rect + 표시 마커 공용 기하로 계산한다.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  state: {
    lastCursorLocal: null as { x: number; y: number } | null,
    currentMarkers: [] as Array<{ map_id: number; point_id: number; label_id: number; x: number; y: number; collected: boolean; favorite: boolean }>,
    markerZoomScale: 1,
    inputTargets: [] as Array<{ x: number; y: number; width: number; height: number }>,
    registeredMarkerKeys: new Set<string>(),
  },
  minimapOver: vi.fn(() => false),
  markerSize: 1,
}));

vi.mock('electron', () => ({ screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }) } }));
vi.mock('../../electron/main-state', () => ({ S: mocks.state }));
vi.mock('../../electron/data/db', () => ({ log: vi.fn() }));
vi.mock('../../electron/main/overlay/broadcast', () => ({ broadcast: vi.fn() }));
vi.mock('../../electron/main/minimap/minimap-runtime-state', () => ({
  isMinimapInputMode: () => false,
  minimapCursorOverMarker: mocks.minimapOver,
}));
vi.mock('../../electron/main/panel/panel-preferences', () => ({
  panelPreferences: () => ({ opacity: 0.9, markerSize: mocks.markerSize, hideCollected: false }),
}));

import { computeOverTarget, cursorOverMapMarker } from '../../electron/main/overlay/overlay-input';

const marker = (over: Partial<{ map_id: number; point_id: number; label_id: number; x: number; y: number }> = {}) => ({
  map_id: 2, point_id: 1, label_id: 4, x: 200, y: 100, collected: false, favorite: false, ...over,
});

beforeEach(() => {
  mocks.state.lastCursorLocal = null;
  mocks.state.currentMarkers = [];
  mocks.state.markerZoomScale = 1;
  mocks.state.inputTargets = [];
  mocks.state.registeredMarkerKeys = new Set();
  mocks.markerSize = 1;
  mocks.minimapOver.mockClear();
});

describe('map mode overTarget geometric hit testing', () => {
  it('detects a marker from S.currentMarkers without any renderer marker DOM rect', () => {
    mocks.state.currentMarkers = [marker({ label_id: 4, x: 200, y: 100 })];
    mocks.state.inputTargets = [];
    mocks.state.registeredMarkerKeys = new Set();
    expect(cursorOverMapMarker({ x: 200, y: 100 })).toBe(true);
    expect(cursorOverMapMarker({ x: 213, y: 113 })).toBe(true);

    mocks.state.lastCursorLocal = { x: 200, y: 100 };
    expect(computeOverTarget()).toBe(true);
    mocks.state.lastCursorLocal = { x: 500, y: 500 };
    expect(computeOverTarget()).toBe(false);
  });

  it('uses map pin anchor dy for shrine/statue markers', () => {
    // label 2(신상): 중심 y = 100 - 12.5 = 87.5, 반폭 13 → y 74.5..100.5
    mocks.state.currentMarkers = [marker({ label_id: 2, x: 200, y: 100 })];
    expect(cursorOverMapMarker({ x: 200, y: 87.5 })).toBe(true);
    expect(cursorOverMapMarker({ x: 200, y: 100 })).toBe(true);
    expect(cursorOverMapMarker({ x: 200, y: 105 })).toBe(false);
    expect(cursorOverMapMarker({ x: 200, y: 73 })).toBe(false);
  });

  it('accepts panel/tooltip DOM target rects and excludes markers omitted from the displayed list', () => {
    const occluded = marker({ point_id: 9, label_id: 4, x: 300, y: 300 });
    mocks.state.currentMarkers = []; // 패널 가림 등으로 표시 목록에서 제외된 마커
    mocks.state.inputTargets = [{ x: 10, y: 20, width: 100, height: 40 }];
    mocks.state.lastCursorLocal = { x: 50, y: 30 };
    expect(computeOverTarget()).toBe(true);

    // 패널/툴팁 밖 + 가려진 마커의 예전 좌표 → false.
    mocks.state.lastCursorLocal = { x: occluded.x, y: occluded.y };
    expect(computeOverTarget()).toBe(false);

    // 표시 목록에 있으면 같은 좌표가 기하 히트로 true.
    mocks.state.currentMarkers = [occluded];
    expect(computeOverTarget()).toBe(true);
  });

  it('respects marker zoom scale in the main hit test', () => {
    mocks.state.currentMarkers = [marker({ label_id: 4, x: 200, y: 100 })];
    // zoom 1.44 → radius 18, hitHalf 18
    mocks.state.markerZoomScale = 1.44;
    expect(cursorOverMapMarker({ x: 218, y: 118 })).toBe(true);
    expect(cursorOverMapMarker({ x: 219, y: 100 })).toBe(false);
  });
});
