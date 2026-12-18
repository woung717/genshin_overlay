import { describe, expect, it } from 'vitest';
import {
  HoyolabFilterSyncState,
  collectHoyolabLabelFilterChanges,
  sanitizeHoyolabLabelVisibilityRows,
} from '../../../electron/hoyolab/hoyolab-filter-sync';

const rows = (...entries: Array<[number, boolean]>) =>
  entries.map(([label_id, visible]) => ({ label_id, visible }));

describe('HoYoLAB 페이지 마커 표시 선택 동기화 상태', () => {
  it('행 검증: 잘못된 행은 버리고 중복은 마지막 값을 남긴다', () => {
    expect(sanitizeHoyolabLabelVisibilityRows([
      { label_id: 46, visible: true },
      { label_id: -1, visible: true },
      { label_id: 47, visible: 'yes' },
      { label_id: 46, visible: false },
      null,
      'junk',
      { visible: true },
    ])).toEqual(rows([46, false]));
    expect(sanitizeHoyolabLabelVisibilityRows(null)).toEqual([]);
    expect(sanitizeHoyolabLabelVisibilityRows({})).toEqual([]);
  });

  it('공유 페이지에서 처음 관찰하면 기준을 세우고, 앱 저장값이 다르면 적용 대기로 잡는다', () => {
    const s = new HoyolabFilterSyncState();
    const first = s.reconcile('mapWindow', rows([46, false], [47, true]), 2);
    expect(first.changed).toEqual(rows([46, false], [47, true]));
    expect(s.pendingFor('mapWindow')).toEqual([]);

    s.resetValues([[46, true]]);
    expect(s.pendingFor('mapWindow')).toEqual(rows([46, true]));
    s.confirmApplied('mapWindow', rows([46, true]));
    expect(s.pendingFor('mapWindow')).toEqual([]);
  });

  it('같은 지도에서 바뀐 종류는 기준에 반영되고 되돌림 이벤트는 변경으로 오인하지 않는다', () => {
    const s = new HoyolabFilterSyncState();
    s.reconcile('mapWindow', rows([46, true], [47, true]), 2);

    const toggled = s.reconcile('mapWindow', rows([46, false], [47, true]), 2);
    expect(toggled.changed).toEqual(rows([46, false]));
    expect(s.valueFor(46)).toBe(false);
    expect(s.pendingFor('mapWindow')).toEqual([]);

    s.setValues(rows([46, true]));
    expect(s.pendingFor('mapWindow')).toEqual(rows([46, true]));
    s.confirmApplied('mapWindow', rows([46, true]));
    expect(s.reconcile('mapWindow', rows([46, true], [47, true]), 2).changed).toEqual([]);
    expect(s.pendingFor('mapWindow')).toEqual([]);
  });

  it('지도 전환 시 새 트리는 베이스라인으로 본다: 기준에 있는 종류는 기준이 우선하고 없는 종류만 씨앗을 세운다', () => {
    const s = new HoyolabFilterSyncState();
    s.reconcile('mapWindow', rows([46, false], [47, true]), 2);

    const switched = s.reconcile('mapWindow', rows([46, true], [48, false]), 7);
    expect(switched.changed).toEqual(rows([48, false]));
    expect(s.valueFor(46)).toBe(false);
    expect(s.pendingFor('mapWindow')).toEqual(rows([46, false]));
  });

  it('적용 실패분은 확인하지 않는 한 같은 스냅샷을 다시 관찰해도 재시도 대상으로 남는다', () => {
    const s = new HoyolabFilterSyncState();
    s.reconcile('mapWindow', rows([46, false]), 2);
    s.setValues(rows([46, true]));
    expect(s.reconcile('mapWindow', rows([46, false]), 2).changed).toEqual([]);
    expect(s.pendingFor('mapWindow')).toEqual(rows([46, true]));
  });

  it('페이지 재연결 시 관찰값만 초기화되고 기준은 유지된다', () => {
    const s = new HoyolabFilterSyncState();
    s.reconcile('mapWindow', rows([46, false]), 2);
    s.resetSource('mapWindow');
    expect(s.reconcile('mapWindow', rows([46, true]), 2).changed).toEqual([]);
    expect(s.pendingFor('mapWindow')).toEqual(rows([46, false]));
  });

  it('베이스라인 이벤트는 같은 지도에서도 기준을 우선한다', () => {
    const s = new HoyolabFilterSyncState();
    s.reconcile('mapWindow', rows([46, false]), 2);
    const baseline = s.reconcile('mapWindow', rows([46, true]), 2, true);
    expect(baseline.changed).toEqual([]);
    expect(s.valueFor(46)).toBe(false);
    expect(s.pendingFor('mapWindow')).toEqual(rows([46, false]));
  });

  it('hasSnapshot은 베이스라인 수신 전후를 구분한다', () => {
    const s = new HoyolabFilterSyncState();
    expect(s.hasSnapshot('mapWindow')).toBe(false);
    s.reconcile('mapWindow', rows([46, true]), 2);
    expect(s.hasSnapshot('mapWindow')).toBe(true);
    s.resetSource('mapWindow');
    expect(s.hasSnapshot('mapWindow')).toBe(false);
  });

  it('같은 값의 반복 관찰과 지도 전환 뒤 같은 값은 변경이 아니다', () => {
    const s = new HoyolabFilterSyncState();
    s.reconcile('mapWindow', rows([46, true]), 2);
    expect(s.reconcile('mapWindow', rows([46, true]), 2).changed).toEqual([]);
    expect(s.reconcile('mapWindow', rows([46, true]), 7).changed).toEqual([]);
  });

  it('앱 저장 필터로 기준을 채우면 페이지 베이스라인보다 저장값이 우선하고, 저장되지 않은 종류만 페이지 값을 씨앗으로 삼는다', () => {
    const s = new HoyolabFilterSyncState();
    s.resetValues([[46, false]]);
    const baseline = s.reconcile('mapWindow', rows([46, true], [47, false]), 2, true);
    expect(baseline.changed).toEqual(rows([47, false]));
    expect(s.valueFor(46)).toBe(false);
    expect(s.pendingFor('mapWindow')).toEqual(rows([46, false]));
    expect(collectHoyolabLabelFilterChanges(new Map([[46, false]]), baseline.changed)).toEqual(rows([47, false]));
  });

  it('앱에서 바꾼 값은 기준에 즉시 반영되어 관찰 중인 페이지에 적용 대기로 잡힌다', () => {
    const s = new HoyolabFilterSyncState();
    s.reconcile('mapWindow', rows([46, true], [47, true]), 2);
    s.setValues(rows([46, false]));
    expect(s.pendingFor('mapWindow')).toEqual(rows([46, false]));
    s.confirmApplied('mapWindow', rows([46, false]));
    expect(s.pendingFor('mapWindow')).toEqual([]);
  });

  it('저장 필터 반영분: 저장값과 다르거나 기본 켜짐을 끄는 값만 고르고 같은 값/그룹 기본 켜짐은 건드리지 않는다', () => {
    const current = new Map<number, boolean>([[46, false], [47, true]]);
    expect(collectHoyolabLabelFilterChanges(
      current,
      rows([46, true], [47, true], [48, true], [49, true], [49, false]),
      rows([3, false], [4, true]),
    )).toEqual(rows([46, true], [49, false], [3, false]));
    expect(collectHoyolabLabelFilterChanges(current, [], [])).toEqual([]);
    expect(collectHoyolabLabelFilterChanges(current, null, null)).toEqual([]);
  });
});
