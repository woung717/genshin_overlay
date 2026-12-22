import { describe, expect, it } from 'vitest';
import { EMPTY_HOVER_UI, hoverReducer } from '../../../src/overlay/model/markerHoverState';
import type { HoverMarker } from '../../../src/overlay/model/markerCanvasModel';

const hover = (pointId: number): HoverMarker => ({
  marker: { map_id: 2, point_id: pointId, label_id: 4, x: 100, y: 50, collected: false, favorite: false },
  anchor: { x: 100, y: 50 },
});
const loading = (pointId: number) => ({ point_id: pointId, state: 'loading' as const });
const image = { url: 'https://x/a.png', alt: '사진' };

describe('markerHoverState', () => {
  it('keeps the large image open when hover changes or only hover is cleared', () => {
    let state = hoverReducer(EMPTY_HOVER_UI, { type: 'enter', hover: hover(1), detail: loading(1) });
    state = hoverReducer(state, { type: 'openLargeImage', image });
    expect(state.largeImage).toEqual(image);

    // 다른 마커로 호버가 옮겨가도 큰 이미지는 유지한다.
    const moved = hoverReducer(state, { type: 'enter', hover: hover(2), detail: loading(2) });
    expect(moved.largeImage).toEqual(image);
    expect(moved.hover?.marker.point_id).toBe(2);

    // 마커를 벗어나 호버만 지워도 큰 이미지는 유지한다.
    const left = hoverReducer(moved, { type: 'clearHover' });
    expect(left.hover).toBeNull();
    expect(left.detail).toBeNull();
    expect(left.largeImage).toEqual(image);
  });

  it('closes the large image only on explicit clear (chord release/mode change) or image error', () => {
    let state = hoverReducer(EMPTY_HOVER_UI, { type: 'enter', hover: hover(1), detail: loading(1) });
    state = hoverReducer(state, { type: 'openLargeImage', image });
    expect(hoverReducer(state, { type: 'clear' }).largeImage).toBeNull();

    const failed = hoverReducer(state, { type: 'largeImageError', url: image.url });
    expect(failed.largeImage).toBeNull();
    expect(failed.brokenImages[image.url]).toBe(true);
  });
});
