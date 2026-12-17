import { describe, expect, it } from 'vitest';
import {
  HoyolabFilterSyncState,
  collectHoyolabLabelFilterChanges,
  sanitizeHoyolabLabelVisibilityRows,
} from '../../../electron/hoyolab/hoyolab-filter-sync';

const rows = (...entries: Array<[number, boolean]>) =>
  entries.map(([label_id, visible]) => ({ label_id, visible }));

describe('HoYoLAB 페이지 간 마커 표시 선택 동기화 상태', () => {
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

  it('관리 창에서 먼저 관찰하면 기준을 세우고 앱 지도 창에 적용할 행을 돌려준다', () => {
    const s = new HoyolabFilterSyncState();
    const first = s.reconcile('manager', rows([46, false], [47, true]), 2);
    expect(first.changed).toEqual(rows([46, false], [47, true]));
    expect(s.pendingFor('manager')).toEqual([]);

    // 앱 지도 창이 나중에 열려 자기 저장값(전부 켜짐)으로 시작해도 기준으로 맞춘다.
    const opened = s.reconcile('mapWindow', rows([46, true], [47, true]), 2);
    expect(opened.changed).toEqual([]);
    expect(s.pendingFor('mapWindow')).toEqual(rows([46, false]));
    s.confirmApplied('mapWindow', s.pendingFor('mapWindow'));
    expect(s.pendingFor('mapWindow')).toEqual([]);
  });

  it('관리 창에서 끈 종류는 다음 관찰에서 앱 지도 창 적용분으로 잡히고 되돌림으로 오인하지 않는다', () => {
    const s = new HoyolabFilterSyncState();
    s.reconcile('manager', rows([46, true], [47, true]), 2);
    s.reconcile('mapWindow', rows([46, true], [47, true]), 2);

    const toggled = s.reconcile('manager', rows([46, false], [47, true]), 2);
    expect(toggled.changed).toEqual(rows([46, false]));
    expect(s.pendingFor('mapWindow')).toEqual(rows([46, false]));

    // 적용 후 앱 지도 창을 다시 읽으면 같은 값이라 변경으로 잡히지 않는다.
    s.confirmApplied('mapWindow', rows([46, false]));
    expect(s.reconcile('mapWindow', rows([46, false], [47, true]), 2).changed).toEqual([]);
    expect(s.pendingFor('manager')).toEqual([]);
  });

  it('앱 지도 창에서 켜고 끄는 변경도 관리 창 적용분으로 잡힌다', () => {
    const s = new HoyolabFilterSyncState();
    s.reconcile('manager', rows([46, true], [47, false]), 2);
    s.reconcile('mapWindow', rows([46, true], [47, false]), 2);

    const toggled = s.reconcile('mapWindow', rows([46, true], [47, true]), 2);
    expect(toggled.changed).toEqual(rows([47, true]));
    expect(s.pendingFor('manager')).toEqual(rows([47, true]));
  });

  it('적용 실패분은 확인하지 않는 한 다음 폴링에서도 그대로 남는다', () => {
    const s = new HoyolabFilterSyncState();
    s.reconcile('manager', rows([46, false]), 2);
    s.reconcile('mapWindow', rows([46, true]), 2);
    // 적용을 확인하지 않았으므로 같은 스냅샷을 다시 관찰해도 재시도 대상이다.
    expect(s.reconcile('mapWindow', rows([46, true]), 2).changed).toEqual([]);
    expect(s.pendingFor('mapWindow')).toEqual(rows([46, false]));
  });

  it('지도 전환 시 새 트리는 베이스라인으로 본다: 기준에 있는 종류는 기준이 우선하고 없는 종류만 씨앗을 세운다', () => {
    const s = new HoyolabFilterSyncState();
    s.reconcile('manager', rows([46, false], [47, true]), 2);
    s.reconcile('mapWindow', rows([46, false], [47, true]), 2);

    // 관리 창이 다른 지도로 가면 사이트가 복원한 옛 선택(46 켜짐)이 기준을 되돌리지 않는다.
    const switched = s.reconcile('manager', rows([46, true], [48, false]), 7);
    expect(switched.changed).toEqual(rows([48, false])); // 48만 새로 씨앗
    expect(s.valueFor(46)).toBe(false);
    expect(s.pendingFor('manager')).toEqual(rows([46, false]));
    expect(s.pendingFor('mapWindow')).toEqual([]); // 48은 아직 앱 지도 창 트리에 없다
  });

  it('어느 쪽에도 없는 종류는 상대 페이지 트리에 나타날 때까지 기준에만 남는다', () => {
    const s = new HoyolabFilterSyncState();
    s.reconcile('manager', rows([46, false]), 2);
    s.reconcile('mapWindow', rows([47, true]), 7);
    expect(s.pendingFor('manager')).toEqual([]);
    expect(s.pendingFor('mapWindow')).toEqual([]);

    // 앱 지도 창이 관리 창 쪽 지도로 돌아오면 기준(46 꺼짐)을 적용한다.
    const back = s.reconcile('mapWindow', rows([46, true], [47, true]), 2);
    expect(back.changed).toEqual([]);
    expect(s.pendingFor('mapWindow')).toEqual(rows([46, false]));
  });

  it('지도 id가 null로 바뀌는 경우에도 다른 지도 스냅샷을 사용자 편집으로 오인하지 않는다', () => {
    const s = new HoyolabFilterSyncState();
    s.reconcile('manager', rows([46, true]), 2);
    // 지도 id를 모르는 스냅샷은 지도 전환과 동일하게 베이스라인으로 본다.
    const unknown = s.reconcile('manager', rows([46, false], [47, false]), null);
    expect(unknown.changed).toEqual(rows([47, false]));
    expect(s.pendingFor('manager')).toEqual(rows([46, true]));
  });

  it('페이지 재연결 시 관찰값만 초기화되고 기준은 유지된다', () => {
    const s = new HoyolabFilterSyncState();
    s.reconcile('manager', rows([46, false]), 2);
    s.reconcile('mapWindow', rows([46, false]), 2);
    s.resetSource('manager');
    // 새로고침된 관리 창 페이지가 옛 저장값으로 시작해도 기준대로 맞춘다.
    expect(s.reconcile('manager', rows([46, true]), 2).changed).toEqual([]);
    expect(s.pendingFor('manager')).toEqual(rows([46, false]));
    expect(s.pendingFor('mapWindow')).toEqual([]);
  });

  it('베이스라인 이벤트는 같은 지도에서도 기준을 우선한다', () => {
    const s = new HoyolabFilterSyncState();
    s.reconcile('manager', rows([46, false]), 2);
    s.reconcile('mapWindow', rows([46, false]), 2);
    // 페이지 훅이 재설치되며 보낸 첫 스냅샷(같은 지도, 옛 저장값)이어도 기준을 되돌리지 않는다.
    const baseline = s.reconcile('manager', rows([46, true]), 2, true);
    expect(baseline.changed).toEqual([]);
    expect(s.valueFor(46)).toBe(false);
    expect(s.pendingFor('manager')).toEqual(rows([46, false]));
  });

  it('hasSnapshot은 베이스라인 수신 전후를 구분한다', () => {
    const s = new HoyolabFilterSyncState();
    expect(s.hasSnapshot('manager')).toBe(false);
    expect(s.hasSnapshot('mapWindow')).toBe(false);
    s.reconcile('manager', rows([46, true]), 2);
    expect(s.hasSnapshot('manager')).toBe(true);
    expect(s.hasSnapshot('mapWindow')).toBe(false);
    s.resetSource('manager');
    expect(s.hasSnapshot('manager')).toBe(false);
  });

  it('같은 값의 반복 관찰은 변경이 아니다', () => {
    const s = new HoyolabFilterSyncState();
    s.reconcile('manager', rows([46, true]), 2);
    expect(s.reconcile('manager', rows([46, true]), 2).changed).toEqual([]);
    expect(s.reconcile('manager', rows([46, true]), 7).changed).toEqual([]);
  });

  it('앱 저장 필터로 기준을 채우면 페이지 베이스라인보다 저장값이 우선하고, 저장되지 않은 종류만 페이지 값을 씨앗으로 삼는다', () => {
    const s = new HoyolabFilterSyncState();
    s.resetValues([[46, false]]);
    const baseline = s.reconcile('manager', rows([46, true], [47, false]), 2, true);
    expect(baseline.changed).toEqual(rows([47, false]));
    expect(s.valueFor(46)).toBe(false);
    expect(s.pendingFor('manager')).toEqual(rows([46, false]));

    // 씨앗이 세워진 47은 앱 필터 저장 대상 변경분으로 잡힌다.
    expect(collectHoyolabLabelFilterChanges(new Map([[46, false]]), baseline.changed)).toEqual(rows([47, false]));
  });

  it('앱에서 바꾼 값은 기준에 즉시 반영되어 관찰 중인 양쪽 페이지 모두에 적용 대기로 잡힌다', () => {
    const s = new HoyolabFilterSyncState();
    s.reconcile('manager', rows([46, true], [47, true]), 2);
    s.reconcile('mapWindow', rows([46, true], [47, true]), 2);
    s.setValues(rows([46, false]));
    expect(s.pendingFor('manager')).toEqual(rows([46, false]));
    expect(s.pendingFor('mapWindow')).toEqual(rows([46, false]));

    s.confirmApplied('manager', rows([46, false]));
    s.confirmApplied('mapWindow', rows([46, false]));
    expect(s.pendingFor('manager')).toEqual([]);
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
