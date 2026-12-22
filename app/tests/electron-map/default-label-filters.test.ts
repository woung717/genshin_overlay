import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_HIDDEN_MARKER_GROUP_IDS,
  defaultHiddenLabelIds,
  normalizeMarkerGroupName,
  type DefaultFilterLabelRow,
} from '../../electron/map/default-label-filters';

const APP = path.resolve(__dirname, '..', '..');

describe('defaultHiddenLabelIds', () => {
  it('hides only the excluded marker type groups and all of their children', () => {
    const labels: DefaultFilterLabelRow[] = [
      { label_id: 1, name: '워프 지점', parent_id: 0 },
      { label_id: 2, name: '일곱신상', parent_id: 1 },
      { label_id: 11, name: '광물', parent_id: 0 },
      { label_id: 12, name: '철 광석', parent_id: 11 },
      { label_id: 13, name: '자수정', parent_id: 11 },
      { label_id: 50, name: '적', parent_id: 0 },
      { label_id: 51, name: '슬라임', parent_id: 50 },
      { label_id: 60, name: '배낭 / 소재', parent_id: 0 },
      { label_id: 61, name: '가방', parent_id: 60 },
      { label_id: 10, name: '지역 특산물', parent_id: 0 },
      { label_id: 100, name: '바람버섯', parent_id: 10 },
      { label_id: 232, name: '낚시', parent_id: 0 },
      { label_id: 233, name: '물고기', parent_id: 232 },
      { label_id: 273, name: '동물', parent_id: 0 },
      { label_id: 274, name: '여우', parent_id: 273 },
      { label_id: 173, name: '목재', parent_id: 0 },
      { label_id: 174, name: '원목', parent_id: 173 },
    ];
    expect(defaultHiddenLabelIds(labels)).toEqual([
      10, 11, 12, 13, 50, 51, 60, 61, 100, 173, 174, 232, 233, 273, 274,
    ]);
  });

  it('matches names with non-breaking spaces and slash spacing differences', () => {
    expect(normalizeMarkerGroupName('배낭\u00a0/\u00a0소재')).toBe('배낭/소재');
    const labels: DefaultFilterLabelRow[] = [
      { label_id: 60, name: '배낭\u00a0/\u00a0소재', parent_id: 0 },
      { label_id: 61, name: '가방', parent_id: 60 },
    ];
    expect(defaultHiddenLabelIds(labels)).toEqual([60, 61]);
  });

  it('matches the bundled marker label tree roots', () => {
    const tree = JSON.parse(readFileSync(path.join(APP, 'assets', 'label_tree_map2.json'), 'utf8')) as {
      labels: Record<string, { id: number; name: string; parent: number }>;
    };
    const rows: DefaultFilterLabelRow[] = Object.values(tree.labels)
      .map((l) => ({ label_id: l.id, name: l.name, parent_id: l.parent }));
    const hidden = new Set(defaultHiddenLabelIds(rows));
    for (const id of DEFAULT_HIDDEN_MARKER_GROUP_IDS) expect(hidden.has(id)).toBe(true);
    // 표시 유지 그룹은 포함되지 않는다.
    for (const id of [1, 4, 13, 186, 51, 426, 113, 143]) expect(hidden.has(id)).toBe(false);
    expect(hidden.size).toBeGreaterThan(DEFAULT_HIDDEN_MARKER_GROUP_IDS.length);
  });
});
