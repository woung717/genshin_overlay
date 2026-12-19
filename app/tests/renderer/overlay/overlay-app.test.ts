// OverlayApp 직접 테스트: 순수 히트타깃 기하·probe 스냅샷과 초기 렌더 게이팅.
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/bridge', () => ({
  bridge: {
    invoke: vi.fn(async () => null),
    input: { setReady: vi.fn(), setTargets: vi.fn(), onMarkersShift: vi.fn(() => () => undefined) },
  },
}));

import OverlayApp from '../../../src/overlay/OverlayApp';
import { useApp, type AppState, type MarkerItem } from '../../../src/store';
import {
  clipElementRect, clipRectToViewport, intersectRects, isEmptyRect, occlusionFractions,
  rectInsideViewport, subtractRect, subtractRects,
} from '../../../src/overlay/model/overlayGeometry';
import { buildOverlayProbe, buildProbeMarkerRects, countPixiVisible, isVisibleProbeRect } from '../../../src/overlay/model/overlayProbe';
import { overlayColors } from '../../../src/overlay/model/overlayTheme';
import { useOverlayRuntime } from '../../../src/overlay/hooks/useOverlayRuntime';

const rect = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });

describe('overlay geometry', () => {
  it('intersects and subtracts rectangles without producing empty slivers', () => {
    expect(isEmptyRect(null)).toBe(true);
    expect(isEmptyRect(rect(0, 0, 0, 10))).toBe(true);
    expect(isEmptyRect(rect(0, 0, 10, 10))).toBe(false);
    expect(intersectRects(rect(0, 0, 10, 10), rect(10, 0, 10, 10))).toBeNull();
    expect(intersectRects(rect(0, 0, 10, 10), rect(5, 5, 10, 10))).toEqual(rect(5, 5, 5, 5));

    const pieces = subtractRect(rect(0, 0, 100, 100), rect(20, 20, 30, 30));
    expect(pieces).toEqual([
      rect(0, 0, 20, 100),
      rect(50, 0, 50, 100),
      rect(20, 0, 30, 20),
      rect(20, 50, 30, 50),
    ]);
    expect(subtractRects(rect(0, 0, 10, 10), [rect(0, 0, 10, 10)])).toEqual([]);
    expect(subtractRects(rect(0, 0, 10, 10), [rect(20, 20, 5, 5)])).toEqual([rect(0, 0, 10, 10)]);
  });

  it('clips to scroll ancestors and viewport with clipping flags', () => {
    const scrollParent = {
      parentElement: null,
      clientLeft: 0,
      clientTop: 0,
      clientWidth: 100,
      clientHeight: 100,
      getBoundingClientRect: () => ({ x: 10, y: 10, width: 100, height: 100 }),
    };
    const el = { parentElement: scrollParent } as unknown as HTMLElement;
    const clipped = clipElementRect(el, rect(0, 0, 200, 200), {
      getStyle: () => ({ overflowY: 'auto', overflowX: 'hidden' }),
      viewport: { width: 200, height: 200 },
      root: null,
    });
    expect(clipped).toEqual({ rect: rect(10, 10, 100, 100), scrollClipped: true, viewportClipped: false });

    const outside = clipElementRect(el, rect(210, 210, 100, 100), {
      getStyle: () => ({ overflowY: 'visible', overflowX: 'visible' }),
      viewport: { width: 200, height: 200 },
      root: null,
    });
    expect(outside.rect).toBeNull();
    expect(outside.viewportClipped).toBe(true);

    expect(clipRectToViewport(rect(10, 10, 50, 50), { width: 100, height: 100 }))
      .toEqual({ rect: rect(10, 10, 50, 50), viewportClipped: false });
    expect(clipRectToViewport(rect(90, 90, 50, 50), { width: 100, height: 100 }))
      .toEqual({ rect: rect(90, 90, 10, 10), viewportClipped: true });
  });

  it('checks viewport insets and normalizes panel occlusions', () => {
    expect(rectInsideViewport(rect(0, 0, 100, 100), { width: 100, height: 100 })).toBe(true);
    expect(rectInsideViewport(rect(95, 0, 10, 10), { width: 100, height: 100 })).toBe(false);
    expect(rectInsideViewport(rect(0, 0, 0, 10), { width: 100, height: 100 })).toBe(false);
    expect(occlusionFractions([rect(-10, 10, 50, 200)], { width: 200, height: 100 }))
      .toEqual([rect(0, 0.1, 0.25, 1)]);
  });
});

describe('overlay probe', () => {
  it('filters offscreen geometric marker boxes and counts visible Pixi children', () => {
    expect(isVisibleProbeRect({ x: 10, y: 20, w: 20, h: 20 }, { width: 100, height: 100 })).toBe(true);
    expect(isVisibleProbeRect({ x: -100, y: 20, w: 20, h: 20 }, { width: 100, height: 100 })).toBe(false);
    expect(isVisibleProbeRect({ x: 10, y: 20, w: 0, h: 20 }, { width: 100, height: 100 })).toBe(false);
    expect(countPixiVisible(null)).toBe(-1);
    const pixi = {
      cssW: 100, cssH: 100, backingW: 200, backingH: 200, resolution: 2,
      rendererName: 'webgl', rendererType: 1, tickerStarted: false,
      children: [{ x: 50, y: 50 }, { x: 150, y: 50 }, { x: -1, y: 0 }],
    };
    expect(countPixiVisible(pixi)).toBe(1);

    const marker: MarkerItem = { map_id: 2, point_id: 7, label_id: 4, x: 10, y: 20, collected: false, favorite: false };
    const offscreen: MarkerItem = { map_id: 2, point_id: 8, label_id: 4, x: -100, y: -100, collected: false, favorite: false };
    const state = {
      ...useApp.getState(),
      markers: [marker, offscreen],
      counts: { total: 1, collected: 0 },
      profile: { id: 'p1', name: '기본', kind: 'local', account_id: null },
    } as AppState;
    const probe = buildOverlayProbe(state, {
      domTargets: [{ x: 0, y: 0, w: 10, h: 10 }, { x: 0, y: 0, w: 0, h: 10 }],
      pixiState: pixi,
      published: { rects: 2, markerKeys: 1, occludedMarkers: 0, offscreenMarkers: 1, scrollClippedTargets: 0, viewportClippedTargets: 0, ok: true },
      viewport: { width: 100, height: 100 },
    });
    expect(probe.profileId).toBe('p1');
    expect(probe.markerCount).toBe(2);
    expect(probe.screenMarkerCount).toBe(1);
    expect(probe.pixiVisible).toBe(1);
    expect(probe.domAllTargets).toBe(1);
    expect(probe.firstDomPointId).toBe(7);
    expect(probe.firstDomMarker).toEqual({ x: -3, y: 7, w: 26, h: 26, pointId: 7, mapId: 2 });
    expect(probe.markerAtFirstDom).toEqual(marker);
    expect(probe.canvasCss).toEqual({ w: 100, h: 100 });
    expect(probe.pixiRenderer).toEqual({ name: 'webgl', type: 1, tickerStarted: false });
    expect(probe.publishedStats).toMatchObject({ rects: 2, markerKeys: 1, ok: true });
  });

  it('computes probe marker boxes from map anchor dy, zoom scale and minimap shift/visibility', () => {
    const base = useApp.getState();
    const pin: MarkerItem = { map_id: 2, point_id: 9, label_id: 2, x: 200, y: 80, collected: false, favorite: false };
    const mapState = {
      ...base,
      markers: [pin],
      panel: { ...base.panel, markerSize: 1 },
      map: { ...base.map, open: true, marker_zoom_scale: 1 },
      minimap: { ...base.minimap, active: false },
    } as AppState;
    const mapProbe = buildOverlayProbe(mapState, {
      markerGeometry: {},
      domTargets: [],
      pixiState: null,
      published: null,
      viewport: { width: 500, height: 500 },
    });
    // 핀 중심 y = 80 - 12.5 = 67.5, 반폭 13 → top 54.5
    expect(mapProbe.firstDomMarker).toEqual({ x: 187, y: 54.5, w: 26, h: 26, pointId: 9, mapId: 2 });
    expect(mapProbe.markerAtFirstDom).toEqual(pin);

    const near: MarkerItem = { map_id: 2, point_id: 1, label_id: 2, x: 100, y: 100, collected: false, favorite: false };
    const far: MarkerItem = { map_id: 2, point_id: 2, label_id: 2, x: 300, y: 100, collected: false, favorite: false };
    const minimapState = {
      ...base,
      markers: [near, far],
      panel: { ...base.panel, markerSize: 1 },
      map: { ...base.map, marker_zoom_scale: 1 },
      minimap: { ...base.minimap, active: true, circle: { x: 120, y: 100, radius: 100 } },
    } as AppState;
    const rects = buildProbeMarkerRects(minimapState, { shift: { x: 10, y: 5 } });
    // 미니맵 반폭 14, shift (110,105) → top-left (96,91); 원 밖 먼 마커는 가시성 필터로 빠짐.
    expect(rects).toEqual([{ x: 96, y: 91, w: 28, h: 28, pointId: 1, mapId: 2 }]);
    const miniProbe = buildOverlayProbe(minimapState, {
      markerGeometry: { shift: { x: 10, y: 5 } },
      domTargets: [],
      pixiState: null,
      published: null,
      viewport: { width: 500, height: 500 },
    });
    expect(miniProbe.screenMarkerCount).toBe(1);
    expect(miniProbe.firstDomPointId).toBe(1);
    expect(miniProbe.markerAtFirstDom).toEqual(near);
  });

  it('renders nothing until the store snapshot is ready', () => {
    const html = renderToStaticMarkup(React.createElement(OverlayApp));
    expect(html).toContain('<div');
    expect(html).not.toContain('data-overlay-root');
  });
});


describe('overlay theme and runtime', () => {
  it('keeps overlay color tokens stable for panels and tooltips', () => {
    expect(overlayColors.panelBg).toBe('#12161c');
    expect(overlayColors.panelAccent).toBe('#7deec0');
    expect(overlayColors.tooltipBg).toBe('#0f151b');
    expect(overlayColors.tooltipImageBg).toBe('#0a0f13');
    expect(overlayColors.testBannerBg).toBe('#122a25');
  });

  it('exposes an initial not-ready runtime for the overlay bootstrap', () => {
    function RuntimeProbe(): React.ReactElement {
      const runtime = useOverlayRuntime();
      return React.createElement('span', null, `${runtime.ready}:${runtime.armed}:${runtime.collapsed}:${runtime.rootRef.current === null}`);
    }
    const html = renderToStaticMarkup(React.createElement(RuntimeProbe));
    expect(html).toBe('<span>false:false:false:true</span>');
  });
});
