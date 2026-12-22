// 전역 단축키 등록/교체와 클릭 조합키 변경.
import { app, globalShortcut } from 'electron';
import { log } from '../../data/db';
import { parseClickChord, clickChordLabel } from '../../input/click-chord';
import { applyShortcutPlan } from '../../input/shortcuts';
import { broadcastInputState, updateInput } from '../overlay/overlay-input';
import { hideOverlay, showOverlay } from '../overlay/overlay-visibility';
import { publishCaptureDiagnostics } from '../overlay/capture-diagnostics';
import { isShortcutSettings } from '../../data/persist/persist-base';
import { S } from '../../main-state';

/** 앱 시작 시 저장된 단축키(또는 기본값)를 등록한다.(previous=null — 전부 신규 등록 경로) */
export function registerShortcuts(): void {
  const saved = S.persist.getSettingValidated<{ toggle?: string; quit?: string }>('shortcuts.global', {}, isShortcutSettings);
  const res = applyShortcuts({
    toggle: saved?.toggle ?? S.shortcutDefaults.toggle,
    quit: saved?.quit ?? S.shortcutDefaults.quit,
  });
  if (!res.ok) log(S.db, 'warn', 'shortcut', `단축키 초기 등록 문제: ${res.reason ?? ''}`);
  else if (res.shortcuts) log(S.db, 'info', 'shortcut', `전역 단축키 등록: ${res.shortcuts.toggle} / ${res.shortcuts.quit}`);
}

/** 요청된 클릭 조합키 문자열을 파싱한다(없으면 null). */
function requestedShortcutChord(next?: { clickChord?: string }) {
  return typeof next?.clickChord === 'string' && next.clickChord.trim() ? parseClickChord(next.clickChord) : null;
}

function shortcutRegistrationDeps() {
  return {
    registerOne: (accelerator: string): boolean => {
      try {
        if (S.fixtureMode) return true;
        return globalShortcut.register(accelerator, shortcutPressFor(accelerator)) === true;
      } catch {
        return false;
      }
    },
    unregisterOne: (accelerator: string): void => {
      try { if (!S.fixtureMode) globalShortcut.unregister(accelerator); } catch { /* noop */ }
      S.roleByAccelerator.delete(accelerator);
    },
  };
}

function resolveWantedShortcuts(next: { toggle?: string; quit?: string } | undefined): { toggle: string; quit: string } {
  const previous = S.registeredShortcuts;
  const saved = S.persist.getSettingValidated<{ toggle?: string; quit?: string }>('shortcuts.global', {}, isShortcutSettings);
  const toggle = typeof next?.toggle === 'string' && next.toggle.trim() ? next.toggle.trim() : (previous?.toggle ?? saved.toggle ?? S.shortcutDefaults.toggle);
  const quit = typeof next?.quit === 'string' && next.quit.trim() ? next.quit.trim() : (previous?.quit ?? saved.quit ?? S.shortcutDefaults.quit);
  return { toggle, quit };
}

function releaseObsoleteShortcuts(released: string[], deps: ReturnType<typeof shortcutRegistrationDeps>): void {
  // obsolete(역할에서 완전히 빠진) 키만 해제한다 — 유지/역할 전환 키는 그대로 둔다.
  for (const accelerator of released) deps.unregisterOne(accelerator);
}

/**
 * 단축키 설정 모달이 열려 있는 동안 전역 단축키를 잠시 해제한다.
 * OS 전역 단축키가 키 입력을 가로채 모달에서 현재 등록된 조합을 캡처하지 못하는 것을 막는다.
 */
export function setShortcutsCaptureMode(active: boolean): void {
  if (S.shortcutsCaptureSuspended === active) return;
  S.shortcutsCaptureSuspended = active;
  const deps = shortcutRegistrationDeps();
  if (active) {
    const current = S.registeredShortcuts;
    if (current) {
      deps.unregisterOne(current.toggle);
      deps.unregisterOne(current.quit);
    }
    S.roleByAccelerator.clear();
    return;
  }
  const current = S.registeredShortcuts;
  if (!current) return;
  const plan = applyShortcutPlan(deps, current, null);
  if (!plan.ok) {
    log(S.db, 'warn', 'shortcut', `단축키 재등록 실패: ${plan.reason ?? ''}`);
    return;
  }
  S.roleByAccelerator.clear();
  S.roleByAccelerator.set(current.toggle, 'toggle');
  S.roleByAccelerator.set(current.quit, 'quit');
}

function applyShortcutChordChange(nextChordMask: number): void {
  if (nextChordMask === S.overlayChordMask) return;
  S.overlayChordMask = nextChordMask;
  S.persist.setSetting('input.click_chord', clickChordLabel(S.overlayChordMask));
  S.gestureTracker.invalidate('클릭 조합키 변경');
  updateInput();
  broadcastInputState(true);
  log(S.db, 'info', 'input', `클릭 조합키 변경: ${clickChordLabel(S.overlayChordMask)}`);
}

/**
 * 단축키 교체(원자적): 새로 필요한 accelerator만 먼저 등록해 모두 성공해야 확정·저장한다.
 * 이전에 등록된 키는 절대 재등록하지 않고(unregisterAll·probe 등록 금지), 역할만 바뀌는
 * swap/한쪽 변경은 트램폴린 역할맵 갱신으로 처리한다. 실패/throw 시 이전 등록과 저장값을
 * 그대로 유지한다(이번 호출에 새로 등록한 잔여키만 plan이 되돌린다).
 */
export function applyShortcuts(next?: { toggle?: string; quit?: string; clickChord?: string }): { ok: boolean; shortcuts?: { toggle: string; quit: string }; clickChord?: string; reason?: string; released?: string[] } {
  // 모달 캡처 중 저장 요청이 오면 기존 전역 단축키를 먼저 복원한 뒤 원자적으로 교체한다.
  if (S.shortcutsCaptureSuspended) setShortcutsCaptureMode(false);
  // 조합키를 먼저 검증한다. 잘못된 값이면 단축키 등록도 건드리지 않는다(부분 적용 금지).
  const requestedChord = requestedShortcutChord(next);
  if (requestedChord && !requestedChord.ok) {
    return { ok: false, ...(S.registeredShortcuts ? { shortcuts: { ...S.registeredShortcuts } } : {}), clickChord: clickChordLabel(S.overlayChordMask), reason: requestedChord.reason };
  }
  const nextChordMask = requestedChord ? requestedChord.mask : S.overlayChordMask;
  const previous = S.registeredShortcuts;
  const wanted = resolveWantedShortcuts(next);
  const deps = shortcutRegistrationDeps();
  const plan = applyShortcutPlan(deps, wanted, previous);
  if (!plan.ok || !plan.applied) {
    // 실패: 기존 등록/저장값 유지(plan이 이번 호출의 잔여 신규키만 되돌렸다). active도 그대로.
    const reason = plan.ok ? 'shortcut-plan-missing' : plan.reason;
    log(S.db, 'warn', 'shortcut', `단축키 교체 실패: ${reason ?? ''} — 기존 ${previous ? `${previous.toggle}/${previous.quit}` : '활성 바인딩 없음'} 유지`);
    return { ok: false, ...(previous ? { shortcuts: { ...previous } } : {}), reason };
  }
  const applied = plan.applied;
  releaseObsoleteShortcuts(plan.released, deps);
  // 역할맵 교체(트램폴린이 이 맵을 참조 — swap/한쪽 변경은 여기서만 일어난다).
  S.roleByAccelerator.clear();
  S.roleByAccelerator.set(applied.toggle, 'toggle');
  S.roleByAccelerator.set(applied.quit, 'quit');
  const isNoOp = previous !== null && previous.toggle === applied.toggle && previous.quit === applied.quit;
  S.registeredShortcuts = { ...applied };
  if (!isNoOp) {
    S.persist.setSetting('shortcuts.global', { ...applied });
  }
  applyShortcutChordChange(nextChordMask);
  return { ok: true, shortcuts: { ...applied }, clickChord: clickChordLabel(S.overlayChordMask), released: plan.released };
}

/** accelerator별 stable 트램폴린: 등록은 한 번, 동작은 현재 역할맵이 결정한다. */
export function shortcutPressFor(accelerator: string): () => void {
  return (): void => {
    const role = S.roleByAccelerator.get(accelerator);
    log(S.db, 'info', 'shortcut', `전역 단축키 실행: ${accelerator} → ${role ?? '역할 없음'} (overlayVisible=${S.overlayVisible})`);
    if (role === 'quit') {
      app.quit();
      return;
    }
    if (role === 'toggle') {
      if (S.overlayVisible) {
        S.overlayUserHidden = true;
        hideOverlay();
      } else {
        S.overlayUserHidden = false;
        showOverlay();
      }
      publishCaptureDiagnostics();
    }
  };
}

