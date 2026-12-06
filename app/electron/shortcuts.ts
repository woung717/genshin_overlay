// 단축키 교체의 순수 계획 로직(electron 무관, 단위 테스트 가능).
//
// [모델] OS(globalShortcut)는 accelerator 단위로 등록되고, 같은 accelerator 재등록은 실패(false)다.
// 따라서 계획은 '등록된 accelerator 집합'과 '각 accelerator의 역할(toggle|quit)'을 분리해 다룬다.
//
// - 기존(이전 확정) 매핑에 이미 있던 accelerator는 절대 재등록하지 않는다:
//   같은 쌍 재적용은 OS 조작 0(no-op), 역할만 바뀌는 swap/한쪽 변경도 OS 조작 0 —
//   main이 accelerator별 stable 트램폴린 콜백(눌리는 시점에 현재 역할맵을 참조)으로 등록하므로
//   역할 교체는 맵 갱신만으로 안전하다.
// - 새로 필요한 accelerator만 먼저 등록해 모두 성공해야 확정한다.
//   부분 성공이면 이번 호출에서 등록한 키만 되돌리고(unregisterOne) 즉시 실패 반환 —
//   이전 등록/저장값은 전혀 건드리지 않는다(unregisterAll·복구재등록 금지).
// - 실패 확정 롤백 후에도 이전 키는 살아 있으므로 '가짜 active 기록'이 생길 여지가 없다.
export interface ShortcutPlanResult {
  ok: boolean;
  /** 확정된 역할 매핑(성공 시에만). */
  applied?: { toggle: string; quit: string };
  /** 성공 후 해제해야 하는 accelerator(역할에서 완전히 빠진 것만 — main이 실제 해제). */
  released: string[];
  /** 이번 호출에서 실제로 OS에 새로 등록한 accelerator(로그/검증용). */
  bound: string[];
  /** 실패 시: 이번 호출에 등록했다가 되돌린 accelerator(이전 등록은 유지됐다). */
  rolledBack?: string[];
  reason?: string;
}

export interface ShortcutRegisterDeps {
  /** 개별 accelerator 등록: 이미 등록돼 있으면 false, 포맷 문제는 throw. */
  registerOne(accelerator: string): boolean;
  /** 개별 해제(실패 무시). */
  unregisterOne(accelerator: string): void;
}

export const SHORTCUT_ACCELERATOR_RE = /^[\w+]+$/;

/** 포맷 검증: 'Ctrl+Shift+O' 같은 조합만. 같은 키 중복 금지. */
export function validateShortcuts(toggle: string, quit: string): { ok: true } | { ok: false; reason: string } {
  if (!SHORTCUT_ACCELERATOR_RE.test(toggle)) return { ok: false, reason: `toggle 포맷 오류(${toggle})` };
  if (!SHORTCUT_ACCELERATOR_RE.test(quit)) return { ok: false, reason: `quit 포맷 오류(${quit})` };
  if (!toggle.includes('+') || !quit.includes('+')) return { ok: false, reason: '단축키는 최소 1개 modifier+키 조합이어야 한다' };
  if (toggle === quit) return { ok: false, reason: 'toggle과 quit 단축키가 같다' };
  return { ok: true };
}

function failPlan(deps: ShortcutRegisterDeps, bound: string[], reason: string): ShortcutPlanResult {
  // 기존 등록/저장값은 유지 — 이번에 새로 등록한 잔여키만 되돌린다.
  for (const acc of bound) {
    try { deps.unregisterOne(acc); } catch { /* noop */ }
  }
  return { ok: false, released: [], bound: [], rolledBack: [...bound], reason };
}

/**
 * 원자적 교체 계획. previous는 '이전에 실제로 등록돼 확정된 매핑'(바인딩 전이면 null).
 * deps.registerOne은 실제 globalShortcut.register의 false/throw 동작을 위임받는다.
 */
export function applyShortcutPlan(
  deps: ShortcutRegisterDeps,
  next: { toggle: string; quit: string },
  previous: { toggle: string; quit: string } | null,
): ShortcutPlanResult {
  const invalid = validateShortcuts(next.toggle, next.quit);
  if (!invalid.ok) return { ok: false, released: [], bound: [], reason: invalid.reason };

  const prevMap = new Map<string, 'toggle' | 'quit'>();
  if (previous) {
    prevMap.set(previous.toggle, 'toggle');
    prevMap.set(previous.quit, 'quit');
  }
  const nextMap = new Map<string, 'toggle' | 'quit'>([
    [next.toggle, 'toggle'],
    [next.quit, 'quit'],
  ]);

  // 같은 accelerator+역할 조합의 재적용은 OS 조작 없이 확정(no-op).
  if (previous !== null && previous.toggle === next.toggle && previous.quit === next.quit) {
    return { ok: true, applied: next, released: [], bound: [] };
  }

  // 새로 필요한 accelerator만 등록한다. 이전에 등록된 키(역할이 바뀌더라도)는 건드리지 않는다 —
  // 트램폴린 콜백이 눌리는 시점의 역할맵을 참조하므로 swap·한쪽 변경도 재등록이 필요 없다.
  const bound: string[] = [];
  for (const [acc] of nextMap) {
    if (prevMap.has(acc)) continue; // 이미 바인딩됨(동일 역할 또는 역할 전환) — OS 재등록 불필요·금지
    let ok: boolean;
    try {
      ok = deps.registerOne(acc) === true;
    } catch (e) {
      return failPlan(deps, bound, `${acc} 등록 throw(${String(e)})`);
    }
    if (!ok) return failPlan(deps, bound, `${acc} 등록 실패`);
    bound.push(acc);
  }

  // 전체 성공: 이번에 등록한 키 확정. 해제는 '역할에서 완전히 빠진 accelerator'만(역할 전환 키는 유지).
  const released: string[] = [];
  for (const acc of prevMap.keys()) {
    if (!nextMap.has(acc)) released.push(acc);
  }
  return { ok: true, applied: next, released, bound };
}
