// 입력 셀프테스트 기본 클릭/조합키 시나리오 (A~I).
import { expectCollected, expectOkDelta, okRouteCount, pushInputCheck, snapReceiving } from './input-selftest-support';
import { onNativeNative } from '../input/input-native-state';
import { pressClick, pressStart, pressEnd } from './input-selftest-dom';
import { lastRouteOk, lastRouteReason } from '../hoyolab/window/hoyolab-map-flags';
import { readProbe, sleep } from '../overlay/probe';
import { S } from '../../main-state';

export async function runBasicClickScenarios(): Promise<void> {
  // 1) A: 일반 클릭(무 chord) → mutation 0(루트는 정상 도착해도 chord 아니움으로 거부 기록)
  await onNativeNative(0);
  await sleep(60);
  await pressClick('click', { ctrlKey: false, shiftKey: false, button: 0, buttons: 1 });
  await expectOkDelta(0, 'ordinaryClickNoMutation');
  await expectCollected(false, false, 'ordinaryClickNoMutation.store');

  // 2) B: Alt-only 클릭 → mutation 0 (게임 통과)
  await onNativeNative(4);
  await sleep(60);
  await pressClick('click', { ctrlKey: false, shiftKey: false, button: 0, buttons: 1 });
  await expectOkDelta(0, 'altClickNoMutation');

  // 3) C: Meta-only 클릭 → mutation 0
  await onNativeNative(8);
  await sleep(60);
  await pressClick('click', { ctrlKey: false, shiftKey: false, button: 0, buttons: 1 });
  await expectOkDelta(0, 'metaClickNoMutation');
  await onNativeNative(0); await sleep(60);

  // Alt+Shift passes through without claiming a marker.
  await onNativeNative(6); await sleep(60);
  await pressClick('click', { ctrlKey: false, shiftKey: true, altKey: true, button: 0, buttons: 1 });
  await expectOkDelta(0, 'altShiftNoMutation');
  await onNativeNative(0); await sleep(60);

  // 4) D: chord 수신 전환: fake cursor를 첫 hit rect로 두고 chord(Ctrl+Shift)만으로 수신 true
  await onNativeNative(3);
  await sleep(200);
  snapReceiving('chord on over target');
  pushInputCheck('chordAcquiresReceiving', S.receiving === true, `receiving=${S.receiving}`);

  // 5) E: Ctrl+Shift + 물리 좌클릭(DOM contextmenu fallback) → collected 토글 1회
  const okBeforeE = okRouteCount();
  await onNativeNative(19); // chord + 좌 버튼 down (native sample 16|3=19)
  await sleep(30);
  await pressClick('contextmenu', { ctrlKey: true, shiftKey: true, altKey: false, button: 2, buttons: 1 });
  await sleep(150);
  await expectCollected(true, false, 'leftContextmenuFallbackContextmenu→collected(mutated=1)');
  pushInputCheck('leftContextmenuFallbackContextmutteRoute', okRouteCount() - okBeforeE === 1, `mutation +${okRouteCount() - okBeforeE}(expected +1)`);
  // F: 우클릭(contextmenu) → favorite 토글 1회
  const okBeforeF = okRouteCount();
  await onNativeNative(35); // chord(3) + 우 버튼(32) down
  await sleep(30);
  await pressClick('contextmenu', { ctrlKey: true, shiftKey: true, altKey: false, button: 2, buttons: 2 });
  await sleep(150);
  await expectCollected(true, true, 'rightClickFavorite(mutated=1)');
  pushInputCheck('rightClickFavorite', okRouteCount() - okBeforeF === 1, `mutation +${okRouteCount() - okBeforeF}(expected +1)`);
  await onNativeNative(3); // 우 버튼 release — chord가 유지되는 동안 수신 유지
  await sleep(120); snapReceiving('right released (chord armed)');
  pushInputCheck('rightReleaseKeepsArmedChordReceiving', S.receiving === true, `receiving=${S.receiving}`);

  // G: 빠른 독립 좌클릭 2회 → 2 mutations(collected true→false)
  const okBeforeG = okRouteCount();
  await onNativeNative(19); await sleep(20); await pressClick('click', { ctrlKey: true, shiftKey: true, altKey: false, button: 0, buttons: 1 });
  await onNativeNative(3); await sleep(20);
  await onNativeNative(19); await sleep(20); await pressClick('click', { ctrlKey: true, shiftKey: true, altKey: false, button: 0, buttons: 1 });
  await onNativeNative(3); await sleep(150);
  pushInputCheck('quickIndependentTwoClicks', okRouteCount() - okBeforeG === 2, `mutation +${okRouteCount() - okBeforeG}(expected +2, 서로 다른 press 각 1)`);
  // G 이전 상태: E에서 collected=true, F에서 favorite=true → G 두 토글(collected→false→true) 결과 true
  await expectCollected(true, true, 'quickIndependentClicks.collectedTwoToggles');

  // H: chord 유지 상태에서 blank(마커가 아닌 영역) 클릭은 실제 DOM 루트(#root)에 dispatch —
  //    히트 타깃이 아니므로 핸들러 없음 → routeLog ·mutation 0
  await onNativeNative(19); // chord + 좌버튼
  await sleep(80);
  const dispatched = await pressClick('click', { ctrlKey: true, shiftKey: true, altKey: false, button: 0, buttons: 1 }, '#root');
  await sleep(150);
  await expectOkDelta(0, 'blankRootClickNoRoute');
  pushInputCheck('blankRootDispatched', Boolean(dispatched), `dispatched=${dispatched}(#root에 핸들러 없음)`);
  await onNativeNative(0);
  await sleep(80);

  // I: 게임/앱 제스처 보호: 수신이 성립된 상태에서 우버튼 down → chord가 끊겨도 수신 유지, release 시 해제(짝 맞게)
  await onNativeNative(3); // chord armed, 커서는 target 위 → 수신 true
  await sleep(120); snapReceiving('armed before press');
  const armedBefore = S.receiving;
  await onNativeNative(35); await sleep(60); snapReceiving('right down/app gesture');
  const midReceiving = S.receiving;
  await onNativeNative(36); // chord 해제+우버튼 눌린 상태(앱 시작 press는 release까지 수신 유지)
  await sleep(60); snapReceiving('chord broken mid-drag');
  pushInputCheck('appGestureKeepsReceivingWithBtn', armedBefore === true && midReceiving === true && S.receiving === true, `before=${armedBefore} mid=${midReceiving} after-chord-break=${S.receiving}`);
  await onNativeNative(0); // release
  await sleep(120); snapReceiving('release');
  pushInputCheck('releasePairsReceivingOff', S.receiving === false, `receiving=${S.receiving}`);
}

async function runGameDragMidChordScenario(): Promise<void> {
  // K: 일반(게임) 클릭으로 시작한 press에 중간 chord 추가 → 앱 조작으로 재사용 불가(review 1).
  //    상태 16(무 chord 좌 down) → mousedown → 19(chord 추가, 버튼 유지) → click(claim 시점 chord 존재).
  //    시작 시점 수신 소유권이 없으므로 거부되어야 하고, 게임 drag 동안 수신도 채택되지 않는다.
  await onNativeNative(0); await sleep(60); // 수신 해제
  await onNativeNative(16); // 게임 좌 down
  await sleep(30);
  const dragReceiving = S.receiving;
  const pressK = await pressStart(); // press 기록(DOM down)
  await onNativeNative(19); // press 중간에 chord 추가
  await sleep(60); snapReceiving('game drag with mid chord');
  const midChordReceiving = S.receiving;
  await pressEnd('click', { ctrlKey: true, shiftKey: true, altKey: false, button: 0, buttons: 1 });
  await sleep(150);
  const kReason = lastRouteReason();
  const kRejected = Boolean(pressK) && S.inputRouteLog.length > 0 && !lastRouteOk() && (kReason?.includes('시작하지 않음') ?? false);
  pushInputCheck('plainDownMidChordNotClaimable', kRejected, `press=${pressK} route=${lastRouteOk()} reason=${kReason}`);
  pushInputCheck('gameDragDoesNotAdoptReceiving', dragReceiving === false && midChordReceiving === false, `drag 시작 수신=${dragReceiving} chord 추가 후 수신=${midChordReceiving}(게임 drag는 수신 채택 아님)`);
  await onNativeNative(0); await sleep(80); // release
}

function routeLogCountIs(expected: number): boolean {
  return S.inputRouteLog.length === expected;
}

function p2ClaimSucceeded(afterP1Count: number, okBeforeP2: number, collectedBefore: boolean | undefined, collectedAfter: boolean | undefined): boolean {
  if (!lastRouteOk()) return false;
  if (collectedAfter === collectedBefore) return false;
  if (collectedAfter !== false) return false;
  if (okRouteCount() - okBeforeP2 !== 1) return false;
  return routeLogCountIs(afterP1Count + 1);
}

function duplicateClickRejected(): boolean {
  if (lastRouteOk()) return false;
  const reason = lastRouteReason();
  return reason?.includes('같은 press') ?? false;
}

function duplicateRouteStateMatches(afterP1Count: number, okBeforeP2: number): boolean {
  return routeLogCountIs(afterP1Count + 2) && okRouteCount() - okBeforeP2 === 1;
}

function duplicateScenarioPassed(afterP1Ok: boolean, okP2: boolean, dupClick: boolean, afterP1Count: number, okBeforeP2: number): boolean {
  if (!afterP1Ok || !okP2 || !dupClick) return false;
  if (!duplicateClickRejected()) return false;
  return duplicateRouteStateMatches(afterP1Count, okBeforeP2);
}

async function runDuplicateEventScenario(): Promise<void> {
  // L: 마지막 gesture 중복 이벤트가 더 오래된 미청구 gesture를 소비하지 않는다(review 3).
  //    1) 무 chord press P1 → 클릭(chord 없음) 거부  2) chord를 먼저 arm한 뒤 press P2 → collected 1회
  //    3) P2의 중복 click(새 mousedown 없이) → '같은 press' 거부, mutation 증가 없음.
  await onNativeNative(16); await sleep(30);
  await pressStart(); // P1 (무 chord)
  await onNativeNative(0); await sleep(30);
  await pressEnd('click', { ctrlKey: false, shiftKey: false, button: 0, buttons: 1 }); // chord 없어 거부
  await sleep(120);
  const afterP1 = { count: S.inputRouteLog.length, ok: !lastRouteOk(), reason: lastRouteReason() };
  await onNativeNative(3); await sleep(100); // chord arm(수신 성립) — L의 P2도 정상 앱 제스처
  const okBeforeP2 = okRouteCount();
  const collectedBeforeP2 = (await readProbe())?.markerAtFirstDom?.collected;
  await onNativeNative(19); await sleep(30);
  await pressClick('click', { ctrlKey: true, shiftKey: true, altKey: false, button: 0, buttons: 1 }); // P2 → 정상 claim(토글)
  await sleep(150);
  const collectedAfterP2 = (await readProbe())?.markerAtFirstDom?.collected;
  const okP2 = p2ClaimSucceeded(afterP1.count, okBeforeP2, collectedBeforeP2, collectedAfterP2);
  const dupClick = await pressEnd('click', { ctrlKey: true, shiftKey: true, altKey: false, button: 0, buttons: 1 }); // P2 중복(새 mousedown 없음)
  await sleep(150);
  const lOk = duplicateScenarioPassed(afterP1.ok, okP2, Boolean(dupClick), afterP1.count, okBeforeP2);
  pushInputCheck('duplicateEventDoesNotConsumeOlderGesture', lOk, `P1거부(${afterP1.reason}) P2정상=${okP2} 중복거부=${lastRouteReason()} mutation=${okRouteCount() - okBeforeP2}(기대 +1)`);
  await onNativeNative(0); await sleep(80);
}

async function runStaleHelperScenario(): Promise<void> {
  // M: helper stale while down(review 2): press 중 심박 공백이 생기면 route가 거부하고,
  //    이후 새 press는 정상 claim된다(무효화 후 회복).
  await onNativeNative(3); await sleep(120); // arm(receiving on)
  await onNativeNative(19); await sleep(30);
  const pressM = await pressStart(); // owned press 시작
  await sleep(430); // 심박 공백(>350ms) — updateInput 무효화
  await pressEnd('click', { ctrlKey: true, shiftKey: true, altKey: false, button: 0, buttons: 1 });
  await sleep(150);
  const staleRejected = !lastRouteOk() && (lastRouteReason()?.includes('helper 만료') ?? false);
  pushInputCheck('helperStaleWhileDownRejectsRoute', Boolean(pressM) && staleRejected, `press=${pressM} reason=${lastRouteReason()}`);
  await onNativeNative(3); await sleep(120); // release + 심박 회복
  await onNativeNative(19); await sleep(30);
  await pressClick('click', { ctrlKey: true, shiftKey: true, altKey: false, button: 0, buttons: 1 }); // 새 press → 정상
  await sleep(150);
  const recovered = Boolean(lastRouteOk());
  pushInputCheck('recoversAfterHelperStaleWithFreshPress', recovered, `route=${lastRouteOk()} reason=${lastRouteReason()}(새 press는 무효화 이전 제스처와 무관)`);
  await onNativeNative(0); await sleep(80);
}

export async function runGestureOwnershipScenarios(): Promise<void> {
  // ==================== STEP02A 검토 보완 시나리오 ====================
  await runGameDragMidChordScenario();
  await runDuplicateEventScenario();
  await runStaleHelperScenario();
}
