// 단축키 교체(applyShortcutPlan) 순수 검증 — main.ts의 트램폴린+역할맵 배선을 동일하게 재현한 리그로
// 실제 OS 동작(같은 accelerator 재등록 거부 + 등록 시 콜백 바인딩)까지 검증한다.
// - mock registerOne은 Set으로 이미 등록된 키를 거부하고, 등록 성공 시 실제 콜백을 바인딩해
//   눌림 기록(pressLog)으로 toggle/quit 역할까지 단언한다.
// - 회귀 커버: 같은 쌍 재적용 no-op, 한쪽만 변경(기존 키 무재등록), 두 기능키 swap(트램폴린 역할 교체),
//   부분 실패/throw(이전 등록·저장값 유지, 잔여 신규키만 되돌림), 실패 후 성공 재시도, 포맷/중복 거부.
import { describe, expect, it, vi } from 'vitest';
import { applyShortcutPlan, validateShortcuts, type ShortcutRegisterDeps } from '../../electron/input/shortcuts';

type Role = 'toggle' | 'quit';
interface Pair { toggle: string; quit: string }

const DEF: Pair = { toggle: 'Ctrl+Alt+O', quit: 'Ctrl+Alt+Shift+O' };

/** main.ts의 applyShortcuts 배선(stable 트램폴린 + 역할맵)과 mock OS(Set 중복 거부) 리플리카. */
function makeRig(opts: { failOn?: string[]; throwOn?: string[]; saved?: Pair } = {}) {
  const registered = new Set<string>(); // 모의 OS: 등록된 accelerator 집합(중복 등록 불가)
  const roleByAcc = new Map<string, Role>();
  const pressLog: Array<{ acc: string; role: Role | null }> = [];
  const savedWrites: Array<Pair> = [];
  const broadcasts: Array<Pair> = [];
  const registerCalls: string[] = [];

  const deps: ShortcutRegisterDeps = {
    registerOne: (acc: string): boolean => {
      if (opts.throwOn?.includes(acc)) throw new Error('invalid accelerator');
      registerCalls.push(acc);
      if (registered.has(acc)) return false; // 실제 OS처럼 같은 키 재등록은 거부
      if (opts.failOn?.includes(acc)) return false;
      registered.add(acc);
      return true;
    },
    unregisterOne: (acc: string): void => {
      registered.delete(acc);
    },
  };

  // main.ts: accelerator별 stable 트램폴린 — 등록 시점에 콜백이 만들어지고, 눌리는 시점에 역할맵을 참조한다.
  let active: Pair | null = null; // main의 registeredShortcuts(확정 매핑) — 시작 시점엔 바인딩 없음(saved는 미등록)
  const apply = (next?: { toggle?: string; quit?: string }): ReturnType<typeof applyShortcutPlan> => {
    const wanted: Pair = {
      toggle: next?.toggle?.trim() ? next.toggle.trim() : (active?.toggle ?? opts.saved?.toggle ?? DEF.toggle),
      quit: next?.quit?.trim() ? next.quit.trim() : (active?.quit ?? opts.saved?.quit ?? DEF.quit),
    };
    const plan = applyShortcutPlan(deps, wanted, active);
    if (!plan.ok) return plan; // 실패: 기존 등록/저장값 유지
    const applied = plan.applied!;
    for (const a of plan.released) {
      registered.delete(a); // main이 obsolete만 실제 해제
      roleByAcc.delete(a);
    }
    roleByAcc.clear(); // 역할맵 교체(트램폴린이 참조)
    roleByAcc.set(applied.toggle, 'toggle');
    roleByAcc.set(applied.quit, 'quit');
    const isNoOp = active !== null && active.toggle === applied.toggle && active.quit === applied.quit;
    active = { ...applied };
    if (!isNoOp) {
      savedWrites.push({ ...applied }); // persist.setSetting
      broadcasts.push({ ...applied }); // shortcuts:update
    }
    return plan;
  };
  const press = (acc: string): void => {
    pressLog.push({ acc, role: roleByAcc.get(acc) ?? null });
  };
  return {
    registered,
    roleByAcc,
    pressLog,
    savedWrites,
    broadcasts,
    registerCalls,
    press,
    apply,
    active: (): Pair | null => active,
  };
}

const prev: Pair = { toggle: 'Ctrl+Alt+H', quit: 'Ctrl+Alt+Q' };
const next: Pair = { toggle: 'Ctrl+Alt+O', quit: 'Ctrl+Shift+Alt+O' };

describe('validateShortcuts', () => {
  it('포맷·중복·modifier 없음 거부', () => {
    expect(validateShortcuts('Ctrl+Alt+O', 'Ctrl+Alt+Q').ok).toBe(true);
    expect(validateShortcuts('!!!', 'Ctrl+Alt+Q').ok).toBe(false);
    expect(validateShortcuts('Ctrl+Alt+O', 'Ctrl+Alt+O').ok).toBe(false);
    expect(validateShortcuts('O', 'Ctrl+Alt+Q').ok).toBe(false);
  });
});

describe('applyShortcutPlan — main 트램폴린 배선 리플리카', () => {
  it('초기 등록(previous=null): 기본값(또는 saved) 전부 신규 등록, 저장·브로드캐스트 1회, 콜백 역할 정확', () => {
    const rig = makeRig();
    const r = rig.apply();
    expect(r.ok).toBe(true);
    expect(r.bound).toEqual([DEF.toggle, DEF.quit]);
    expect(r.released).toEqual([]);
    expect([...rig.registered]).toEqual([DEF.toggle, DEF.quit]);
    expect(rig.savedWrites).toEqual([DEF]);
    rig.press(DEF.toggle as string);
    rig.press(DEF.quit as string);
    expect(rig.pressLog[0].role).toBe('toggle');
    expect(rig.pressLog[1].role).toBe('quit');
  });

  it('saved shortcuts를 로드해 초기 등록한다(기본값이 아님)', () => {
    const rig = makeRig({ saved: prev });
    const r = rig.apply();
    expect(r.ok).toBe(true);
    expect(r.bound).toEqual([prev.toggle, prev.quit]);
    expect([...rig.registered]).toEqual([prev.toggle, prev.quit]);
    expect(rig.savedWrites).toEqual([prev]);
  });

  it('같은 쌍 재적용은 OS 조작 0 no-op — 저장/브로드캐스트도 없다', () => {
    const rig = makeRig({ saved: prev });
    rig.apply();
    const regCalls = rig.registerCalls.length;
    const r = rig.apply({ toggle: prev.toggle, quit: prev.quit });
    expect(r.ok).toBe(true);
    expect(r.bound).toEqual([]);
    expect(r.released).toEqual([]);
    expect(rig.registerCalls.length).toBe(regCalls); // registerOne 호출 없음
    expect(rig.savedWrites.length).toBe(1);
    // 역할은 그대로 — 실제 콜백으로 검증
    rig.press(prev.toggle as string);
    rig.press(prev.quit as string);
    expect(rig.pressLog.map((p) => p.role)).toEqual(['toggle', 'quit']);
  });

  it('한쪽만 변경: 새 키만 등록, 유지 키는 재등록하지 않고 obsolete만 해제', () => {
    const rig = makeRig({ saved: prev });
    rig.apply();
    const regCalls = rig.registerCalls.length;
    const changed: Pair = { toggle: 'Ctrl+Alt+P', quit: prev.quit };
    const r = rig.apply({ toggle: changed.toggle });
    expect(r.ok).toBe(true);
    expect(r.bound).toEqual(['Ctrl+Alt+P']);
    expect(r.released).toEqual([prev.toggle]);
    expect(rig.registerCalls.slice(regCalls)).toEqual(['Ctrl+Alt+P']); // quit 키 재등록 시도 없음
    expect([...rig.registered]).toEqual([changed.quit, 'Ctrl+Alt+P']); // 유지키 Q + 새 P, H는 해제
    rig.press(changed.toggle as string);
    rig.press(changed.quit as string);
    rig.press(prev.toggle as string); // 해제된 키 눌림 — role 없음(무동작)
    expect(rig.pressLog[0].role).toBe('toggle');
    expect(rig.pressLog[1].role).toBe('quit');
    expect(rig.pressLog[2].role).toBeNull();
  });

  it('두 기능키 swap: OS 조작 0 — 트램폴린 역할만 교체되고 실제 콜백 방향이 바뀐다', () => {
    const rig = makeRig({ saved: prev });
    rig.apply();
    const regCalls = rig.registerCalls.length;
    const swap: Pair = { toggle: prev.quit, quit: prev.toggle };
    const r = rig.apply(swap);
    expect(r.ok).toBe(true);
    expect(r.bound).toEqual([]); // 재등록 없음
    expect(r.released).toEqual([]); // 해제도 없음(양쪽 모두 역할 유지 키)
    expect(rig.registerCalls.length).toBe(regCalls);
    expect([...rig.registered]).toEqual([prev.toggle, prev.quit]); // 같은 키 집합
    rig.press(prev.toggle as string); // 이제 quit 동작
    rig.press(prev.quit as string); // 이제 toggle 동작
    expect(rig.pressLog.map((p) => p.role)).toEqual(['quit', 'toggle']);
  });

  it('부분 실패(둘째 키 등록 false): 이전 등록·저장값 유지, 신규 잔여키만 되돌림', () => {
    const rig = makeRig({ saved: prev, failOn: [next.quit] });
    rig.apply();
    const savedCount = rig.savedWrites.length;
    const r = rig.apply(next);
    expect(r.ok).toBe(false);
    expect(r.reason).toContain(`${next.quit} 등록 실패`);
    expect(r.rolledBack).toEqual([next.toggle]); // 먼저 등록된 신규키만 되돌림
    expect([...rig.registered]).toEqual([prev.toggle, prev.quit]); // 이전 키 온전
    expect(rig.savedWrites.length).toBe(savedCount); // 저장 무변경
    // 이전 콜백(트램폴린)도 그대로 동작 — 실제 role 검증
    rig.press(prev.toggle as string);
    rig.press(prev.quit as string);
    expect(rig.pressLog.map((p) => p.role)).toEqual(['toggle', 'quit']);
    expect(rig.active()).toEqual(prev);
  });

  it('throw(포맷 문제 상황): 이전 등록 유지 + 신규 잔여키 되돌림', () => {
    const rig = makeRig({ saved: prev, throwOn: [next.quit] });
    rig.apply();
    const r = rig.apply(next);
    expect(r.ok).toBe(false);
    expect(r.reason).toContain(`${next.quit} 등록 throw`);
    expect(r.rolledBack).toEqual([next.toggle]);
    expect([...rig.registered]).toEqual([prev.toggle, prev.quit]);
    rig.press(prev.quit as string);
    expect(rig.pressLog[rig.pressLog.length - 1].role).toBe('quit');
  });

  it('실패 후 유효한 재시도는 성공하고 role map이 신규로 교체된다', () => {
    const rig = makeRig({ saved: prev, failOn: [next.quit] });
    rig.apply(); // 초기
    expect(rig.apply(next).ok).toBe(false);
    const retry = makeRig({ saved: prev });
    retry.apply();
    const r = retry.apply(next);
    expect(r.ok).toBe(true);
    expect([...retry.registered]).toEqual([next.toggle, next.quit]);
    retry.press(next.toggle as string);
    retry.press(next.quit as string);
    expect(retry.pressLog.map((p) => p.role)).toEqual(['toggle', 'quit']);
  });

  it('같은 키를 toggle/quit에 중복 지정하면 OS 조작 없이 거부(이전 상태 유지)', () => {
    const rig = makeRig({ saved: prev });
    rig.apply();
    const regCalls = rig.registerCalls.length;
    const r = rig.apply({ toggle: 'Ctrl+Alt+X', quit: 'Ctrl+Alt+X' });
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('같다');
    expect(rig.registerCalls.length).toBe(regCalls); // register 시도 없음
    expect(rig.active()).toEqual(prev);
  });
});
