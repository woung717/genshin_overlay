// HoYoLAB 페이지와 앱 저장 필터 사이의 마커 표시 선택(종류 필터) 실시간 동기화 상태.
// - 앱의 HoYoLAB 관리 창과 지도 표시 창은 같은 사이트 페이지를 각자 띄우므로
//   선택 상태가 따로 논다. 페이지는 패널 훅 설치 직후 베이스라인 스냅샷을 한 번
//   보내고, 이후 사용자 변경이 있을 때만 스냅샷을 다시 보낸다(메인 쪽 폴링 없음).
// - 메인 프로세스는 페이지 변경을 앱 프로필의 label_filters에 즉시 저장하고,
//   앱 오버레이에서 종류를 바꾸면 열려 있는 페이지에 곧바로 적용한다.
//   페이지끼리도 같은 기준(canonical)으로 서로 맞춘다.
// - 기준은 앱 시작/프로필 전환 때 저장 필터로 씨앗을 세운다. 저장되지 않은
//   종류(기본 켜짐)는 페이지가 처음 보여 줄 때 페이지 값을 기준으로 삼는다.
// - 기준 자체는 세션 동안만 유지한다(페이지 적용 대기 계산용). 영속 값은
//   main이 label_filters에 기록한다.

export type HoyolabFilterSource = 'manager' | 'mapWindow';

export interface HoyolabLabelVisibility {
  label_id: number;
  visible: boolean;
}

/** 상대 페이지 적용이 실패했을 때 재시도까지의 간격(ms). 이벤트가 새겨지면 다시 시도한다. */
export const HOYOLAB_FILTER_SYNC_RETRY_MS = 1500;

const MAX_LABEL_ROWS = 4000;

/** 페이지가 돌려준 leaf 행들을 검증한다. 잘못된 행은 버리고 중복은 마지막 값. */
export function sanitizeHoyolabLabelVisibilityRows(value: unknown): HoyolabLabelVisibility[] {
  if (!Array.isArray(value)) return [];
  const byId = new Map<number, boolean>();
  for (const row of value) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    const r = row as Record<string, unknown>;
    const id = Number(r.label_id);
    if (!Number.isSafeInteger(id) || id <= 0 || typeof r.visible !== 'boolean') continue;
    byId.set(id, r.visible);
    if (byId.size >= MAX_LABEL_ROWS) break;
  }
  return [...byId.entries()].map(([label_id, visible]) => ({ label_id, visible }));
}

/**
 * 페이지 변경분을 앱 저장 필터에 반영할 때 실제로 쓸 행만 고른다.
 * - 저장된 값과 다르면 갱신한다.
 * - 저장된 적 없는 종류의 기본값은 켜짐이므로, 꺼짐만 새로 저장한다.
 * - 이미 같은 값이면 건드리지 않는다(에코 이벤트로 updated_at이 계속 바뀌지 않게).
 */
export function collectHoyolabLabelFilterChanges(
  current: ReadonlyMap<number, boolean>,
  labelsInput: unknown,
  groupsInput?: unknown,
): HoyolabLabelVisibility[] {
  const rows: HoyolabLabelVisibility[] = [];
  const seen = new Set<number>();
  for (const row of [
    ...sanitizeHoyolabLabelVisibilityRows(labelsInput),
    ...sanitizeHoyolabLabelVisibilityRows(groupsInput),
  ]) {
    if (seen.has(row.label_id)) continue;
    seen.add(row.label_id);
    const stored = current.get(row.label_id);
    if (stored === row.visible) continue;
    if (stored === undefined && row.visible) continue;
    rows.push(row);
  }
  return rows;
}

interface ObservedSnapshot {
  mapId: number | null;
  values: Map<number, boolean>;
}

export class HoyolabFilterSyncState {
  /** 마지막으로 동기화된 leaf별 표시 여부(세션 기준). */
  private canonical = new Map<number, boolean>();
  /** 각 페이지에서 마지막으로 관찰한 상태. 적용 성공분은 confirmApplied로 전진한다. */
  private observed: Record<HoyolabFilterSource, ObservedSnapshot | null> = {
    manager: null,
    mapWindow: null,
  };

  /**
   * 한 페이지의 최신 스냅샷을 기준에 병합한다.
   * - 같은 지도에서 이전 관찰과 달라진 leaf는 사용자 변경으로 보고 기준을 갱신한다.
   * - 처음 보거나, 지도가 바뀌어 새로 나타난 leaf는 기준에 없을 때만 페이지 값으로 씨앗을 세운다.
   * - 기준에 이미 있는 leaf는 기준이 우선한다(다른 지도에서 돌아올 때 사이트가
   *   복원한 옛 선택이 상대쪽의 최신 변경을 되돌리지 않게 한다).
   * - baselineEvent(페이지 훅 설치 직후의 첫 스냅샷)는 지도/관찰 이력과 무관하게
   *   베이스라인으로 본다.
   */
  reconcile(
    source: HoyolabFilterSource,
    rowsInput: unknown,
    pageMapId?: number | null,
    baselineEvent = false,
  ): { changed: HoyolabLabelVisibility[] } {
    const rows = sanitizeHoyolabLabelVisibilityRows(rowsInput);
    const mapId = Number.isSafeInteger(pageMapId) && Number(pageMapId) > 0 ? Number(pageMapId) : null;
    const prev = this.observed[source];
    const baseline = baselineEvent || !prev || (mapId !== null && prev.mapId !== null && prev.mapId !== mapId);
    const changed: HoyolabLabelVisibility[] = [];
    const values = new Map<number, boolean>();
    for (const row of rows) {
      values.set(row.label_id, row.visible);
      const previous = prev && !baseline ? prev.values.get(row.label_id) : undefined;
      if (previous !== undefined) {
        if (previous !== row.visible) {
          this.canonical.set(row.label_id, row.visible);
          changed.push({ label_id: row.label_id, visible: row.visible });
        }
      } else if (!this.canonical.has(row.label_id)) {
        this.canonical.set(row.label_id, row.visible);
        changed.push({ label_id: row.label_id, visible: row.visible });
      }
    }
    this.observed[source] = { mapId: mapId ?? prev?.mapId ?? null, values };
    return { changed };
  }

  /**
   * 앱 프로필의 저장 필터로 기준을 다시 채운다(시작/프로필 전환).
   * 관찰값은 유지하므로 다음 flush에서 열려 있는 페이지에 차이만 적용된다.
   */
  resetValues(values: Iterable<readonly [number, boolean]>): void {
    this.canonical.clear();
    for (const [labelId, visible] of values) {
      if (!Number.isSafeInteger(labelId) || labelId <= 0 || typeof visible !== 'boolean') continue;
      this.canonical.set(labelId, visible);
    }
  }

  /** 앱에서 바꾼 값만 기준에 즉시 반영한다. 페이지가 적용 전의 값을 보내도 앱 변경이 유지된다. */
  setValues(rows: readonly HoyolabLabelVisibility[]): void {
    for (const row of rows) {
      if (!Number.isSafeInteger(row.label_id) || row.label_id <= 0 || typeof row.visible !== 'boolean') continue;
      this.canonical.set(row.label_id, row.visible);
    }
  }

  /** 기준과 어긋나 있어 해당 페이지에 적용해야 할 행들. 적용 실패 시 다음 폴링에서 그대로 재시도된다. */
  pendingFor(source: HoyolabFilterSource): HoyolabLabelVisibility[] {
    const snapshot = this.observed[source];
    if (!snapshot) return [];
    const rows: HoyolabLabelVisibility[] = [];
    for (const [labelId, visible] of snapshot.values) {
      const expected = this.canonical.get(labelId);
      if (expected !== undefined && expected !== visible) rows.push({ label_id: labelId, visible: expected });
    }
    return rows;
  }

  /** 페이지 적용 성공을 확인한다. 확인한 행은 관찰값에 반영돼 되돌림 변경으로 오인하지 않는다. */
  confirmApplied(source: HoyolabFilterSource, rows: readonly HoyolabLabelVisibility[]): void {
    const snapshot = this.observed[source];
    if (!snapshot) return;
    for (const row of rows) {
      if (snapshot.values.has(row.label_id)) snapshot.values.set(row.label_id, row.visible);
    }
  }

  /** 페이지가 새로고침/재연결되면 다음 스냅샷을 베이스라인으로 본다(기준은 유지). */
  resetSource(source: HoyolabFilterSource): void {
    this.observed[source] = null;
  }

  /** 해당 페이지의 스냅샷을 한 번이라도 관찰했는가(후크 설치·베이스라인 수신 여부). */
  hasSnapshot(source: HoyolabFilterSource): boolean {
    return this.observed[source] !== null;
  }

  /** 기준에 해당 종류가 알려진 값(없으면 undefined). */
  valueFor(labelId: number): boolean | undefined {
    return this.canonical.get(labelId);
  }
}
