// MarkerCanvas 직접 테스트: 추출된 순수 기하/상태 로직과 DOM 히트 레이어 렌더링.
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/bridge', () => ({
  bridge: {
    invoke: vi.fn(async () => null),
    input: { onMarkersShift: vi.fn(() => () => undefined), setReady: vi.fn(), setTargets: vi.fn() },
  },
}));

import MarkerCanvas from '../../../src/overlay/MarkerCanvas';
import { useApp, type AppState, type MarkerItem } from '../../../src/store';
import {
  computeMarkerVisibility, detailErrorText, hoverAnchor, hoverTooltipGap, markerDisplayMetrics, markerFrameColor, markerHitLayout,
  markerKey, markerStyleKey, nextBrokenImages, parseMarkersShift, pickClickedMarker,
  pickMarkerAtPoint, sanitizeDetailResult, shiftedHoverMarker, tooltipImageUrl, tooltipLabel,
} from '../../../src/overlay/model/markerCanvasModel';
import { placeDetailTooltip } from '../../../src/overlay/model/detailTooltip';

const TOOLTIP_IMAGE_URL = 'https://x/a.png';

const marker = (over: Partial<MarkerItem> = {}): MarkerItem => ({
  map_id: 2, point_id: 10, label_id: 4, x: 100, y: 50, collected: false, favorite: false, ...over,
});

function setStore(patch: Partial<AppState>): void {
  Object.assign(useApp.getInitialState(), patch);
  useApp.setState(patch);
}

beforeEach(() => {
  const s = useApp.getInitialState();
  setStore({
    markers: [],
    panel: { ...s.panel, opacity: 0.9, markerSize: 1, hideCollected: false },
    map: { ...s.map, open: true, marker_zoom_scale: 1 },
    minimap: { ...s.minimap, active: false },
  });
});

describe('markerCanvasModel', () => {
  it('builds keys, parses shift payloads and derives frame colors/styles', () => {
    expect(markerKey({ map_id: 2, point_id: 7 })).toBe('2:7');
    expect(parseMarkersShift({ x: 3, y: -4 })).toEqual({ x: 3, y: -4 });
    expect(parseMarkersShift({ x: 3, y: Number.NaN })).toBeNull();
    expect(parseMarkersShift({ x: '3', y: 4 })).toBeNull();
    expect(parseMarkersShift(null)).toBeNull();
    expect(markerFrameColor(marker({ favorite: true }))).toBe(0xf5ce71);
    expect(markerFrameColor(marker({ collected: true }))).toBe(0x8b969c);
    expect(markerFrameColor(marker())).toBe(0xe5efeb);
    expect(markerStyleKey(13, marker({ collected: true }), true)).toBe('13:true:false:true');
    expect(markerStyleKey(13, marker({ collected: true }), false)).not.toBe(markerStyleKey(13, marker({ collected: true }), true));
  });

  it('computes map/minimap metrics and anchored hit rectangles', () => {
    expect(markerDisplayMetrics(false, 1, 1)).toEqual({ radius: 12.5, hitHalf: 13, iconFactor: 1.65 });
    expect(markerDisplayMetrics(true, 1, 1)).toEqual({ radius: 8.5, hitHalf: 14, iconFactor: 1.6 });
    const pin = marker({ label_id: 2, x: 200, y: 80 });
    expect(markerHitLayout(pin, false, 1, 1, 12.5)).toEqual({ left: 187, top: 54.5, width: 26, height: 26 });
    expect(markerHitLayout(pin, true, 1, 1, 12.5)).toEqual({ left: 186, top: 66, width: 28, height: 28 });
    const item = marker({ label_id: 4, x: 100, y: 50 });
    expect(markerHitLayout(item, false, 1, 1, 12.5)).toEqual({ left: 87, top: 37, width: 26, height: 26 });
  });

  it('hides markers outside the minimap circle and nulls them without a circle', () => {
    const markers = [marker({ point_id: 1, x: 0, y: 0 }), marker({ point_id: 2, x: 100, y: 0 })];
    const mapVisible = computeMarkerVisibility(markers, { x: 5, y: 5 }, false, null, 1);
    expect([...mapVisible.values()]).toEqual([true, true]);
    const circle = { x: 0, y: 0, radius: 50 };
    const miniVisible = computeMarkerVisibility(markers, { x: 0, y: 0 }, true, circle, 1);
    expect(miniVisible.get('2:1')).toBe(true);
    expect(miniVisible.get('2:2')).toBe(false);
    const noCircle = computeMarkerVisibility(markers, { x: 0, y: 0 }, true, null, 1);
    expect([...noCircle.values()]).toEqual([false, false]);
  });

  it('picks the nearest visible minimap marker to the click point', () => {
    const a = marker({ point_id: 1, x: 0, y: 0 });
    const b = marker({ point_id: 2, x: 10, y: 0 });
    const visibility = new Map([['2:1', true], ['2:2', true]]);
    expect(pickClickedMarker(a, [a, b], false, { x: 0, y: 0 }, 1, visibility, { x: 9, y: 0 })).toBe(a);
    expect(pickClickedMarker(a, [a, b], true, { x: 0, y: 0 }, 1, visibility, { x: 9, y: 0 })).toBe(b);
    const onlyA = new Map([['2:1', true], ['2:2', false]]);
    expect(pickClickedMarker(a, [a, b], true, { x: 0, y: 0 }, 1, onlyA, { x: 9, y: 0 })).toBe(a);
    expect(pickClickedMarker(a, [a, b], true, { x: 0, y: 0 }, 1, visibility, { x: 500, y: 500 })).toBe(a);
    expect(pickClickedMarker(a, [], true, { x: 0, y: 0 }, 1, visibility, { x: 0, y: 0 })).toBe(a);
  });

  it('places the tooltip outside the marker hit box so it never captures the pointer', () => {
    const pin = marker({ point_id: 12, label_id: 2, x: 200, y: 500 });
    const viewport = { width: 1400, height: 900 };
    for (const geometry of [{ markerSize: 1, zoomScale: 1 }, { markerSize: 2, zoomScale: 1.44 }]) {
      const anchor = hoverAnchor(pin, { x: 0, y: 0 }, geometry);
      const gap = hoverTooltipGap(geometry);
      const metrics = markerDisplayMetrics(false, geometry.markerSize, geometry.zoomScale);
      expect(gap).toBeGreaterThan(metrics.hitHalf);
      const placed = placeDetailTooltip(anchor, viewport, { gap });
      expect(placed.placement).toBe('above');
      // 위쪽 배치의 말풍선 하단(anchor.y - gap)이 히트박스 상단(anchor.y - hitHalf)보다 위에 있어야 한다.
      expect(anchor.y - gap).toBeLessThan(anchor.y - metrics.hitHalf);
      // 마커가 화면 위쪽에 있어 아래로 배치될 때도 히트박스와 겹치지 않는다.
      const topAnchor = { x: 200, y: 30 };
      const below = placeDetailTooltip(topAnchor, viewport, { gap });
      expect(below.placement).toBe('below');
      expect(below.top).toBeGreaterThan(topAnchor.y + metrics.hitHalf);
    }
  });

  it('picks overlapping map markers geometrically with pin anchor correction', () => {
    const pin = marker({ point_id: 1, label_id: 2, x: 200, y: 80 });
    const item = marker({ point_id: 2, label_id: 4, x: 200, y: 68 });
    // 핀은 y - radius(12.5) = 67.5 중심, 수집품은 68 중심으로 거의 겹친다.
    expect(pickMarkerAtPoint([pin, item], false, { x: 0, y: 0 }, 1, 1, undefined, { x: 200, y: 67.5 })).toBe(pin);
    expect(pickMarkerAtPoint([pin, item], false, { x: 0, y: 0 }, 1, 1, undefined, { x: 200, y: 68 })).toBe(item);
    // 핀 히트박스는 위로 이동해 좌표 아래쪽(예: y=80+14)은 히트박스 밖이다.
    expect(pickMarkerAtPoint([pin], false, { x: 0, y: 0 }, 1, 1, undefined, { x: 200, y: 95 })).toBeNull();
    expect(pickMarkerAtPoint([item], false, { x: 0, y: 0 }, 1, 1, undefined, { x: 500, y: 500 })).toBeNull();
  });

  it('picks map markers by nearest center when hit boxes overlap', () => {
    const a = marker({ point_id: 1, label_id: 4, x: 100, y: 100 });
    const b = marker({ point_id: 2, label_id: 4, x: 110, y: 108 });
    expect(pickMarkerAtPoint([a, b], false, { x: 0, y: 0 }, 1, 1, undefined, { x: 100, y: 100 })).toBe(a);
    expect(pickMarkerAtPoint([a, b], false, { x: 0, y: 0 }, 1, 1, undefined, { x: 109, y: 107 })).toBe(b);
  });

  it('applies minimap shift and circle visibility when resolving hover/click markers', () => {
    const a = marker({ point_id: 1, x: 100, y: 100 });
    const b = marker({ point_id: 2, x: 110, y: 100 });
    const shift = { x: 20, y: -10 };
    const visibility = new Map([['2:1', true], ['2:2', true]]);
    expect(pickMarkerAtPoint([a, b], true, shift, 1, 1, visibility, { x: 129, y: 90 })).toBe(b);
    const onlyA = new Map([['2:1', true], ['2:2', false]]);
    expect(pickMarkerAtPoint([a, b], true, shift, 1, 1, onlyA, { x: 130, y: 90 })).toBe(a);
    expect(pickMarkerAtPoint([a, b], true, shift, 1, 1, visibility, { x: 500, y: 500 })).toBeNull();
  });

  it('normalizes detail responses, error text, hover anchors and tooltip data', () => {
    const detail = {
      ok: true, point_id: 1, label_id: 4, label_name: '신상', content: '설명',
      image_url: null, fetched_at: 1234,
    };
    expect(sanitizeDetailResult(detail)).toEqual(detail);
    expect(sanitizeDetailResult(null)).toEqual({ ok: false, error: 'HoYoLAB 응답 형식 오류' });
    expect(sanitizeDetailResult({ ok: 'yes' })).toEqual({ ok: false, error: 'HoYoLAB 응답 형식 오류' });
    expect(sanitizeDetailResult({ ok: true, point_id: 1 })).toEqual({ ok: false, error: 'HoYoLAB 응답 형식 오류' });
    expect(sanitizeDetailResult({ ...detail, point_id: 0 })).toEqual({ ok: false, error: 'HoYoLAB 응답 형식 오류' });
    expect(sanitizeDetailResult({ ...detail, label_id: '4' })).toEqual({ ok: false, error: 'HoYoLAB 응답 형식 오류' });
    expect(sanitizeDetailResult({ ...detail, content: 5 })).toEqual({ ok: false, error: 'HoYoLAB 응답 형식 오류' });
    expect(sanitizeDetailResult({ ...detail, image_url: 5 })).toEqual({ ok: false, error: 'HoYoLAB 응답 형식 오류' });
    expect(sanitizeDetailResult({ ...detail, fetched_at: Number.NaN })).toEqual({ ok: false, error: 'HoYoLAB 응답 형식 오류' });
    expect(sanitizeDetailResult({ ok: false })).toEqual({ ok: false, error: 'HoYoLAB 마커 상세를 읽지 못했습니다.' });
    expect(sanitizeDetailResult({ ok: false, error: 'x'.repeat(400) }).error).toHaveLength(300);
    expect(detailErrorText({})).toBe('HoYoLAB 마커 상세를 읽지 못했습니다.');
    expect(detailErrorText({ error: 'x'.repeat(400) })).toHaveLength(300);

    const current = { marker: marker({ point_id: 10, x: 10, y: 20 }), anchor: { x: 10, y: 20 } };
    expect(shiftedHoverMarker(current, [marker({ point_id: 10, x: 30, y: 40 })], { x: 5, y: -2 }))
      .toEqual({ marker: marker({ point_id: 10, x: 30, y: 40 }), anchor: { x: 35, y: 38 } });
    expect(shiftedHoverMarker(current, [marker({ point_id: 99 })], { x: 0, y: 0 })).toBeNull();

    // 핀형 마커(2/3)의 말풍선 기준점은 히트박스/표시 중심과 같아야 한다.
    const pin = marker({ point_id: 12, label_id: 2, x: 200, y: 80 });
    expect(hoverAnchor(pin, { x: 0, y: 0 }, { markerSize: 1, zoomScale: 1 })).toEqual({ x: 200, y: 67.5 });
    expect(hoverAnchor(marker({ label_id: 4 }), { x: 3, y: -2 }, { markerSize: 1, zoomScale: 1 })).toEqual({ x: 103, y: 48 });
    expect(shiftedHoverMarker({ marker: pin, anchor: { x: 200, y: 67.5 } }, [pin], { x: 0, y: 0 }, { markerSize: 1, zoomScale: 1 }))
      .toEqual({ marker: pin, anchor: { x: 200, y: 67.5 } });

    const names = new Map([[4, '신상']]);
    expect(tooltipLabel({ label_name: '서버 이름' }, names, marker())).toBe('서버 이름');
    expect(tooltipLabel({ label_name: null }, names, marker())).toBe('신상');
    expect(tooltipLabel(null, names, marker({ label_id: 7, point_id: 33 }))).toBe('HoYoLAB 마커 #33');
    expect(tooltipImageUrl({ image_url: TOOLTIP_IMAGE_URL }, {})).toBe(TOOLTIP_IMAGE_URL);
    expect(tooltipImageUrl({ image_url: TOOLTIP_IMAGE_URL }, { [TOOLTIP_IMAGE_URL]: true })).toBeNull();
    expect(tooltipImageUrl({ image_url: null }, {})).toBeNull();
    expect(nextBrokenImages({}, 'u')).toEqual({ u: true });
    const prev = { u: true };
    expect(nextBrokenImages(prev, 'u')).toBe(prev);
  });
});

describe('MarkerCanvas rendering', () => {
  it('renders a single full-window hit layer without per-marker DOM hit boxes', () => {
    setStore({
      markers: [
        marker({ point_id: 10, label_id: 4, x: 100, y: 50 }),
        marker({ point_id: 11, label_id: 2, x: 200, y: 80, collected: true, favorite: true }),
      ],
      panel: { ...useApp.getInitialState().panel, markerSize: 1, opacity: 0.9, hideCollected: false },
      map: { ...useApp.getInitialState().map, open: true, marker_zoom_scale: 1 },
      minimap: { ...useApp.getInitialState().minimap, active: false },
    });
    const html = renderToStaticMarkup(React.createElement(MarkerCanvas));
    expect(html).toContain('data-marker-hit-layer="1"');
    expect(html).not.toContain('data-marker-hit="1"');
    expect(html).not.toContain('data-marker-shift-layer');
    expect(html).not.toContain('data-map-id="2"');
    expect(html).not.toContain('data-point-id="10"');
    expect(html).not.toContain('data-point-id="11"');
    expect(html).not.toContain('left:87px');
    expect(html).not.toContain('width:26px');
    expect(html).toContain('pointer-events:auto');
  });
});
