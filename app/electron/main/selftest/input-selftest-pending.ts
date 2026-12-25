// 입력 셀프테스트 DOM-first pending correlation 시나리오 (S1~S5).
import { okRouteCount, pushInputCheck } from './input-selftest-support';
import { onNativeNative } from '../input/input-native-state';
import { pressStart, pressEnd } from './input-selftest-dom';
import { lastRouteOk, lastRouteReason } from '../hoyolab/window/hoyolab-map-flags';
import { readProbe, sleep } from '../overlay/probe';
import { S } from '../../main-state';

async function runPendingDomFirstScenario(): Promise<void> {
  // S1: DOM-first → pending 접수 → 물리 down sample 도착 시 해석 1 mutation.
  const okBeforeS1 = okRouteCount();
  const collectedBeforeS1 = (await readProbe())?.markerAtFirstDom?.collected;
  await onNativeNative(3); await sleep(100); // arm(수신 성립)
  const pressS1 = await pressStart(); // DOM mousedown 먼저(물리 down sample 없음)
  await sleep(20);
  await pressEnd('click', { ctrlKey: true, shiftKey: true, altKey: false, button: 0, buttons: 1 }); // claim 접수 → pending
  await sleep(60);
  const pendingRegistered = S.gestureTracker.pendingCount > 0;
  await onNativeNative(19); await sleep(220); // 물리 down sample이 뒤늦게 도착 → pending 해석
  const collectedAfterS1 = (await readProbe())?.markerAtFirstDom?.collected;
  const s1Ok = okRouteCount() - okBeforeS1 === 1 && pressS1 !== null && pendingRegistered && collectedAfterS1 !== collectedBeforeS1;
  pushInputCheck('domFirstPendingResolvesOnNativeEdge', s1Ok, `press=${pressS1} pending접수=${pendingRegistered} mutation=${okRouteCount() - okBeforeS1}(기대+1) collected ${collectedBeforeS1}→${collectedAfterS1}`);
  await onNativeNative(3); await sleep(40); // release
}

async function runPendingExpiryScenario(): Promise<void> {
  // S2: 기한 만료 폐기: 물리 sample 없는 pending은 상한(150ms) 안에서 폐기되고,
  //     뒤늦은 sample(다른 물리 press)이 그 버튼을 살리지 못한다.
  await onNativeNative(3); await sleep(90);
  const okBeforeS2 = okRouteCount();
  const collectedBeforeS2 = (await readProbe())?.markerAtFirstDom?.collected;
  const pressS2 = await pressStart();
  await sleep(20);
  await pressEnd('click', { ctrlKey: true, shiftKey: true, altKey: false, button: 0, buttons: 1 }); // pending 접수
  await sleep(430); // 기한 경과 — updateInput sweep 폐기
  await onNativeNative(19); await sleep(90); // 늦게 도착한 무관 sample(폐기된 press 재살리기 없음)
  const d2 = pressS2 === null ? null : S.gestureTracker.decisionFor(pressS2);
  const s2Ok = okRouteCount() - okBeforeS2 === 0 && (d2?.reason?.includes('press 폐기') ?? false) && collectedBeforeS2 === (await readProbe())?.markerAtFirstDom?.collected;
  pushInputCheck('domFirstPendingExpiresWithoutEdge', s2Ok, `press=${pressS2} mutation=${okRouteCount() - okBeforeS2}(기대0) reason=${d2?.reason}`);
  await onNativeNative(0); await sleep(80);
}

async function runPendingTwoPressesScenario(): Promise<void> {
  // S3: DOM-first 빠른 독립 2클릭 — 각 press가 개별 pending으로 접수되고 각자 물리 sample로 해석되어 2 mutation.
  const okBeforeS3 = okRouteCount();
  await onNativeNative(3); await sleep(90); // arm
  const pressA = await pressStart(); // press1 DOM-first
  await sleep(20);
  await pressEnd('click', { ctrlKey: true, shiftKey: true, altKey: false, button: 0, buttons: 1 }); // pending1
  await onNativeNative(19); await sleep(70); // 물리 down → 해석1
  await onNativeNative(3); await sleep(30); // release
  const pressB = await pressStart(); // press2 DOM-first
  await sleep(20);
  await pressEnd('click', { ctrlKey: true, shiftKey: true, altKey: false, button: 0, buttons: 1 }); // pending2
  await onNativeNative(19); await sleep(200); // 물리 down → 해석2
  const s3Ok = okRouteCount() - okBeforeS3 === 2 && pressA !== null && pressB !== null && (S.gestureTracker.decisionFor(pressB)?.ok ?? false);
  pushInputCheck('domFirstQuickTwoIndependentPresses', s3Ok, `presses=${pressA},${pressB} mutation=${okRouteCount() - okBeforeS3}(기대+2, 별도 press 각 1 해석)`);
  await onNativeNative(0); await sleep(80);
}

async function runPendingDuplicateScenario(): Promise<void> {
  // S4: DOM-first 중복 이벤트 — 이미 해석된 press의 재도착 click은 '같은 press 중복' 거부, mutation 없음.
  const okBeforeS4 = okRouteCount();
  await onNativeNative(3); await sleep(90); // chord arm(원래 press와 동일 조건 유지)
  const dupB = await pressEnd('click', { ctrlKey: true, shiftKey: true, altKey: false, button: 0, buttons: 1 });
  await sleep(120);
  await onNativeNative(0); await sleep(40);
  const s4Ok = Boolean(dupB) && !lastRouteOk() && (lastRouteReason()?.includes('같은 press 중복') ?? false) && okRouteCount() - okBeforeS4 === 0;
  pushInputCheck('domFirstDuplicatePressRejected', s4Ok, `dup=${dupB} reason=${lastRouteReason()} mutation=${okRouteCount() - okBeforeS4}(기대0)`);
  await onNativeNative(0); await sleep(60);
}

async function runPendingSimultaneousScenario(): Promise<void> {
  // S5: 양버튼 혼합(동시) — 하나의 물리 sample에 좌+우 edge가 같이 시작하면 coupling 애매 → fail closed
  //     (right를 left로 바꿔 절대 처리하지 않는다). 순차 다중버튼의 유일 결합은 단위 테스트에서 검증.
  const okBeforeS5 = okRouteCount();
  const favBeforeS5 = (await readProbe())?.markerAtFirstDom?.favorite;
  await onNativeNative(3); await sleep(90);
  const pressS5 = await pressStart(); // DOM mousedown(좌/우 식별은 물리 sample 담당)
  await sleep(20);
  await pressEnd('contextmenu', { ctrlKey: true, shiftKey: true, altKey: false, button: 2, buttons: 3 });
  await sleep(40);
  await onNativeNative(51); await sleep(200); // chord+좌+우 동시 down(단일 sample, edge 2개)
  const favAfterS5 = (await readProbe())?.markerAtFirstDom?.favorite;
  const s5Ok = okRouteCount() - okBeforeS5 === 0 && favAfterS5 === favBeforeS5;
  pushInputCheck('simultaneousEdgesFailClosed', s5Ok, `press=${pressS5} mutation=${okRouteCount() - okBeforeS5}(기대0, coupling 애매 fail closed) favorite ${favBeforeS5}→${favAfterS5}`);
  await onNativeNative(0); await sleep(80);
}

async function runPendingRightClickFavoriteScenario(): Promise<void> {
  // S6: DOM-first 우클릭(contextmenu) pending → 물리 우 down sample 도착 시 favorite 토글.
  //     두 번 토글해 원래 즐겨찾기 상태로 복원한다.
  const okBeforeS6 = okRouteCount();
  const favBeforeS6 = (await readProbe())?.markerAtFirstDom?.favorite;
  const pressIds: number[] = [];
  let pendingRegistered = true;
  for (let i = 0; i < 2; i += 1) {
    await onNativeNative(3); await sleep(90);
    const pressS6 = await pressStart();
    if (pressS6 !== null) pressIds.push(pressS6);
    await sleep(20);
    await pressEnd('contextmenu', { ctrlKey: true, shiftKey: true, altKey: false, button: 2, buttons: 2 });
    await sleep(40);
    pendingRegistered = pendingRegistered && S.gestureTracker.pendingCount > 0;
    await onNativeNative(35); await sleep(180); // chord(3) + 물리 우 버튼(32) down
    await onNativeNative(3); await sleep(60); // 우 버튼 release
  }
  const favAfterS6 = (await readProbe())?.markerAtFirstDom?.favorite;
  const favoriteDecisions = pressIds.length === 2
    && pressIds.every((id) => {
      const d = S.gestureTracker.decisionFor(id);
      return d?.ok === true && d.kind === 'favorite';
    });
  const s6Ok = okRouteCount() - okBeforeS6 === 2 && pendingRegistered && favoriteDecisions && favAfterS6 === favBeforeS6;
  pushInputCheck('domFirstRightClickPendingTogglesFavorite', s6Ok, `presses=${pressIds.join(',')} mutation=${okRouteCount() - okBeforeS6}(기대+2) pending접수=${pendingRegistered} favorite결정=${favoriteDecisions} favorite ${favBeforeS6}→${favAfterS6}`);
  await onNativeNative(0); await sleep(80);
}

export async function runPendingCorrelationScenarios(): Promise<void> {
  // ==================== 순서 역전(pending correlation) 시나리오: 실제 renderer IPC + fake native 스케줄 ====================
  // 실제 helper는 polling+pipe라 DOM mousedown/contextmenu IPC가 물리 down sample보다 먼저 도착할 수 있다.
  // 임의 sleep으로 DOM을 항상 native 뒤에 두면 이 경로를 검증할 수 없으므로, 여기서는 의도적으로
  // DOM press를 먼저 보내고 물리 sample을 뒤늦게(또는 안 보내고) 공급한다.
  await runPendingDomFirstScenario();
  await runPendingExpiryScenario();
  await runPendingTwoPressesScenario();
  await runPendingDuplicateScenario();
  await runPendingSimultaneousScenario();
  await runPendingRightClickFavoriteScenario();
}

