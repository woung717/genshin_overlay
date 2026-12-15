// HoYoLAB 상태 동기화 제어기.
// 규칙(SPEC §4·§7 / research/LIVE_PIN_AND_MAPPING.md):
// - 원격 읽기 → 큐 기반 쓰기 → 재조회 검증.
// - 계정 식별 불가 시 원격 쓰기를 차단하고 이유를 표시.
// - 불완전한 목록(complete=false)을 전체 해제로 해석하지 않는다.
// - Pin/UnPin은 HoYoLAB 공식 마커의 marked 상태 추가/해제이며 앱 로컬 즐겨찾기와 별개다.
// - 페이지 컨텍스트 호출은 관리 창 어댑터(HoYoSyncTransport)가 담당한다. 이 파일은
//   Electron/DOM에 의존하지 않아 목 트랜스포트로 상태·큐 로직을 검증할 수 있다.
import type { Persist } from './persist';
import type { Db } from './db';
import { log } from './db';

export type SyncState = 'disconnected' | 'reading' | 'ready' | 'writing' | 'error' | 'account_unknown';

export interface SyncStatus {
  state: SyncState;
  account: string | null;
  account_name: string | null;
  account_known: boolean;
  last_error: string | null;
  pending_writes: number;
  interval_missing: string | null; // 원격 조회 범위·ttl이 확인되지 않은 이유 표시
  page_map_id: number | null; // HoYoLAB 관리 창이 현재 보고 있는 지도
}

export interface HoyolabMarker {
  point_id: number;
  label_id: number;
  x: number;
  y: number;
  floor_id: number | null;
  area_id: number;
}

export interface HoyolabQueryResponse {
  ok: boolean;
  markers?: HoyolabMarker[];
  collected?: number[];
  complete?: boolean;
  account?: string | null;
  account_name?: string | null;
  page_map_id?: number | null;
  account_diagnostic?: string;
  markers_truncated?: boolean;
  error?: string;
}

export interface HoyolabWriteResultRow {
  point_id: number;
  action: 'mark' | 'unmark';
  ok: boolean;
  /** mark로 확인된 경우 페이지 표시 상태 동기화에 쓸 기록 ID·라벨 ID. */
  record_id?: number;
  label_id?: number;
}

export interface HoyolabWriteResponse {
  ok: boolean;
  verified: boolean;
  results?: HoyolabWriteResultRow[];
  page_synced?: boolean;
  page_sync_reason?: string;
  account?: string | null;
  account_name?: string | null;
  unverified_reason?: string;
  error?: string;
}

export interface HoyolabAccountResponse {
  ok: boolean;
  account?: string | null;
  account_name?: string | null;
  page_map_id?: number | null;
  diagnostic?: string;
  error?: string;
}

export interface HoyolabFocusResponse {
  ok: boolean;
  via?: 'map' | 'router';
  error?: string;
}

export interface HoyolabLabelsRow {
  label_id: number;
  visible: boolean;
  name?: string | null;
}

export interface HoyolabLabelsResponse {
  ok: boolean;
  labels?: HoyolabLabelsRow[];
  groups?: HoyolabLabelsRow[];
  page_map_id?: number | null;
  error?: string;
}

export interface HoyolabLabelsWriteResponse {
  ok: boolean;
  considered?: number;
  changed?: number;
  page_map_id?: number | null;
  error?: string;
}

export interface HoyolabDetailResponse {
  ok: boolean;
  point_id?: number;
  label_id?: number | null;
  content?: string;
  img?: string | null;
  last_update_time?: string | null;
  error?: string;
}

/** 관리 창 페이지 어댑터와 메인 프로세스 사이의 직접 호출 계약. */
export interface HoYoSyncTransport {
  account(): Promise<HoyolabAccountResponse | null>;
  query(input: {
    mapId: number;
    bbox: { x0: number; y0: number; x1: number; y1: number } | null;
    labelIds: number[] | null;
    includeMarkers: boolean;
  }): Promise<HoyolabQueryResponse | null>;
  write(input: {
    mapId: number;
    ops: Array<{ point_id: number; action: 'mark' | 'unmark' }>;
  }): Promise<HoyolabWriteResponse | null>;
  focus(input: { mapId: number; x: number; y: number }): Promise<HoyolabFocusResponse | null>;
  labels(): Promise<HoyolabLabelsResponse | null>;
  labelsWrite(filters: Array<{ label_id: number; visible: boolean }>): Promise<HoyolabLabelsWriteResponse | null>;
  detail(pointId: number): Promise<HoyolabDetailResponse | null>;
}

type TimeoutResult<T> = { timeout: true } | { timeout: false; value: T | null };

export class HoYoSync {
  private transport: HoYoSyncTransport | null = null;
  /** 관리 창 재로드/프로필 전환 전에 시작한 요청 결과를 무시하기 위한 세대 번호. */
  private epoch = 0;
  private latestRemote = new Map<number, { mapId: number; account: string | null; accountName: string | null; points: number[]; complete: boolean; at: number }>();
  private writeSeq = 0;
  private writeTimer?: NodeJS.Timeout;
  private flushing = false;
  private flushAgain = false;
  private _status: SyncState = 'disconnected';
  private _account: string | null = null;
  private _accountName: string | null = null;
  private _accountKnown = false;
  private _lastError: string | null = null;
  private _pageMapId: number | null = null;
  onStatusChange: ((status: SyncStatus) => void) | null = null;

  constructor(private persist: Persist, private db: Db) {}

  private notify(): void {
    try { this.onStatusChange?.(this.status); } catch { /* UI 알림 실패는 동기화를 막지 않는다 */ }
  }

  /** log()는 동기 SQLite 쓰기다. 잠금·디스크 오류로 던지더라도 promise settle을 붙잡으면 안 된다. */
  private safeLog(level: 'info' | 'warn' | 'error', scope: string, message: string): void {
    try { log(this.db, level, scope, message); } catch { console.warn(`[sync/${scope}] ${message}`); }
  }

  /** 페이지 어댑터 트랜스포트를 연결한다. null이면 연결 해제(관리 창 로드 중/닫힘). */
  setTransport(transport: HoYoSyncTransport | null): void {
    this.transport = transport;
    this.epoch += 1;
    // 재연결/재로드는 다른 계정일 수 있다. 이전 계정 권한을 재사용하지 않는다.
    this._account = null;
    this._accountName = null;
    this._accountKnown = false;
    this._pageMapId = null;
    this._status = transport ? 'account_unknown' : 'disconnected';
    this._lastError = null;
    this.latestRemote.clear();
    this.notify();
  }

  clearTransport(): void {
    this.setTransport(null);
  }

  setProfile(persist: Persist): void {
    if (this.writeTimer) clearTimeout(this.writeTimer);
    this.writeTimer = undefined;
    this.epoch += 1;
    this.persist = persist;
    this.latestRemote.clear();
    this._account = null;
    this._accountName = null;
    this._accountKnown = false;
    this._pageMapId = null;
    this._status = this.transport ? 'account_unknown' : 'disconnected';
    this._lastError = null;
    this.notify();
  }

  get status(): SyncStatus {
    const pend = this.db
      .prepare(`SELECT COUNT(*) c FROM sync_queue WHERE profile_id=? AND state IN ('pending','inflight','error')`)
      .get(this.persist.profileId) as { c: number };
    const latest = [...this.latestRemote.values()].sort((a, b) => b.at - a.at)[0];
    return {
      state: this._status,
      account: this._account,
      account_name: this._accountName,
      account_known: this._accountKnown,
      last_error: this._lastError,
      pending_writes: pend.c,
      interval_missing: latest && !latest.complete ? '원격 응답이 완전 스냅샷으로 확인되지 않았다' : null,
      page_map_id: this._pageMapId,
    };
  }

  get pageMapId(): number | null {
    return this._pageMapId;
  }

  /** 트랜스포트 호출에 타임아웃을 씌운다. 응답이 늦게 와도 이미 settle된 결과는 바뀌지 않는다. */
  private callTransport<T>(
    call: () => Promise<T | null>,
    timeoutMs: number,
  ): Promise<TimeoutResult<T>> {
    let pending: Promise<T | null>;
    try {
      pending = Promise.resolve(call());
    } catch {
      return Promise.resolve({ timeout: false, value: null });
    }
    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        resolve({ timeout: true });
      }, timeoutMs);
      pending.then(
        (value) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve({ timeout: false, value });
        },
        () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve({ timeout: false, value: null });
        },
      );
    });
  }

  /** 원격 상태 읽기. 결과를 로컬과 비교해 '다른 항목'을 보고한다(자동 덮어쓰기 없음). */
  async refreshRemote(
    mapId: number,
    bbox: { x0: number; y0: number; x1: number; y1: number } | null,
    labelIds?: number[] | null,
    reason: 'map_open' | 'location_changed' | 'manual_refresh' | 'initial_warmup' = 'initial_warmup',
    includeMarkers = true,
  ): Promise<HoyolabQueryResponse | null> {
    const transport = this.transport;
    if (!transport) {
      this._status = 'disconnected';
      this.notify();
      return null;
    }
    const epoch = this.epoch;
    this._status = 'reading';
    this.notify();
    const outcome = await this.callTransport(
      () => transport.query({ mapId, bbox, labelIds: labelIds ?? null, includeMarkers }),
      25000,
    );
    if (epoch !== this.epoch) return null; // 프로필/트랜스포트 변경 후 도착한 응답은 버린다.
    if (outcome.timeout) {
      this._lastError = 'HoYoLAB 관리 창 응답 시간 초과';
      this._status = 'error';
      this.safeLog('warn', 'sync', `원격 조회 응답 시간 초과 map=${mapId} reason=${reason}`);
      this.notify();
      return null;
    }
    const msg = outcome.value;
    if (!msg) {
      this._lastError = 'HoYoLAB 관리 창 응답 없음';
      this._status = 'error';
      this.safeLog('warn', 'sync', `원격 조회 응답 없음 map=${mapId} reason=${reason}`);
      this.notify();
      return null;
    }
    if (Number.isSafeInteger(msg.page_map_id) && Number(msg.page_map_id) > 0) this._pageMapId = Number(msg.page_map_id);
    if (msg.ok) {
      this._status = 'ready';
      if (msg.account) {
        this._account = msg.account;
        this._accountKnown = true;
      } else {
        this._account = null;
        this._accountName = null;
        this._accountKnown = false;
        this._status = 'account_unknown';
        this.safeLog('warn', 'sync', `원격 조회 응답에 계정이 없습니다. ${msg.account_diagnostic ?? 'HoYoLAB 로그인 상태를 확인해 주세요.'}`);
      }
      if (msg.account) this._accountName = msg.account_name ?? null;
      // 완전 스냅샷(complete=true)일 때만 원격 기준 상태를 교체한다.
      if (msg.complete && this._account && this.persist.profile().kind === 'sync' && this.persist.profile().account_id === this._account) {
        this.persist.putRemoteSnapshot(mapId, this._account, msg.collected ?? [], true);
      }
      this.latestRemote.set(mapId, {
        mapId,
        account: msg.account ?? null,
        accountName: msg.account_name ?? null,
        points: msg.collected ?? [],
        complete: msg.complete === true,
        at: Date.now(),
      });
      if (this._accountKnown) this.scheduleFlush();
    } else {
      this._lastError = msg.error ?? '조회 실패';
      this._status = 'error';
      this.safeLog('warn', 'sync', `원격 조회 실패: ${this._lastError}`);
    }
    this.notify();
    return msg;
  }

  /**
   * 게임에서 인식한 위치로 관리 창의 지도 중심을 이동한다.
   * 반환된 Promise는 페이지가 실제로 처리한 뒤의 응답(또는 8초 타임아웃 null)이다.
   * 자동 추적은 Promise를 무시하고, 수동 이동은 완료를 기다려 사용자에게 결과를 보여준다.
   */
  focusRemote(mapId: number, x: number, y: number): Promise<HoyolabFocusResponse | null> | null {
    const transport = this.transport;
    if (!transport) return null;
    const epoch = this.epoch;
    this.safeLog('info', 'sync', `HoYoLAB 지도 중심 요청 map=${mapId} x=${x.toFixed(1)} y=${y.toFixed(1)}`);
    return (async () => {
      const outcome = await this.callTransport(() => transport.focus({ mapId, x, y }), 8000);
      if (epoch !== this.epoch) return null;
      if (outcome.timeout) {
        this._lastError = 'HoYoLAB 지도 응답 시간 초과';
        this.safeLog('warn', 'sync', `HoYoLAB 지도 중심 이동 응답 시간 초과 map=${mapId}`);
        return null;
      }
      const msg = outcome.value;
      if (!msg) {
        this._lastError = 'HoYoLAB 지도 중심 응답 없음';
        this.safeLog('warn', 'sync', `HoYoLAB 지도 중심 이동 응답 없음 map=${mapId}`);
        return null;
      }
      if (msg.ok) {
        this.safeLog('info', 'sync', `HoYoLAB 지도 중심 이동 완료(${msg.via ?? 'unknown'})`);
      } else {
        this._lastError = msg.error ?? 'HoYoLAB 지도 중심 이동 실패';
        this.safeLog('warn', 'sync', `HoYoLAB 지도 중심 이동 실패: ${this._lastError}`);
      }
      return msg;
    })();
  }

  /** 지도 데이터를 받지 않고 관리 창의 로그인 계정만 확인한다. */
  async fetchAccount(): Promise<HoyolabAccountResponse | null> {
    const transport = this.transport;
    if (!transport) {
      this._status = 'disconnected';
      this.notify();
      return null;
    }
    const epoch = this.epoch;
    const outcome = await this.callTransport(() => transport.account(), 15000);
    if (epoch !== this.epoch) return null;
    if (outcome.timeout) {
      this._lastError = 'HoYoLAB 관리 창 계정 확인 시간 초과';
      this._status = 'error';
      this.safeLog('warn', 'sync', 'HoYoLAB 계정 확인 시간 초과');
      this.notify();
      return null;
    }
    const msg = outcome.value;
    if (!msg) {
      this._lastError = 'HoYoLAB 관리 창 계정 응답 없음';
      this._status = 'error';
      this.safeLog('warn', 'sync', 'HoYoLAB 계정 응답 없음');
      this.notify();
      return null;
    }
    if (Number.isSafeInteger(msg.page_map_id) && Number(msg.page_map_id) > 0) this._pageMapId = Number(msg.page_map_id);
    if (msg.ok) {
      this._account = msg.account ?? null;
      this._accountName = msg.account_name ?? null;
      this._accountKnown = Boolean(msg.account);
      this._status = msg.account ? 'ready' : 'account_unknown';
      if (!msg.account) {
        this._lastError = 'HoYoLAB 로그인 계정을 확인하지 못했습니다.';
        this.safeLog('warn', 'sync', `HoYoLAB 계정 없음: ${msg.diagnostic ?? '진단 정보 없음'}`);
      } else {
        this._lastError = null;
        this.scheduleFlush();
      }
    } else {
      this._account = null;
      this._accountName = null;
      this._accountKnown = false;
      this._status = 'error';
      this._lastError = msg.error ?? '계정 확인 실패';
      this.safeLog('warn', 'sync', `계정 확인 실패: ${this._lastError}`);
    }
    this.notify();
    return msg;
  }

  /** 관리 창의 마커 종류 표시 상태를 읽는다. 계정·로그인 불필요(페이지 UI 상태). */
  async readLabelFilters(timeoutMs = 20000): Promise<HoyolabLabelsResponse | null> {
    const transport = this.transport;
    if (!transport) return null;
    const epoch = this.epoch;
    const outcome = await this.callTransport(() => transport.labels(), timeoutMs);
    if (epoch !== this.epoch) return null;
    if (outcome.timeout) {
      this.safeLog('warn', 'sync', '지도 표시 항목 읽기 응답 시간 초과');
      return null;
    }
    const msg = outcome.value;
    if (!msg) return null;
    if (Number.isSafeInteger(msg.page_map_id) && Number(msg.page_map_id) > 0) this._pageMapId = Number(msg.page_map_id);
    return msg;
  }

  /** 앱의 종류 필터를 관리 창 페이지의 표시 항목에 적용한다. 페이지 UI 상태 쓰기(서버 쓰기 아님). */
  async writeLabelFilters(
    filters: Array<{ label_id: number; visible: boolean }>,
    timeoutMs = 60000,
  ): Promise<HoyolabLabelsWriteResponse | null> {
    const transport = this.transport;
    if (!transport) return null;
    const epoch = this.epoch;
    const outcome = await this.callTransport(() => transport.labelsWrite(filters), timeoutMs);
    if (epoch !== this.epoch) return null;
    if (outcome.timeout) {
      this.safeLog('warn', 'sync', '지도 표시 항목 적용 응답 시간 초과');
      return null;
    }
    const msg = outcome.value;
    if (!msg) return null;
    if (Number.isSafeInteger(msg.page_map_id) && Number(msg.page_map_id) > 0) this._pageMapId = Number(msg.page_map_id);
    return msg;
  }

  /**
   * 인터랙티브 지도 마커 말풍선의 이미지·설명을 읽는다.
   * 관리 창이 열려 있으면 되고 HoYoLAB 로그인은 필요 없다(공개 상세 API).
   */
  async fetchDetail(pointId: number): Promise<HoyolabDetailResponse | null> {
    const transport = this.transport;
    if (!transport) return null;
    if (!Number.isSafeInteger(pointId) || pointId <= 0) return null;
    const outcome = await this.callTransport(() => transport.detail(pointId), 5000);
    if (outcome.timeout) {
      this.safeLog('warn', 'sync', `마커 상세 읽기 응답 시간 초과 (${pointId})`);
      return null;
    }
    return outcome.value;
  }

  latestRemoteFor(mapId: number): { account: string | null; points: number[]; complete: boolean; at: number } | null {
    return this.latestRemote.get(mapId) ?? null;
  }

  /** 로컬 collected 변경을 원격 marked에 반영하기 위한 대기 쓰기 플러시. */
  scheduleFlush(): void {
    if (this.writeTimer) return;
    this.writeTimer = setTimeout(() => {
      this.writeTimer = undefined;
      // flushPending 내부(db 조회)에서 오류가 나도 잡아 기록한다 — 타이머 재등록이 멈추지 않게.
      void this.flushPending().catch((e) => {
        this.safeLog('error', 'sync', `대기 쓰기 전송 실패: ${String(e)}`);
      });
    }, 800);
  }

  async flushPending(retryErrors = false): Promise<number> {
    // 한 번에 하나의 쓰기만 진행한다. 진행 중 토글이 들어오면 flushAgain으로
    // 표시해 두었다가 현재 응답을 받은 뒤 다음 배치를 보낸다.
    if (this.flushing) {
      this.flushAgain = true;
      return 0;
    }
    this.flushing = true;
    try {
      return await this.flushOnce(retryErrors);
    } finally {
      this.flushing = false;
      if (this.flushAgain) {
        this.flushAgain = false;
        this.scheduleFlush();
      }
    }
  }

  private async flushOnce(retryErrors = false): Promise<number> {
    const transport = this.transport;
    if (!transport) return 0;
    this.persist.requeueStaleInflight(60000); // 연결 유실·재시작 후 in-flight 멈춤 복구
    const account = this._accountKnown ? this._account : null;
    if (!account) {
      // 계정 미식별 → 원격 쓰기 차단, 이유 기록(로컬 변경은 유지).
      this._status = 'account_unknown';
      this._lastError = '계정 식별 불가로 원격 쓰기 차단';
      this.notify();
      return 0;
    }
    const owner = this.persist;
    if (owner.profile().kind !== 'sync' || owner.profile().account_id !== account) {
      this._lastError = '현재 프로필과 HoYoLAB 계정이 연결되지 않아 쓰기 차단';
      this.notify();
      return 0;
    }
    if (retryErrors) owner.retryErrorOps(account);
    // 오래된 중복 작업까지 한 번에 모아 포인트당 마지막 의도만 남긴다.
    // (이전 버전이 남긴 mark/unmark 쌍도 여기서 정리된다.)
    const pending = owner.pendingOps(account, 500);
    if (!pending.length) return 0;
    const mapId = pending[0].map_id;
    const latest = new Map<number, { id: number; map_id: number; point_id: number; action: 'mark' | 'unmark'; attempts: number }>();
    const superseded: number[] = [];
    for (const op of pending) {
      if (op.map_id !== mapId) continue;
      const previous = latest.get(op.point_id);
      if (previous) superseded.push(previous.id);
      latest.set(op.point_id, op);
    }
    for (const id of superseded) owner.setOpState(id, 'done', '최신 요청으로 대체됨');
    if (!latest.size) return 0;

    // 큐의 action보다 현재 로컬 수집 상태를 우선한다. 예전 큐가 로컬과
    // 어긋난 채 남아 있어도 지도 아이콘과 앱 상태가 다시 갈라지지 않는다.
    const collected = owner.getCollected(mapId);
    const selected: Array<{ id: number; point_id: number; action: 'mark' | 'unmark'; attempts: number }> = [];
    for (const op of latest.values()) {
      const action = collected.has(op.point_id) ? 'mark' : 'unmark';
      if (action !== op.action) owner.setOpAction(op.id, action);
      selected.push({ id: op.id, point_id: op.point_id, action, attempts: op.attempts });
      if (selected.length >= 100) break;
    }
    const request_id = `w${++this.writeSeq}`;
    const queueRows = selected.map((op) => op.id);
    owner.markOpsInflight(queueRows, request_id);
    const ops = selected.map((op) => ({ point_id: op.point_id, action: op.action }));
    const counts = ops.reduce(
      (out, op) => { out[op.action] += 1; return out; },
      { mark: 0, unmark: 0 },
    );

    const outcome = await this.callTransport(() => transport.write({ mapId, ops }), 90000);
    if (owner !== this.persist) return 0; // 응답 도착 전 프로필이 바뀌면 새 프로필 상태를 건드리지 않는다.
    const result = outcome.timeout ? null : outcome.value;
    if (outcome.timeout) {
      this._lastError = '쓰기 응답 시간 초과';
      this.safeLog('warn', 'sync', `원격 쓰기 응답 시간 초과 map=${mapId} ops=${ops.length}`);
    } else if (result) {
      if (result.account_name !== undefined) this._accountName = result.account_name ?? null;
      const failed = (result.results ?? []).filter((row) => !row.ok);
      const failedText = failed.length
        ? ` failed=${failed.slice(0, 8).map((row) => `${row.point_id}:${row.action}`).join(',')}${failed.length > 8 ? ` 외 ${failed.length - 8}` : ''}`
        : '';
      if (result.ok && result.verified) {
        this._lastError = null;
        this.safeLog(
          'info', 'sync',
          `원격 쓰기 완료 ${queueRows.length}건 mark=${counts.mark} unmark=${counts.unmark}`
          + ` page_synced=${result.page_synced === true}`
          + (result.page_sync_reason ? ` reason=${result.page_sync_reason}` : '')
          + failedText,
        );
      } else {
        this._lastError = result.ok ? (result.unverified_reason ?? '조회-검증 실패') : (result.error ?? '쓰기 실패');
        this.safeLog(
          'warn', 'sync',
          `원격 쓰기 실패 ${queueRows.length}건 mark=${counts.mark} unmark=${counts.unmark}`
          + `: ${this._lastError}${failedText}`,
        );
      }
    } else {
      this._lastError = '쓰기 응답 없음';
      this.safeLog('warn', 'sync', `원격 쓰기 응답 없음 map=${mapId} ops=${ops.length}`);
    }

    const reason = result
      ? (result.verified ? null : (result.ok === false ? (result.error ?? '쓰기 실패') : (result.unverified_reason ?? '재조회 검증 실패')))
      : (outcome.timeout ? '쓰기 응답 시간 초과' : '쓰기 응답 없음');
    // 포인트별 검증 결과가 있으면 성공한 항목은 완료 처리하고 실패한
    // 항목만 재시도한다. 한 포인트 때문에 배치 전체가 막히지 않는다.
    const outcomes = new Map<number, boolean>();
    for (const row of result?.results ?? []) outcomes.set(Number(row.point_id), row.ok === true);
    let failed = 0;
    for (const op of selected) {
      const ok = outcomes.has(op.point_id) ? outcomes.get(op.point_id) === true : result?.verified === true;
      if (ok) {
        owner.setOpState(op.id, 'done', undefined, request_id);
        continue;
      }
      failed += 1;
      if (op.attempts + 1 >= 3) owner.setOpState(op.id, 'error', reason ?? '재조회 검증 실패', request_id);
      else owner.setOpState(op.id, 'pending', reason ?? '재조회 검증 실패', request_id);
    }
    if (failed) {
      this._status = this.transport ? 'error' : 'disconnected';
      this._lastError = reason ?? '재조회 검증 실패';
    } else {
      this._status = 'ready';
      this._lastError = null;
    }
    this.notify();
    // 대량 덮어쓰기는 한 번에 최대 100개씩 전송한다. 남은 작업이 있으면 다음 배치를 예약한다.
    if (owner.pendingOps(account, 1).length > 0) this.scheduleFlush();
    return selected.length;
  }
}

export function randomNonce(): string {
  return Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
}

/** sync:diff가 돌려준 스냅샷을 덮어쓰기 단계에서 다시 쓰기 위한 형태. */
export interface RemoteSnapshotReuse {
  mapId: number;
  account: string;
  collected: number[];
  at: number;
}

/**
 * 확인 대화상자에 보여준 diff 스냅샷 재사용 검증.
 * 같은 계정·양수 지도 ID·양수 정수 목록·기본 120초 이내만 받는다.
 * 하나라도 어긋나면 null을 돌려주고 호출자는 원격을 새로 읽는다(fail closed).
 */
export function parseReusableSnapshot(
  value: unknown,
  account: string,
  now: number,
  maxAgeMs = 120000,
): RemoteSnapshotReuse | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as { mapId?: unknown; account?: unknown; collected?: unknown; at?: unknown };
  if (v.account !== account) return null;
  if (!Number.isSafeInteger(v.mapId) || Number(v.mapId) <= 0) return null;
  if (!Array.isArray(v.collected) || v.collected.length > 200000) return null;
  for (const id of v.collected) {
    if (!Number.isSafeInteger(id) || Number(id) <= 0) return null;
  }
  if (typeof v.at !== 'number' || !Number.isFinite(v.at) || v.at <= 0) return null;
  const age = now - v.at;
  if (age < -5000 || age > maxAgeMs) return null;
  return { mapId: Number(v.mapId), account: String(v.account), collected: v.collected as number[], at: v.at };
}
