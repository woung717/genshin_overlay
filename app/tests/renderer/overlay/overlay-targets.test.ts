// useOverlayTargets: 마커별 DOM 조회 없이 store 마커로 markerKeys를 계산한다.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { overlayMarkerKeys } from '../../../src/overlay/hooks/useOverlayTargets';

describe('overlay target markerKeys computation', () => {
  it('derives marker keys from the rendered marker list without DOM queries', () => {
    expect(overlayMarkerKeys([
      { map_id: 2, point_id: 10 },
      { map_id: 2, point_id: 11 },
      { map_id: 2, point_id: 10 },
      { map_id: 7, point_id: 1 },
    ])).toEqual(['2:10', '2:11', '7:1']);
    expect(overlayMarkerKeys([
      { map_id: 2, point_id: 10 },
      { map_id: 2, point_id: 11 },
    ])).toHaveLength(2);
    expect(overlayMarkerKeys([{ map_id: Number.NaN, point_id: 1 }])).toEqual([]);
    expect(overlayMarkerKeys([])).toEqual([]);
  });

  it('publishes only panel/tooltip DOM targets and does not query per-marker hit elements', () => {
    const source = fs.readFileSync(path.resolve(process.cwd(), 'src/overlay/hooks/useOverlayTargets.ts'), 'utf8');
    expect(source).not.toContain('data-marker-hit="1"');
    expect(source).not.toContain("'[data-marker-hit");
    expect(source).not.toContain('data-map-id');
    expect(source).not.toContain('data-point-id');
    expect(source).toContain('[data-input-target="1"]');
    expect(source).toContain('occlusionFractions(panelRoots, viewport)');
  });
});
