// HoYoLAB 상태 동기화 제어기.
// 규칙(SPEC §4·§7 / research/LIVE_PIN_AND_MAPPING.md):
// - 원격 읽기 → 큐 기반 쓰기 → 재조회 검증.
// - 계정 식별 불가 시 원격 쓰기를 차단하고 이유를 표시.
// - 불완전한 목록(complete=false)을 전체 해제로 해석하지 않는다.
// - Pin/UnPin은 HoYoLAB 공식 마커의 marked 상태 추가/해제이며 앱 로컬 즐겨찾기와 별개다.
import type { Persist } from './persist';
import type { Db } from './db';
import { log } from './db';
import type { BridgeToApp, HoyolabQueryResponse, HoyolabWriteResponse, HoyolabAccountResponse, HoyolabFocusResponse, HoyolabLabelsResponse, HoyolabLabelsWriteResponse, HoyolabLabelsChangedMessage, HoyolabDetailResponse, AppToBridge } from './protocol';

export type SyncState = 'disconnected' | 'reading' | 'ready' | 'writing' | 'error' | 'account_unknown';

export interface SyncStatus {
  state: SyncState;
  account: string | null;
  account_name: string | null;
  account_known: boolean;
  last_error: string | null;
  pending_writes: number;
  interval_missing: string | null; // 원격 조회 범위·ttl이 확인되지 않은 이유 표시
  page_map_id: number | null; // HoYoLAB 지도 탭이 현재 보고 있는 지도
}

export class HoYoSync {
  private bridgeMessage: ((msg: AppToBridge) => void) | null = null;
  private latestRemote = new Map<number, { mapId: number; account: string | null; accountName: string | null; points: number[]; complete: boolean; at: number }>();
  private inflightQueries = new Map<string, { resolve: (r: HoyolabQueryResponse | null) => void; timer: NodeJS.Timeout; mapId: number }>();
  private inflightWrites = new Map<string, { resolve: (r: HoyolabWriteResponse | null) => void; timer: NodeJS.Timeout }>();
  private inflightAccounts = new Map<string, { resolve: (r: HoyolabAccountResponse | null) => void; timer: NodeJS.Timeout }>();
  private inflightFocus = new Map<string, { resolve: (r: HoyolabFocusResponse | null) => void; timer: NodeJS.Timeout }>();
  private inflightLabels = new Map<string, { resolve: (r: HoyolabLabelsResponse | null) => void; timer: NodeJS.Timeout }>();
  private inflightLabelsWrites = new Map<string, { resolve: (r: HoyolabLabelsWriteResponse | null) => void; timer: NodeJS.Timeout }>();
  private inflightDetails = new Map<string, { resolve: (r: HoyolabDetailResponse | null) => void; timer: NodeJS.Timeout }>();
  private queuedOpRequest = new Map<string, {
    ids: number[];
    ops: Array<{ point_id: number; action: 'mark' | 'unmark' }>;
  }>(); // request_id → queue row ids + 전송한 작업
  private querySeq = 0;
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
  private accountSeq = 0;
  private focusSeq = 0;
  private labelsSeq = 0;
  private labelsWriteSeq = 0;
  private detailSeq = 0;
  onStatusChange: ((status: SyncStatus) => void) | null = null;
  /** 브라우저 탭 필터 패널의 표시 선택 변경 이벤트(비요청). 앱 지도 창으로 전달하는 통로. */
  onLabelsChanged: ((msg: HoyolabLabelsChangedMessage) => void) | null = null;

  constructor(private persist: Persist, private db: Db) {}

  private notify(): void {
    try { this.onStatusChange?.(this.status); } catch { /* UI 알림 실패는 동기화를 막지 않는다 */ }
  }

  /** log()는 동기 SQLite 쓰기다. 잠금·디스크 오류로 던지더라도 promise settle을 붙잡으면 안 된다. */
  private safeLog(level: 'info' | 'warn' | 'error', scope: string, message: string): void {
    try { log(this.db, level, scope, message); } catch { console.warn(`[sync/${scope}] ${message}`); }
  }

  setBridge(send: (msg: AppToBridge) => void): void {
    this.bridgeMessage = send;
    // 재연결은 다른 브라우저/계정일 수 있다. 이전 계정 권한을 재사용하지 않는다.
    this._account = null;
    this._accountName = null;
    this._accountKnown = false;
    this._pageMapId = null;
    this._status = 'account_unknown';
    this._lastError = null;
    this.notify();
  }

  setProfile(persist: Persist): void {
    if (this.writeTimer) clearTimeout(this.writeTimer);
    this.writeTimer = undefined;
    for (const q of this.inflightQueries.values()) { clearTimeout(q.timer); q.resolve(null); }
    for (const w of this.inflightWrites.values()) { clearTimeout(w.timer); w.resolve(null); }
    for (const a of this.inflightAccounts.values()) { clearTimeout(a.timer); a.resolve(null); }
    for (const f of this.inflightFocus.values()) { clearTimeout(f.timer); f.resolve(null); }
    for (const l of this.inflightLabels.values()) { clearTimeout(l.timer); l.resolve(null); }
    for (const lw of this.inflightLabelsWrites.values()) { clearTimeout(lw.timer); lw.resolve(null); }
    for (const d of this.inflightDetails.values()) { clearTimeout(d.timer); d.resolve(null); }
    this.inflightQueries.clear(); this.inflightWrites.clear(); this.inflightAccounts.clear(); this.inflightFocus.clear(); this.inflightLabels.clear(); this.inflightLabelsWrites.clear(); this.inflightDetails.clear(); this.queuedOpRequest.clear();
    this.persist = persist;
    this.latestRemote.clear();
    this._account = null; this._accountName = null; this._accountKnown = false;
    this._status = this.bridgeMessage ? 'account_unknown' : 'disconnected';
    this.notify();
  }

  clearBridge(): void {
    this.setProfile(this.persist);
    this.bridgeMessage = null;
    this._pageMapId = null;
    this._status = 'disconnected';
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

  onBridgeMessage(msg: BridgeToApp): void {
    switch (msg.type) {
      case 'hoyolab.query_response': {
        const q = this.inflightQueries.get(msg.query_id);
        if (!q) {
          log(this.db, 'warn', 'sync', '알 수 없는 query_id 응답', msg.query_id);
          return;
        }
        clearTimeout(q.timer);
        this.inflightQueries.delete(msg.query_id);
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
            log(this.db, 'warn', 'sync', `원격 조회 응답에 계정이 없습니다. ${msg.account_diagnostic ?? 'HoYoLAB 로그인 상태를 확인해 주세요.'}`);
          }
          if (msg.account) this._accountName = msg.account_name ?? null;
          // 완전 스냅샷(complete=true)일 때만 원격 기준 상태를 교체한다.
          if (msg.complete && this._account && this.persist.profile().kind === 'sync' && this.persist.profile().account_id === this._account) {
            this.persist.putRemoteSnapshot(q.mapId, this._account, msg.collected ?? [], true);
          }
          this.latestRemote.set(q.mapId, {
            mapId: q.mapId,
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
          log(this.db, 'warn', 'sync', `원격 조회 실패: ${this._lastError}`);
        }
        this.notify();
        q.resolve(msg);
        return;
      }
      case 'hoyolab.focus_response': {
        const item = this.inflightFocus.get(msg.request_id);
        if (item) {
          clearTimeout(item.timer);
          this.inflightFocus.delete(msg.request_id);
          item.resolve(msg);
        }
        if (msg.ok) {
          log(this.db, 'info', 'sync', `HoYoLAB 지도 중심 이동 완료(${msg.via ?? 'unknown'})`);
        } else {
          this._lastError = msg.error ?? 'HoYoLAB 지도 중심 이동 실패';
          log(this.db, 'warn', 'sync', `HoYoLAB 지도 중심 이동 실패: ${this._lastError}`);
        }
        return;
      }
      case 'hoyolab.labels_changed': {
        if (Number.isSafeInteger(msg.page_map_id) && Number(msg.page_map_id) > 0) this._pageMapId = Number(msg.page_map_id);
        try { this.onLabelsChanged?.(msg); } catch { /* 전달 실패가 수신을 막지 않는다 */ }
        return;
      }
      case 'hoyolab.labels_response': {
        const l = this.inflightLabels.get(msg.query_id);
        if (!l) {
          log(this.db, 'warn', 'sync', '알 수 없는 labels query_id 응답', msg.query_id);
          return;
        }
        clearTimeout(l.timer);
        this.inflightLabels.delete(msg.query_id);
        if (Number.isSafeInteger(msg.page_map_id) && Number(msg.page_map_id) > 0) this._pageMapId = Number(msg.page_map_id);
        l.resolve(msg);
        return;
      }
      case 'hoyolab.labels_write_response': {
        const lw = this.inflightLabelsWrites.get(msg.request_id);
        if (!lw) {
          log(this.db, 'warn', 'sync', '알 수 없는 labels_write request_id 응답', msg.request_id);
          return;
        }
        clearTimeout(lw.timer);
        this.inflightLabelsWrites.delete(msg.request_id);
        if (Number.isSafeInteger(msg.page_map_id) && Number(msg.page_map_id) > 0) this._pageMapId = Number(msg.page_map_id);
        lw.resolve(msg);
        return;
      }
      case 'hoyolab.detail_response': {
        const d = this.inflightDetails.get(msg.query_id);
        if (!d) {
          log(this.db, 'warn', 'sync', '알 수 없는 detail query_id 응답', msg.query_id);
          return;
        }
        clearTimeout(d.timer);
        this.inflightDetails.delete(msg.query_id);
        d.resolve(msg);
        return;
      }
      case 'hoyolab.account_response': {
        const a = this.inflightAccounts.get(msg.query_id);
        if (!a) {
          log(this.db, 'warn', 'sync', '알 수 없는 account query_id 응답', msg.query_id);
          return;
        }
        clearTimeout(a.timer);
        this.inflightAccounts.delete(msg.query_id);
        if (Number.isSafeInteger(msg.page_map_id) && Number(msg.page_map_id) > 0) this._pageMapId = Number(msg.page_map_id);
        if (msg.ok) {
          this._account = msg.account ?? null;
          this._accountName = msg.account_name ?? null;
          this._accountKnown = Boolean(msg.account);
          this._status = msg.account ? 'ready' : 'account_unknown';
          if (!msg.account) {
            this._lastError = 'HoYoLAB 로그인 계정을 확인하지 못했습니다.';
            log(this.db, 'warn', 'sync', `HoYoLAB 계정 없음: ${msg.diagnostic ?? '진단 정보 없음'}`);
          } else { this._lastError = null; this.scheduleFlush(); }
        } else {
          this._account = null;
          this._accountName = null;
          this._accountKnown = false;
          this._status = 'error';
          this._lastError = msg.error ?? '계정 확인 실패';
          log(this.db, 'warn', 'sync', `계정 확인 실패: ${this._lastError}`);
        }
        this.notify();
        a.resolve(msg);
        return;
      }
      case 'hoyolab.write_response': {
        const w = this.inflightWrites.get(msg.request_id);
        if (!w) {
          log(this.db, 'warn', 'sync', '알 수 없는 request_id 응답', msg.request_id);
          return;
        }
        clearTimeout(w.timer);
        this.inflightWrites.delete(msg.request_id);
        const queued = this.queuedOpRequest.get(msg.request_id) ?? { ids: [], ops: [] };
        this.queuedOpRequest.delete(msg.request_id);
        if (msg.account_name !== undefined) this._accountName = msg.account_name ?? null;
        const counts = queued.ops.reduce(
          (out, op) => { out[op.action] += 1; return out; },
          { mark: 0, unmark: 0 },
        );
        const failed = (msg.results ?? []).filter((row) => !row.ok);
        const failedText = failed.length
          ? ` failed=${failed.slice(0, 8).map((row) => `${row.point_id}:${row.action}`).join(',')}${failed.length > 8 ? ` 외 ${failed.length - 8}` : ''}`
          : '';
        if (msg.ok && msg.verified) {
          this._status = 'ready';
          this._lastError = null;
          log(
            this.db, 'info', 'sync',
            `원격 쓰기 완료 ${queued.ids.length}건 mark=${counts.mark} unmark=${counts.unmark}`
            + ` page_synced=${msg.page_synced === true}`
            + (msg.page_sync_reason ? ` reason=${msg.page_sync_reason}` : '')
            + failedText,
          );
        } else {
          this._lastError = msg.ok ? (msg.unverified_reason ?? '조회-검증 실패') : (msg.error ?? '쓰기 실패');
          this._status = 'error';
          log(
            this.db, 'warn', 'sync',
            `원격 쓰기 실패 ${queued.ids.length}건 mark=${counts.mark} unmark=${counts.unmark}`
            + `: ${this._lastError}${failedText}`,
          );
        }
        this.notify();
        w.resolve(msg);
        return;
      }
    }
  }

  /** 원격 상태 읽기. 결과를 로컬과 비교해 '다른 항목'을 보고한다(자동 덮어쓰기 없음). */
  async refreshRemote(
    mapId: number,
    bbox: { x0: number; y0: number; x1: number; y1: number } | null,
    labelIds?: number[] | null,
    reason: 'map_open' | 'location_changed' | 'manual_refresh' | 'initial_warmup' = 'initial_warmup',
    includeMarkers = true,
  ): Promise<HoyolabQueryResponse | null> {
    if (!this.bridgeMessage) {
      this._status = 'disconnected';
      this.notify();
      return null;
    }
    this._status = 'reading';
    this.notify();
    const query_id = `q${++this.querySeq}`;
    const msg: AppToBridge = {
      v: 1,
      type: 'hoyolab.query',
      query_id,
      map_id: mapId,
      bbox: bbox ?? { x0: -1e9, y0: -1e9, x1: 1e9, y1: 1e9 },
      label_ids: labelIds ?? null,
      include_markers: includeMarkers,
      reason,
      nonce: randomNonce(),
    };
    return this.awaitQuery(query_id, msg, 25000);
  }

  /**
   * 게임에서 인식한 위치로 브라우저 지도 중심을 이동한다.
   * 반환된 Promise는 페이지가 실제로 처리한 뒤의 응답(또는 8초 타임아웃 null)이다.
   * 자동 추적은 Promise를 무시하고, 수동 이동은 완료를 기다려 사용자에게 결과를 보여준다.
   */
  focusRemote(mapId: number, x: number, y: number): Promise<HoyolabFocusResponse | null> | null {
    if (!this.bridgeMessage) return null;
    const request_id = `f${++this.focusSeq}`;
    log(this.db, 'info', 'sync', `HoYoLAB 지도 중심 요청 map=${mapId} x=${x.toFixed(1)} y=${y.toFixed(1)} (${request_id})`);
    const msg: AppToBridge = { v: 1, type: 'hoyolab.focus', request_id, map_id: mapId, x, y, nonce: randomNonce() };
    let resolve!: (r: HoyolabFocusResponse | null) => void;
    const done = new Promise<HoyolabFocusResponse | null>((r) => { resolve = r; });
    const timer = setTimeout(() => {
      const item = this.inflightFocus.get(request_id);
      if (!item) return;
      this.inflightFocus.delete(request_id);
      this._lastError = 'HoYoLAB 지도 응답 시간 초과';
      item.resolve(null);
      this.safeLog('warn', 'sync', `HoYoLAB 지도 중심 이동 응답 시간 초과 (${request_id})`);
    }, 8000);
    this.inflightFocus.set(request_id, { resolve, timer });
    try {
      this.bridgeMessage(msg);
      return done;
    } catch (error) {
      clearTimeout(timer);
      this.inflightFocus.delete(request_id);
      this._lastError = `지도 중심 요청 실패: ${String(error)}`;
      resolve(null);
      return done;
    }
  }

  /** 지도 데이터를 받지 않고 브라우저 로그인 계정만 확인한다. */
  async fetchAccount(): Promise<HoyolabAccountResponse | null> {
    if (!this.bridgeMessage) {
      this._status = 'disconnected';
      this.notify();
      return null;
    }
    const query_id = `a${++this.accountSeq}`;
    const msg: AppToBridge = { v: 1, type: 'hoyolab.account', query_id, nonce: randomNonce() };
    const result = await new Promise<HoyolabAccountResponse | null>((resolve) => {
      const timer = setTimeout(() => {
        this.inflightAccounts.delete(query_id);
        this._lastError = '브라우저 계정 확인 시간 초과';
        this._status = 'error';
        resolve(null);
        this.safeLog('warn', 'sync', '브라우저 계정 확인 시간 초과');
        this.notify();
      }, 15000);
      this.inflightAccounts.set(query_id, { resolve, timer });
      this.bridgeMessage?.(msg);
    });
    return result;
  }

  /** 지도 탭의 마커 종류 표시 상태를 읽는다. 계정·로그인 불필요(페이지 UI 상태). */
  async readLabelFilters(timeoutMs = 20000): Promise<HoyolabLabelsResponse | null> {
    if (!this.bridgeMessage) return null;
    const query_id = `l${++this.labelsSeq}`;
    const msg: AppToBridge = { v: 1, type: 'hoyolab.labels', query_id, nonce: randomNonce() };
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.inflightLabels.delete(query_id);
        // settle 최우선: 아래 기록이 실패해도 호출자가 영원히 기다리지 않는다.
        resolve(null);
        this.safeLog('warn', 'sync', `지도 표시 항목 읽기 응답 시간 초과 (${query_id})`);
      }, timeoutMs);
      this.inflightLabels.set(query_id, { resolve, timer });
      this.bridgeMessage?.(msg);
    });
  }

  /** 앱의 종류 필터를 지도 탭의 표시 항목에 적용한다. 페이지 UI 상태 쓰기(서버 쓰기 아님). */
  async writeLabelFilters(filters: Array<{ label_id: number; visible: boolean }>, timeoutMs = 60000): Promise<HoyolabLabelsWriteResponse | null> {
    if (!this.bridgeMessage) return null;
    const request_id = `lw${++this.labelsWriteSeq}`;
    const msg: AppToBridge = { v: 1, type: 'hoyolab.labels_write', request_id, filters, nonce: randomNonce() };
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.inflightLabelsWrites.delete(request_id);
        // settle 최우선: 아래 기록이 실패해도 호출자가 영원히 기다리지 않는다.
        resolve(null);
        this.safeLog('warn', 'sync', `지도 표시 항목 적용 응답 시간 초과 (${request_id})`);
      }, timeoutMs);
      this.inflightLabelsWrites.set(request_id, { resolve, timer });
      this.bridgeMessage?.(msg);
    });
  }

  /**
   * 인터랙티브 지도 마커 말풍선의 이미지·설명을 읽는다.
   * 지도 탭만 열려 있으면 되고 HoYoLAB 로그인은 필요 없다(공개 상세 API).
   */
  async fetchDetail(pointId: number): Promise<HoyolabDetailResponse | null> {
    if (!this.bridgeMessage) return null;
    if (!Number.isSafeInteger(pointId) || pointId <= 0) return null;
    const query_id = `d${++this.detailSeq}`;
    const msg: AppToBridge = { v: 1, type: 'hoyolab.detail', query_id, point_id: pointId, nonce: randomNonce() };
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.inflightDetails.delete(query_id);
        // settle 최우선: 아래 기록이 실패해도 호출자가 영원히 기다리지 않는다.
        resolve(null);
        this.safeLog('warn', 'sync', `마커 상세 읽기 응답 시간 초과 (${query_id})`);
      }, 5000);
      this.inflightDetails.set(query_id, { resolve, timer });
      this.bridgeMessage?.(msg);
    });
  }

  latestRemoteFor(mapId: number): { account: string | null; points: number[]; complete: boolean; at: number } | null {
    return this.latestRemote.get(mapId) ?? null;
  }

  private awaitQuery(query_id: string, msg: AppToBridge, timeoutMs: number): Promise<HoyolabQueryResponse | null> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.inflightQueries.delete(query_id);
        this._lastError = '브라우저 응답 시간 초과';
        this._status = 'error';
        // settle을 최우선으로 한다. 아래 기록·알림이 실패해도 호출자가 영원히 기다리지 않는다.
        resolve(null);
        this.safeLog('warn', 'sync', `원격 조회 응답 시간 초과 (${query_id})`);
        this.notify();
      }, timeoutMs);
      this.inflightQueries.set(query_id, { resolve, timer, mapId: (msg as { map_id: number }).map_id });
      this.bridgeMessage?.(msg);
    });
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
    if (!this.bridgeMessage) return 0;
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
      this._lastError = '현재 프로필과 브라우저 계정이 연결되지 않아 쓰기 차단';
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
    const cmd: AppToBridge = {
      v: 1,
      type: 'hoyolab.write',
      request_id,
      map_id: mapId,
      ops: selected.map((op) => ({ point_id: op.point_id, action: op.action })),
      nonce: randomNonce(),
    };
    this.queuedOpRequest.set(request_id, { ids: queueRows, ops: cmd.ops as Array<{ point_id: number; action: 'mark' | 'unmark' }> });
    const result = await new Promise<HoyolabWriteResponse | null>((resolve) => {
      const timer = setTimeout(() => {
        this.inflightWrites.delete(request_id);
        this._lastError = '쓰기 응답 시간 초과';
        this._status = 'error';
        resolve(null);
        this.notify();
      }, 90000);
      this.inflightWrites.set(request_id, { resolve, timer });
      this.bridgeMessage?.(cmd);
    });
    if (owner !== this.persist) return 0; // A response cannot change a newly selected profile.
    const reason = result
      ? (result.verified ? null : (result.ok === false ? (result.error ?? '쓰기 실패') : (result.unverified_reason ?? '재조회 검증 실패')))
      : '쓰기 응답 시간 초과';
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
      this._status = result ? 'error' : 'disconnected';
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
