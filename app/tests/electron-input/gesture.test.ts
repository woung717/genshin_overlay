// GestureTracker (electron/gesture.ts) 단위 검증.
// - 시작 소유권(begin ctx.owned), 시간순 유일 결합(과거 edge 우선/미래 1개/애매 fail closed),
//   press 상관·중복 기억, 무효화, DOM-first pending 접수/해석/만료 폐기를 검증한다.
import { describe, expect, it } from 'vitest';
import { GestureTracker, BTN_LEFT, BTN_RIGHT, MOD_ALT, MOD_META, NO_OWNERSHIP, type GestureBeginContext } from '../../electron/input/gesture';
import { isOverlayChord } from '../../electron/input/input-policy';

const OWNED: GestureBeginContext = { owned: true, overTarget: true, visible: true, healthy: true };
const NOT_OWNED: GestureBeginContext = { owned: false, overTarget: true, visible: true, healthy: true };

const claimOpts = (press: { id: number; downAt: number } | null, at: number, overrides: Partial<Parameters<GestureTracker['claimRequest']>[0]> = {}) =>
  ({ at, domEvent: 'click' as const, state: 2, markerKey: '2:1', healthy: true, press, ...overrides });

describe('chord 판정', () => {
  it('기본 Shift(2) 통과, 게임 커서용 Alt 여분도 통과, Meta/없음/Alt 단독은 거부', () => {
    expect(isOverlayChord(2)).toBe(true);
    expect(isOverlayChord(2 | BTN_LEFT)).toBe(true);
    // 게임 내 마우스 커서(미니맵 클릭)를 띄우는 Alt는 여분으로 허용한다.
    expect(isOverlayChord(2 | MOD_ALT)).toBe(true);
    expect(isOverlayChord(MOD_ALT)).toBe(false); // Alt 단독은 거부(게임 UI 클릭 보호)
    expect(isOverlayChord(MOD_ALT | MOD_META)).toBe(false);
    expect(isOverlayChord(2 | MOD_META)).toBe(false);
    expect(isOverlayChord(0)).toBe(false);
    expect(isOverlayChord(1)).toBe(false);
    expect(isOverlayChord(3)).toBe(false);
    const t = new GestureTracker();
    t.push(18, 10, OWNED); t.push(2, 30, OWNED);
    expect(t.claimRequest(claimOpts({ id: 1, downAt: 12 }, 40)).ok).toBe(true);
    // Alt 여분 클레임은 새 제스처에서 성공한다(이미 청구된 제스처는 claim-once 거부).
    t.push(18, 60, OWNED);
    expect(t.claimRequest(claimOpts({ id: 2, downAt: 62 }, 70, { state: 2 | MOD_ALT })).ok).toBe(true);
    expect(t.claimRequest(claimOpts({ id: 3, downAt: 62 }, 71, { state: 2 | MOD_META })).reason).toContain('chord 아니움');
    expect(t.claimRequest(claimOpts({ id: 4, downAt: 62 }, 72, { state: 0 })).reason).toContain('chord 아니움');
  });
});

describe('제스처 시작 소유권', () => {
  it('chord 먼저 누른 뒤 좌 down → 앱 시작 제스처 collected, 같은 press 재도착 거부', () => {
    const t = new GestureTracker();
    t.push(2, 0, OWNED);
    t.push(18, 10, OWNED);
    t.push(2, 40, OWNED);
    const c = t.claimRequest(claimOpts({ id: 1, downAt: 12 }, 50));
    expect(c.ok).toBe(true);
    expect(c.kind).toBe('collected');
    const dup = t.claimRequest(claimOpts({ id: 1, downAt: 12 }, 55));
    expect(dup.ok).toBe(false);
    expect(dup.reason).toContain('같은 press 중복');
  });

  it('무 chord down → 중간에 chord 추가해도 claim 불가(게임 클릭 재사용 금지)', () => {
    const t = new GestureTracker();
    t.push(16, 0, NOT_OWNED);
    t.push(18, 20, NOT_OWNED);
    t.push(0, 60, NOT_OWNED);
    const c = t.claimRequest(claimOpts({ id: 7, downAt: 2 }, 70));
    expect(c.ok).toBe(false);
    expect(c.reason).toContain('앱 소유(수신 중)로 시작하지 않음');
    const c2 = t.claimRequest(claimOpts({ id: 7, downAt: 2 }, 80));
    expect(c2.ok).toBe(false);
    expect(c2.reason).toContain('같은 press 재거부');
  });

  it('DOM contextmenu(button=2)도 물리 좌 claim 시 collected 분류', () => {
    const t = new GestureTracker();
    t.push(2, 0, OWNED);
    t.push(18, 5, OWNED);
    t.push(2, 20, OWNED);
    const c = t.claimRequest(claimOpts({ id: 3, downAt: 6 }, 25, { domEvent: 'contextmenu', domButton: 2 }));
    expect(c.ok).toBe(true);
    expect(c.kind).toBe('collected');
  });

  it('물리 right → favorite 한 mutation', () => {
    const t = new GestureTracker();
    t.push(2, 0, OWNED);
    t.push(34, 5, OWNED);
    t.push(2, 20, OWNED);
    const c = t.claimRequest(claimOpts({ id: 4, downAt: 6 }, 30, { domEvent: 'contextmenu' }));
    expect(c.ok).toBe(true);
    expect(c.kind).toBe('favorite');
  });
});

describe('시간순 유일 결합(과거 edge 우선)', () => {
  it('양버튼: right down@5, press@6, left down@10 — press@6은 right(favorite)로 결합된다(left로 바뀌지 않음)', () => {
    const t = new GestureTracker();
    t.push(2, 0, OWNED);
    t.push(34, 5, OWNED);            // 물리 right down
    const cRight = t.claimRequest(claimOpts({ id: 10, downAt: 6 }, 45, { domEvent: 'contextmenu' }));
    expect(cRight.ok).toBe(true);
    expect(cRight.kind).toBe('favorite');   // ★ right가 collected(left)로 미분류되지 않는다
    t.push(50, 10, OWNED);           // left도 down(눌린 상태)
    const cLeft = t.claimRequest(claimOpts({ id: 11, downAt: 11 }, 46, { domEvent: 'contextmenu' }));
    expect(cLeft.ok).toBe(true);
    expect(cLeft.kind).toBe('collected');   // left의 mousedown은 최신 edge(left)와 결합
    // 이미 청구된 후보 뒤로 과거 미청구로 회귀하지 않는다: right press 재도착(새 press id)은
    // 결합되는 right gesture가 '이미 청구됨'으로 거부되고 left에 mutation을 또 만들지 않는다.
    const dupNewId = t.claimRequest(claimOpts({ id: 12, downAt: 6 }, 47));
    expect(dupNewId.ok).toBe(false);
    expect(dupNewId.reason).toContain('이미 청구됨');
    t.push(2, 40, OWNED);
  });

  it('서로 다른 빠른 press는 각각 자기 제스처를 claim한다(2 mutations)', () => {
    const t = new GestureTracker();
    t.push(2, 0, OWNED);
    t.push(18, 10, OWNED); t.push(2, 30, OWNED);
    t.push(18, 60, OWNED); t.push(2, 90, OWNED);
    const c1 = t.claimRequest(claimOpts({ id: 20, downAt: 12 }, 40));
    expect(c1.ok).toBe(true);
    const c2 = t.claimRequest(claimOpts({ id: 21, downAt: 62 }, 100));
    expect(c2.ok).toBe(true);
    expect(c2.gestureId).not.toBe(c1.gestureId);
  });

  it('청구된 최신 제스처의 중복/새 press id 이벤트는 과거 미청구 제스처로 fallback하지 않는다', () => {
    const t = new GestureTracker();
    t.push(16, 0, NOT_OWNED); t.push(0, 20, NOT_OWNED);      // g1: 게임 press(미청구)
    t.push(18, 40, OWNED); t.push(2, 60, OWNED);              // g2: 정상 press
    const c = t.claimRequest(claimOpts({ id: 30, downAt: 42 }, 70));
    expect(c.ok).toBe(true);
    const sameId = t.claimRequest(claimOpts({ id: 30, downAt: 42 }, 72));
    expect(sameId.ok).toBe(false);
    expect(sameId.reason).toContain('같은 press 중복');
    const newId = t.claimRequest(claimOpts({ id: 31, downAt: 42 }, 74));
    expect(newId.ok).toBe(false);
    expect(newId.reason).toContain('이미 청구됨');           // 결합 대상(g2)이 이미 청구됨 → 회귀 없음
    // g1(과거 미청구)은 절대 소비되지 않았다
    expect([...t.alive].some((g) => g.id === c.gestureId && g.claimed)).toBe(true);
    expect([...t.alive].filter((g) => g.id !== c.gestureId).every((g) => !g.claimed)).toBe(true);
  });

  it('과거 edge가 없고 press 뒤 미래 edge가 복수면 fail closed(right를 left로 바꾸지 않음)', () => {
    const t = new GestureTracker();
    t.push(2, 0, OWNED);
    // press 뒤 두 edge가 거의 동시 시작(단일 sample에 좌+우)
    t.push(50, 8, OWNED);
    const c = t.claimRequest(claimOpts({ id: 40, downAt: 6 }, 30, { domEvent: 'contextmenu' }));
    expect(c.ok).toBe(false);
    expect(c.reason).toContain('coupling 애매');
  });
});

describe('DOM-first pending(순서 역전)', () => {
  it('물리 down sample이 도착 전이면 pending 접수, 이후 sample 도착 시 해석된다', () => {
    const t = new GestureTracker();
    t.push(2, 0, OWNED);
    const accepted: Array<Parameters<NonNullable<typeof t.resolver>>[0]> = [];
    t.resolver = (rc) => { accepted.push(rc); return true; };
    const c = t.claimRequest(claimOpts({ id: 50, downAt: 5 }, 10));
    expect(c.pending).toBe(true);           // 접수 — pressDecisions 저장 없음(영구 거부 아님)
    expect(t.decisionFor(50)).toBeUndefined();
    expect(t.pendingCount).toBe(1);
    t.push(18, 30, OWNED);                   // 뒤늦은 물리 down sample → 해석
    const d = t.decisionFor(50);
    expect(d?.ok).toBe(true);
    expect(d?.kind).toBe('collected');
    expect(t.pendingCount).toBe(0);
    expect(accepted.length).toBe(1);
  });

  it('DOM-first 우클릭 pending은 물리 우 sample 도착 시 favorite로 해석되고 대기 응답이 완료된다', async () => {
    const t = new GestureTracker();
    t.push(2, 0, OWNED);
    const accepted: Array<Parameters<NonNullable<typeof t.resolver>>[0]> = [];
    t.resolver = (rc) => { accepted.push(rc); return true; };
    const c = t.claimRequest(claimOpts({ id: 55, downAt: 5 }, 10, { domEvent: 'contextmenu', domButton: 2 }));
    expect(c.pending).toBe(true);
    const pending = t.waitForDecision(55, 1000);
    t.push(35, 30, OWNED); // chord(3) + 물리 우 버튼(32) down
    await expect(pending).resolves.toMatchObject({ ok: true, kind: 'favorite' });
    expect(accepted.length).toBe(1);
    expect(accepted[0]?.kind).toBe('favorite');
    expect(t.pendingCount).toBe(0);
  });

  it('pending 대기 응답은 기한 만료 폐기 시 거부 결정으로 완료된다', async () => {
    const t = new GestureTracker();
    t.push(2, 0, OWNED);
    t.claimRequest(claimOpts({ id: 56, downAt: 5 }, 10));
    const pending = t.waitForDecision(56, 1000);
    t.sweep(200);
    const decision = await pending;
    expect(decision.ok).toBe(false);
    expect(decision.reason).toContain('press 폐기');
  });

  it('pending이 기한을 넘기면 폐기+거부 기록 — 뒤늦은 sample이 그 press를 살리지 못한다', () => {
    const t = new GestureTracker();
    t.push(2, 0, OWNED);
    t.claimRequest(claimOpts({ id: 60, downAt: 5 }, 10));   // pending
    t.sweep(200);                                            // 기한(10+150) 경과
    t.push(18, 210, OWNED);                                  // 이후 sample
    const d = t.decisionFor(60);
    expect(d?.ok).toBe(false);
    expect(d?.reason).toContain('press 폐기');
    expect(t.pendingCount).toBe(0);
  });

  it('pending 기간에 복수 edge(동시 좌우)가 도착하면 fail closed', () => {
    const t = new GestureTracker();
    t.push(2, 0, OWNED);
    t.claimRequest(claimOpts({ id: 70, downAt: 5 }, 10));    // pending
    t.push(50, 30, OWNED);                                    // 단일 sample에 좌+우 동시 down
    expect(t.decisionFor(70)?.reason).toContain('coupling 애매');
    // mutation 없음 — 아무 제스처도 청구되지 않음
    expect([...t.alive].every((g) => !g.claimed)).toBe(true);
    expect(t.claimRequest(claimOpts({ id: 70, downAt: 5 }, 40)).reason).toContain('같은 press 재거부');
  });

  it('direct 해석 결과가 route 검증 실패(false)면 fail closed 결정을 반환한다', () => {
    const t = new GestureTracker();
    t.push(2, 0, OWNED);
    t.push(18, 10, OWNED); t.push(2, 30, OWNED);
    t.resolver = () => false;
    const c = t.claimRequest(claimOpts({ id: 85, downAt: 12 }, 40));
    expect(c.ok).toBe(false);
    expect(c.reason).toContain('해석 시점 route 검증 실패');
    expect(t.decisionFor(85)).toEqual(c);
    t.resolver = null;
  });

  it('pending 해석 결과가 route 검증 실패(false)면 fail closed 기록', () => {
    const t = new GestureTracker();
    t.push(2, 0, OWNED);
    t.resolver = () => false;                                 // main route 검증 실패 모델
    t.claimRequest(claimOpts({ id: 80, downAt: 5 }, 10));
    t.push(18, 30, OWNED);
    const d = t.decisionFor(80);
    expect(d?.ok).toBe(false);
    expect(d?.reason).toContain('해석 시점 route 검증 실패');
    t.resolver = null;
  });
});

describe('보호 규칙', () => {
  it('invalidate 이후 남은 제스처는 claim 불가(기존 요청 거부)', () => {
    const t1 = new GestureTracker();
    t1.push(2, 0, OWNED);
    t1.push(18, 10, OWNED);   // 아직 눌림
    t1.invalidate('helper heartbeat 공백');
    const c = t1.claimRequest(claimOpts({ id: 91, downAt: 12 }, 200));
    expect(c.ok).toBe(false);
    expect(c.reason).toContain('무효화');
    expect(t1.invalidations.length).toBe(1);
  });

  it('invalidate 시 대기 중 pending도 즉시 폐기된다(기존 요청 거부)', () => {
    const t2 = new GestureTracker();
    t2.push(2, 0, OWNED);
    t2.claimRequest(claimOpts({ id: 90, downAt: 5 }, 12));   // pending 접수(edge 없음)
    expect(t2.pendingCount).toBe(1);
    t2.invalidate('helper heartbeat 공백');
    expect(t2.pendingCount).toBe(0);
    const d = t2.decisionFor(90);
    expect(d?.ok).toBe(false);
    expect(d?.reason).toContain('press 폐기');
  });

  it('아직 눌린 제스처는 lifetime 없이 심박 health로 별도 판정하고, 장시간 hold도 거부한다', () => {
    const t = new GestureTracker();
    t.push(2, 0, OWNED);
    t.push(18, 10, OWNED);
    expect(t.claimRequest(claimOpts({ id: 100, downAt: 12 }, 100, { healthy: false })).ok).toBe(false);
    const c = t.claimRequest(claimOpts({ id: 101, downAt: 12 }, 4000));
    expect(c.ok).toBe(false);
    expect(c.reason).toContain('눌린 제스처 유지 한도 초과');
  });

  it('lifetime 창 후의 늘어진 제스처는 자격 거부(다르게 회귀하지 않음)', () => {
    const t = new GestureTracker(120);
    t.push(2, 0, OWNED);
    t.push(18, 10, OWNED); t.push(2, 20, OWNED);
    const c = t.claimRequest(claimOpts({ id: 110, downAt: 12 }, 400));
    expect(c.ok).toBe(false);
    expect(c.reason).toContain('제스처 만료');
  });

  it('press 상관 없는 직접 IPC(DOM straight)는 거부한다', () => {
    const t = new GestureTracker();
    t.push(2, 0, OWNED);
    t.push(18, 10, OWNED); t.push(2, 30, OWNED);
    const c = t.claimRequest(claimOpts(null, 40));
    expect(c.ok).toBe(false);
    expect(c.reason).toContain('press 연결 없음');
  });
});
