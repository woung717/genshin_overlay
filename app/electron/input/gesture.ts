// 마커 입력 제스처 라우팅(순수 로직, 테스트 대상).
// - native sample(수식 키+물리 버튼 비트 16=좌 / 32=우) 스트림으로 물리 버튼 down/up lifetime을 만든다.
//   DOM의 button 값으로 좌/우를 추정하지 않는다(mac에서 Control+좌클릭이 contextmenu(button=2)로 보고됨).
// - [소유권] 제스처는 물리 down 순간의 시작 맥락(수신 여부·chord·대상·가시성)을 보관한다.
//   owned=true(앱이 수신 중일 때 시작)인 제스처만 claim 대상. 게임이 시작한 press는 중간 chord
//   추가로도 앱 조작이 되지 않는다.
// - [시간순 유일 결합] DOM press(mousedown 시각)와 물리 edge를 시간순으로 유일하게 결합한다:
//   1) 과거 우선: downAt <= press.downAt + SKEW 인 edge 중 press 시점에 활성(눌림 또는 release 지연 임계 내)인
//      "가장 최근" edge — 양버튼 혼합에서도 각 mousedown은 자기보다 앞선 최신 edge에만 결합한다.
//      결합 후보가 이미 청구됐거나 자격이 없어도 절대 그보다 오래된 미청구 후보로 회귀하지 않는다(fail closed).
//   2) 과거 edge가 없을 때만 미래 허용: native sample이 폴링/파이프 지연으로 press보다 늦게 기록될 수 있어
//      (press.downAt, press.downAt + FUTURE_WINDOW_MS] 구간의 edge가 정확히 1개면 결합한다.
//      2개 이상이면 후보가 애매하므로 fail closed 거부(right를 left로 바꾸지 않는다).
// - [순서 역전 대기] 실제 helper는 polling+pipe라 DOM mousedown/contextmenu IPC가 물리 down sample보다
//   먼저 도착할 수 있다. 결합 후보가 없으면 짧고 상한 있는 pending(PENDING_WINDOW_MS·MAX_PENDING)으로
//   접수하고, 이후 sample 도착 시 동일 규칙으로 해석한다. 기한 만료·숨김·stale·무효화(generation 변화)는 폐기하고
//   거부로 기록한다(영구 거부 저장으로 뒤늦은 sample을 살릴 수 없는 상황을 만들지 않는다).
// - chord(기본 Shift, Alt/Meta 없음)는 claim 시점에 항상 재확인한다.
import {isOverlayChord} from './input-policy';

export type PhysicalButton = 'left' | 'right';
export type ClaimKind = 'collected' | 'favorite';
export type DomEventKind = 'click' | 'contextmenu';
export type Physical = PhysicalButton | 'auto' | 'none';

export const BTN_LEFT = 16;
export const BTN_RIGHT = 32;
export const MOD_CTRL = 1;
export const MOD_ALT = 4;
export const MOD_META = 8;

/** DOM mousedown 타임스탬프 − native sample 시각의 허용 시계 오차(과거 방향). */
export const PRESS_SKEW_MS = 2;
/** native edge가 mousedown보다 늦게 기록될 수 있는 폴링/파이프 지연 허용(미래 방향). */
export const FUTURE_WINDOW_MS = 25;
/** release 지연까지 press 시점에 '활성'으로 다루는 임계. */
export const ACTIVE_UP_SLACK_MS = 8;
/** DOM-first press 대기 상한(기한·건수 모두 상한 있다). */
export const PENDING_WINDOW_MS = 150;
export const MAX_PENDING = 4;
/** 아직 눌려 있는 제스처의 claim 가능 최대 유지 시간. */
export const MAX_HOLD_MS = 3000;

export interface GestureBeginContext {
  owned: boolean;
  overTarget: boolean;
  visible: boolean;
  healthy: boolean;
}
export const NO_OWNERSHIP: GestureBeginContext = { owned: false, overTarget: false, visible: false, healthy: false };

export interface DomPress {
  id: number;
  downAt: number;
}

export interface Gesture {
  id: string;
  physical: PhysicalButton;
  downAt: number;
  upAt: number | null;
  claimed: boolean;
  claimKind: ClaimKind | null;
  claimMarker: string | null;
  begin: GestureBeginContext;
  invalidReason: string | null;
}

export type ClaimDecision =
  | { ok: true; gestureId: string; kind: ClaimKind; reason: string; pending?: boolean }
  | { ok: false; gestureId: string | null; kind: null; reason: string; pending?: boolean };

export interface ResolvedClaim {
  gestureId: string;
  kind: ClaimKind;
  markerKey: string;
  domEvent: DomEventKind;
  pressId: number;
  domButton: number | null;
  /** direct: IPC 시점 즉시 결합 / pending: 후행 물리 sample 도착으로 해석 */
  origin: 'direct' | 'pending';
  reason: string;
  /** marker: collected/favorite 지정 mutation / panel: 마커 입력과 동등한 액션 실행 */
  target: 'marker' | 'panel';
  action: string | null;
  /** 패널 액션 payload(resolver 전달) */
  payload?: Record<string, unknown> | null;
}

export class GestureTracker {
  private seq = 0;
  private pressSeq = 0;
  private leftDown = false;
  private rightDown = false;
  private gestures: Gesture[] = [];
  private lastState = 0;
  private lastStateAt = 0;
  private readonly maxGestures = 64;
  private pendings: PendingEntry[] = [];
  /** press.id → 최초 확정 결정(pending 접수는 저장하지 않는다). */
  private pressDecisions = new Map<number, ClaimDecision>();
  /** pending press의 최종 결정을 기다리는 IPC 응답 대기자. */
  private decisionWaiters = new Map<number, Array<(decision: ClaimDecision) => void>>();
  private rememberPressDecision(pressId: number, decision: ClaimDecision): void {
    this.pressDecisions.set(pressId, decision);
    if (this.pressDecisions.size > 512) {
      const oldest = this.pressDecisions.keys().next().value;
      if (oldest !== undefined) this.pressDecisions.delete(oldest);
    }
    const waiters = this.decisionWaiters.get(pressId);
    if (waiters) {
      this.decisionWaiters.delete(pressId);
      for (const resolve of waiters) resolve(decision);
    }
  }

  /** press의 확정 결정을 반환한다. pending이면 해석/폐기 시점까지 기다린다. */
  waitForDecision(pressId: number, timeoutMs: number): Promise<ClaimDecision> {
    const decided = this.pressDecisions.get(pressId);
    if (decided) return Promise.resolve(decided);
    return new Promise((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (decision: ClaimDecision): void => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        const waiters = this.decisionWaiters.get(pressId);
        if (waiters) {
          const next = waiters.filter((fn) => fn !== waiter);
          if (next.length > 0) this.decisionWaiters.set(pressId, next);
          else this.decisionWaiters.delete(pressId);
        }
        resolve(decision);
      };
      const waiter = (decision: ClaimDecision): void => finish(decision);
      const waiters = this.decisionWaiters.get(pressId) ?? [];
      waiters.push(waiter);
      this.decisionWaiters.set(pressId, waiters);
      timer = setTimeout(() => {
        finish(this.pressDecisions.get(pressId) ?? {
          ok: false, gestureId: null, kind: null, reason: 'press 폐기(대기 시간 초과)',
        });
      }, Math.max(0, timeoutMs));
    });
  }
  /** pending 해석으로 소비된 edge(다른 pending이 재사용 금지) */
  private coupledEdgeIds = new Set<string>();
  public readonly invalidations: Array<{ at: number; reason: string; invalidated: number }> = [];
  public readonly pendingEvents: Array<{ at: number; pressId: number; type: 'registered' | 'resolved' | 'discarded'; reason: string }> = [];
  /** 해석 성공 시 main이 mutation을 적용한다. false 반환 시 route 검증 실패로 fail closed 기록. */
  public resolver: ((rc: ResolvedClaim) => boolean) | null = null;
  /** claim 시점의 modifier 정책. 큰 지도는 기본 Shift, 미니맵은 Command 전용. */
  public chordCheck: (state: number) => boolean = isOverlayChord;

  constructor(private lifetimeMs: number = 900) {}

  push(state: number, at: number, ctx: GestureBeginContext = NO_OWNERSHIP): void {
    if (at < this.lastStateAt) return;
    const left = (state & BTN_LEFT) !== 0;
    const right = (state & BTN_RIGHT) !== 0;
    const leftBefore = this.leftDown;
    const rightBefore = this.rightDown;
    this.leftDown = left;
    this.rightDown = right;
    this.lastState = state;
    this.lastStateAt = at;
    if (left && !leftBefore) this.begin('left', at, ctx);
    if (!left && leftBefore) this.end(this.current('left') ?? this.latestByPhysical('left'), at);
    if (right && !rightBefore) this.begin('right', at, ctx);
    if (!right && rightBefore) this.end(this.current('right') ?? this.latestByPhysical('right'), at);
    this.settlePendings(at);
  }

  nextPressId(): number { return ++this.pressSeq; }

  /** 오버레이 렌더러가 새로 로드되면 이전 renderer 세션의 press 결정 기록을 비운다. */
  resetPressHistory(): void {
    this.pressDecisions.clear();
    this.pendings = [];
  }

  /** [무효화] 살아 있는 제스처뿐 아니라 대기 중 pending도 폐기한다(기존 요청 거부). */
  invalidate(reason: string): void {
    let count = 0;
    for (const g of this.gestures) {
      if (g.invalidReason === null) {
        g.invalidReason = reason;
        count += 1;
      }
    }
    for (const p of [...this.pendings]) this.discardPending(p, `무효화(${reason})`);
    if (count > 0) this.invalidations.push({ at: Date.now(), reason, invalidated: count });
  }

  /** 만료 sweep + 새 edge가 있으면 pending 해석 재시도. updateInput tick에서 주기 호출한다. */
  sweep(now: number): void {
    this.settlePendings(now);
  }

  private settlePendings(at: number): void {
    for (const p of [...this.pendings]) {
      if (p.deadline < at) { this.discardPending(p, '기한 만료'); continue; }
      const candidates = this.pendableEdges(p, at);
      const free = candidates.filter((g) => !this.coupledEdgeIds.has(g.id) && !g.claimed);
      if (candidates.length > 1 || (candidates.length === 1 && free.length === 0)) {
        this.discardPending(p, candidates.length > 1 ? 'coupling 애매(복수 edge)' : 'edge 소진(이미 청구됨)');
        continue;
      }
      if (candidates.length === 0) continue; // 물리 도착 전 — 대기 유지
      const g = free[0];
      this.coupledEdgeIds.add(g.id);
      const { decision: claim, accepted } = this.resolveClaim({
        gesture: g,
        at,
        healthy: true,
        press: { markerKey: p.markerKey, domEvent: p.domEvent, domButton: p.domButton },
        origin: 'pending',
        pressId: p.id,
        target: p.target,
        action: p.action,
        payload: p.payload,
      });
      this.rememberPressDecision(p.id, claim);
      if (claim.ok) {
        this.pendingEvents.push({ at, pressId: p.id, type: 'resolved', reason: claim.reason });
      } else {
        this.pendingEvents.push({ at, pressId: p.id, type: 'discarded', reason: accepted ? claim.reason : 'route 검증 실패' });
      }
      this.pendings = this.pendings.filter((q) => q.id !== p.id);
    }
  }

  private discardPending(p: PendingEntry, reason: string): void {
    this.pendings = this.pendings.filter((q) => q !== p);
    this.rememberPressDecision(p.id, { ok: false, gestureId: null, kind: null, reason: `press 폐기(${reason})` });
    this.pendingEvents.push({ at: Date.now(), pressId: p.id, type: 'discarded', reason });
  }

  /** pending의 mousedown 이후 기한 안에 시작한 edge(downAt > press.downAt) 후보. */
  private pendableEdges(p: PendingEntry, at: number): Gesture[] {
    const out: Gesture[] = [];
    for (let i = this.gestures.length - 1; i >= 0; i--) {
      const g = this.gestures[i];
      if (g.downAt <= p.downAt) continue; // 과거 edge는 pending 대상이 아님(이미 결합됐어야)
      if (g.downAt > Math.min(p.deadline, at + FUTURE_WINDOW_MS)) continue;
      out.push(g);
      if (out.length >= 4) break;
    }
    return out.sort((a, b) => a.downAt - b.downAt); // 시간순 — 동시 다중이면 애매(fail closed)
  }

  private begin(physical: PhysicalButton, at: number, ctx: GestureBeginContext): void {
    this.seq += 1;
    this.gestures.push({
      id: `${physical[0].toUpperCase()}${this.seq}`,
      physical, downAt: at, upAt: null, claimed: false,
      claimKind: null, claimMarker: null, begin: ctx, invalidReason: null,
    });
    if (this.gestures.length > this.maxGestures) this.gestures.shift();
  }

  private end(g: Gesture | null, at: number): void {
    if (!g) return;
    g.upAt = at;
  }

  private current(physical: PhysicalButton): Gesture | null {
    for (let i = this.gestures.length - 1; i >= 0; i--) {
      const g = this.gestures[i];
      if (g.physical === physical && g.upAt === null) return g;
    }
    return null;
  }

  private latestByPhysical(physical: PhysicalButton): Gesture | null {
    for (let i = this.gestures.length - 1; i >= 0; i--) {
      const g = this.gestures[i];
      if (g.physical === physical) return g;
    }
    return null;
  }

  /** claim 자격 검사: 무효화 되지 않았고 소유권이 있으며, 활성 구간/health 조건 충족. 
   *  이미 청구된 제스처는 대상에서 제외하지 않는다(결합됐다면 그 사유로 거부 — 회귀 없음). */
  private qualifies(g: Gesture, at: number, healthy: boolean): true | string {
    if (g.claimed) return '제스처 이미 청구됨';
    if (g.invalidReason !== null) return `제스처 무효화됨(${g.invalidReason})`;
    if (!g.begin.owned) return '제스처가 앱 소유(수신 중)로 시작하지 않음';
    if (g.upAt === null) {
      if (!healthy) return '눌린 제스처인데 helper 심박 없음';
      if (at - g.downAt > MAX_HOLD_MS) return '눌린 제스처 유지 한도 초과';
      return true;
    }
    if (at - g.upAt > this.lifetimeMs) return '제스처 만료(lifetime 지남)';
    return true;
  }

  /** [시간순 유일 결합] 과거 edge 우선, 없으면 기간 내 미래 edge가 정확히 1개일 때만. */
  private findCoupled(press: DomPress, at: number): { g: Gesture | null; ambiguity: string | null } {
    // 1) 과거: press.downAt + SKEW 이전에 시작했고 press 시점에 활성인 edge 전수(최신 두 개 비교용).
    const past: Gesture[] = [];
    for (let i = this.gestures.length - 1; i >= 0; i--) {
      const g = this.gestures[i];
      if (g.downAt > press.downAt + PRESS_SKEW_MS) continue;
      if (g.upAt === null || press.downAt <= g.upAt + ACTIVE_UP_SLACK_MS) {
        past.push(g);
        if (past.length >= 8) break;
      }
    }
    if (past.length > 0) {
      const sorted = [...past].sort((a, b) => b.downAt - a.downAt);
      if (sorted[1] && sorted[1].downAt === sorted[0].downAt) {
        return { g: null, ambiguity: 'coupling 애매(동시 down edge)' };
      }
      return { g: sorted[0], ambiguity: null };
    }
    // 2) 미래: native sample이 press보다 늦게 기록되는 폴링/파이프 지연 허용 구간 — 정확히 1개일 때만.
    const future = this.gestures.filter((g) => g.downAt > press.downAt && g.downAt <= press.downAt + FUTURE_WINDOW_MS);
    if (future.length > 1) {
      return { g: null, ambiguity: 'coupling 애매(미래 복수 edge — 앞선 edge 없이 press 뒤 다중 down)' };
    }
    if (future.length === 1) return { g: future[0], ambiguity: null };
    return { g: null, ambiguity: null };
  }

  /** 결합된 edge를 claim한다(성공/거부 모두 최종 결정 — 회귀 없음). */
  private claimEdge(g: Gesture, at: number, healthy: boolean, press: { markerKey: string; domEvent: DomEventKind; domButton?: number | null }): ClaimDecision {
    const q = this.qualifies(g, at, healthy);
    if (q !== true) return { ok: false, gestureId: g.id, kind: null, reason: q };
    const kind: ClaimKind = g.physical === 'right' ? 'favorite' : 'collected';
    g.claimed = true;
    g.claimKind = kind;
    g.claimMarker = press.markerKey;
    return { ok: true, gestureId: g.id, kind, reason: `${kind} (물리 ${g.physical}, dom=${press.domEvent}${press.domButton != null ? ` btn=${press.domButton}` : ''})` };
  }

  get alive(): readonly Gesture[] { return this.gestures; }
  get pendingCount(): number { return this.pendings.length; }
  decisionFor(pressId: number): ClaimDecision | undefined { return this.pressDecisions.get(pressId); }

  /** 결합된 edge의 claim 결정과 resolver 실행을 한 경로로 모은다. */
  private resolveClaim(resolution: ClaimResolution): { decision: ClaimDecision; accepted: boolean } {
    const { gesture: g, at, healthy, press, origin, pressId, target, action, payload } = resolution;
    const decision = this.claimEdge(g, at, healthy, press);
    if (!decision.ok) return { decision, accepted: true };
    const accepted = this.resolver ? this.resolver({
      gestureId: g.id, kind: decision.kind, markerKey: press.markerKey,
      domEvent: press.domEvent, pressId, domButton: press.domButton ?? null, origin, reason: decision.reason,
      target, action, payload: payload ?? null,
    }) : true;
    if (accepted) return { decision, accepted: true };
    return {
      decision: { ok: false, gestureId: g.id, kind: null, reason: '해석 시점 route 검증 실패' },
      accepted: false,
    };
  }

  /** 렌더러 DOM 이벤트로 마커 변형을 청구한다. 성공 시 1회 mutation, 미결합이면 pending 접수. */
  claimRequest(opts: {
    at: number;
    domEvent: DomEventKind;
    state: number;
    markerKey: string;
    healthy: boolean;
    press: DomPress | null;
    domButton?: number | null;
    /** marker(기본): collected/favorite mutation / panel: 액션 실행(resolver가 분기) */
    target?: 'marker' | 'panel';
    action?: string | null;
    /** 패널 액션 payload — pending 해석까지 보존된다 */
    payload?: Record<string, unknown> | null;
  }): ClaimDecision {
    const { at, state, healthy, press } = opts;
    const reject = (reason: string, gestureId: string | null = null): ClaimDecision =>
      ({ ok: false, gestureId, kind: null, reason });

    if (press === null) return reject('press 연결 없음(DOM straight IPC)');
    if (!this.chordCheck(state & 15)) return reject(`chord 아니움(state=${state & 15})`);

    const prior = this.pressDecisions.get(press.id);
    if (prior) {
      const prefix = prior.ok ? '같은 press 중복(이미 청구됨' : '같은 press 재거부';
      return { ok: false, gestureId: prior.gestureId, kind: null, reason: `${prefix}: ${prior.reason})` };
    }

    const pended = this.pendings.find((p) => p.id === press.id);
    const { g, ambiguity } = this.findCoupled(press, at);
    if (ambiguity !== null) {
      if (pended) this.discardPending(pended, ambiguity);
      const d = reject(ambiguity);
      this.rememberPressDecision(press.id, d);
      return d;
    }
    if (g !== null) {
      // main이 route 검증 후 mutation을 단일 경로로 적용한다. 실패 시 press를 차단한다.
      const { decision, accepted } = this.resolveClaim({
        gesture: g,
        at,
        healthy,
        press: { markerKey: opts.markerKey, domEvent: opts.domEvent, domButton: opts.domButton },
        origin: 'direct',
        pressId: press.id,
        target: opts.target ?? 'marker',
        action: opts.action ?? null,
        payload: opts.payload,
      });
      if (!accepted) {
        this.rememberPressDecision(press.id, decision);
        return decision;
      }
      if (pended) {
        this.pendings = this.pendings.filter((p) => p.id !== press.id);
        this.pendingEvents.push({ at, pressId: press.id, type: 'resolved', reason: `직접 결정: ${decision.reason}` });
      }
      this.rememberPressDecision(press.id, decision);
      return decision;
    }
    if (pended) return { ok: false, gestureId: null, kind: null, reason: `물리 down sample 대기 중(id=${press.id})`, pending: true };
    if (this.pendings.length >= MAX_PENDING) {
      const d = reject('press 대기 한도 초과');
      this.rememberPressDecision(press.id, d);
      return d;
    }
    const entry: PendingEntry = {
      id: press.id, downAt: press.downAt, markerKey: opts.markerKey,
      domEvent: opts.domEvent, domButton: opts.domButton ?? null,
      at, deadline: at + PENDING_WINDOW_MS,
      target: opts.target ?? 'marker', action: opts.action ?? null,
      payload: opts.payload ?? null,
    };
    this.pendings.push(entry);
    this.pendingEvents.push({ at, pressId: press.id, type: 'registered', reason: '물리 down sample 대기 접수' });
    return { ...reject('물리 down sample 대기 접수(기한 내 해석 예정)'), pending: true };
  }
}

interface ClaimResolution {
  gesture: Gesture;
  at: number;
  healthy: boolean;
  press: { markerKey: string; domEvent: DomEventKind; domButton?: number | null };
  origin: 'direct' | 'pending';
  pressId: number;
  target: 'marker' | 'panel';
  action: string | null;
  payload?: Record<string, unknown> | null;
}

interface PendingEntry {
  id: number;
  downAt: number;
  markerKey: string;
  domEvent: DomEventKind;
  domButton: number | null;
  at: number;
  deadline: number;
  target: 'marker' | 'panel';
  action: string | null;
  /** 패널 액션 payload(resolver에 전달) */
  payload?: Record<string, unknown> | null;
}
