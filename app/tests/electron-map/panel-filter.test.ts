// 패널 필터 트리 부모-자식 연동 순수 로직 검증.
import { describe, expect, it } from 'vitest';
import { childrenOf, isCategory, parentChecked, expandFilters, enabledCount, type LabelRowLike } from '../../src/overlay/panelFilter';

const labels: LabelRowLike[] = [
  { label_id: 1, parent_id: null },
  { label_id: 2, parent_id: 1 },
  { label_id: 3, parent_id: 1 },
  { label_id: 4, parent_id: null },
];

describe('panelFilter', () => {
  it('childrenOf/isCategory로 트리를 도출한다', () => {
    expect(childrenOf(labels, 1)).toEqual([2, 3]);
    expect(childrenOf(labels, 2)).toEqual([]);
    expect(isCategory(labels, 1)).toBe(true);
    expect(isCategory(labels, 4)).toBe(false);
  });

  it('parentChecked: 부모+모든 자식이 켜져야 켜짐, 자식 하나만 꺼도 꺼진 표시', () => {
    expect(parentChecked({}, 1, [2, 3])).toBe(true); // 미저장=기본 켜짐
    expect(parentChecked({ '2': true, '3': false, '1': true }, 1, [2, 3])).toBe(false);
    expect(parentChecked({ '1': true, '2': true, '3': true }, 1, [2, 3])).toBe(true);
    expect(parentChecked({ '1': false, '2': true, '3': true }, 1, [2, 3])).toBe(false);
  });

  it('expandFilters: 부모 토글(withChildren)이 자식 전체에 전파된다', () => {
    const next = expandFilters(labels, { parentId: 1, enabled: false, withChildren: true }, {});
    expect(next['1']).toBe(false);
    expect(next['2']).toBe(false);
    expect(next['3']).toBe(false);
    expect(next['4']).toBeUndefined(); // 자식 전파에 다른 종류는 안 건드림
  });

  it('expandFilters: 자식 토글(withChildren=false)은 자기 row만 변경', () => {
    const next = expandFilters(labels, { parentId: 2, enabled: false, withChildren: false }, { '1': true, '2': true, '3': true });
    expect(next['2']).toBe(false);
    expect(next['1']).toBe(true);
    expect(next['3']).toBe(true);
  });

  it('enabledCount: 미저장은 켜짐으로 세고 명시적 false만 뺀다', () => {
    expect(enabledCount({}, labels)).toBe(4);
    expect(enabledCount({ '2': false }, labels)).toBe(3);
    expect(enabledCount({ '2': false, '3': false }, labels)).toBe(2);
  });
});
