// 입력 셀프테스트 패널 설정 탭/슬라이더/복구 기대값 시나리오 (P5~P6, 최종).
import fs from 'node:fs';
import path from 'node:path';
import { reportError } from '../../support/errorhandler';
import { readProbe, sleep } from '../overlay/probe';
import { panelPress, onNativeNative, finishInputSelftest } from '../input/input-native-state';
import { pushInputCheck, readOverlayScript, readStateGet, okRouteCount } from './input-selftest-support';
import { lastRouteOk, lastRouteReason } from '../hoyolab/window/hoyolab-map-flags';
import type { Probe } from '../../main-types';
import { S } from '../../main-state';
import { isBooleanSetting, isPanelSettingsPartial, type PartialPanelSettings } from '../../data/persist/persist-base';

const TAB_SETTINGS_SELECTOR = '[data-press-action="panel:tab"][data-tab="settings"]';
const TAB_MARKERS_SELECTOR = '[data-press-action="panel:tab"][data-tab="markers"]';

interface PanelSettingsState { opacity: number; markerSize: number; hideCollected: boolean }
type StateWithPanel = { panel?: PanelSettingsState; counts?: { total: number; collected: number } | null; collapsed?: boolean };

async function runOpenSettingsScenario(): Promise<void> {
  // P5: 설정 창 열기(press route) — 먼저 설정 탭(panel:tab 액션)으로 전환한 뒤, control 창을 숨기고 열어 표시를 확인한다.
  //     long gap(이전 native sample >350ms) 직후의 첫 sample은 무소유로 시작하므로 panelPress의 chord 워밍업(3→19)을 쓴다.
  const tabOpen = await panelPress('click', TAB_SETTINGS_SELECTOR);
  await sleep(350);
  const probeTab = await readProbe();
  S.mainWin?.hide();
  await sleep(150);
  const okOpen = await panelPress('click', '[data-press-action="app:open_settings"]');
  await sleep(300);
  const shown = Boolean(S.mainWin && !S.mainWin.isDestroyed() && S.mainWin.isVisible());
  pushInputCheck('panelOpenSettingsByPressRoute', Boolean(tabOpen) && probeTab?.panelTab === 'settings' && Boolean(okOpen) && shown, `tabClick=${tabOpen} storeTab=${probeTab?.panelTab} click=${okOpen} mainWinVisible=${shown}`);
}

function lastRouteOkFlag(): boolean {
  const entries = S.inputRouteLog;
  return entries.length === 0 ? true : entries[entries.length - 1].ok;
}

async function runTabRejectionScenarios(): Promise<void> {
  // P5b: 무 chord ordinary 클릭은 탭을 바꾸지 않는다(눌러도 chord 거부 — press route 정책).
  //      native 스트림 ground truth가 state=0이므로 route는 즉시 기록하고 ok mutation은 없어야 한다.
  const routeOkBefore = okRouteCount();
  const bareTabClick = await panelPress('click', TAB_MARKERS_SELECTOR, 0);
  await sleep(400);
  const routeOkAfter = okRouteCount();
  const bareTabAfter = (await readProbe())?.panelTab;
  const bareRouteNotOk = !lastRouteOkFlag();
  pushInputCheck('panelTabOrdinaryClickRejected', (routeOkAfter - routeOkBefore === 0) && bareTabAfter === 'settings' && bareRouteNotOk, `bareClick=${bareTabClick} okDelta=${routeOkAfter - routeOkBefore} storeTab=${bareTabAfter}(settings 유지) routeOk=${lastRouteOk()} routeReason=${lastRouteReason()}`);

  // P5c: Alt-only 클릭(state=4)과 물리 우 press(state=35=chord+우버튼)도 탭을 바꾸지 않는다.
  //      물리 우 press는 resolver에서 차단되므로 ok mutation +0이고 storeTab은 settings에 유지된다.
  const altTabPress = await panelPress('contextmenu', TAB_MARKERS_SELECTOR, 4);
  const rightTabPress = await panelPress('contextmenu', TAB_MARKERS_SELECTOR, 35);
  await sleep(400);
  const altRightOkDelta = okRouteCount() - routeOkBefore;
  const altRightTabAfter = (await readProbe())?.panelTab;
  pushInputCheck('panelTabAltAndRightPressNoAction', Boolean(altTabPress) && Boolean(rightTabPress) && altRightOkDelta === 0 && altRightTabAfter === 'settings', `altClick=${altTabPress} rightClick=${rightTabPress} okDelta=${altRightOkDelta} storeTab=${altRightTabAfter}(settings 유지) routeReason=${lastRouteReason()}`);
}

async function setPanelSlider(attr: string, value: string): Promise<string | null> {
  const rawValue = await readOverlayScript(`(() => {
    const el = document.querySelector('[data-panel-slider="${attr}"]');
    if (!el || !(el instanceof HTMLInputElement)) return null;
    // React 제어 인풋: 네이티브 value 세터로 실제 조작한 뒤 input 이벤트(체인지 아님)로 전달해야 onChange가 발화한다.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return el.value;
  })()`);
  return typeof rawValue === 'string' ? rawValue : null;
}

function panelStateMatches(saved: PanelSettingsState | undefined): boolean {
  if (!saved) return false;
  return saved.markerSize === 1.4 && saved.opacity === 0.7 && saved.hideCollected === false;
}

function panelProbeMatches(probe: Probe | null): boolean {
  return probe?.markerSize === 1.4 && probe?.panelOpacity === 0.7;
}

interface SliderInputResult { sizeSet: string | null; opSet: string | null; probe: Probe | null; state: StateWithPanel | null }

async function applySliderInputs(): Promise<SliderInputResult> {
  const sizeSet = await setPanelSlider('markerSize', '1.4');
  await sleep(250);
  const opSet = await setPanelSlider('opacity', '0.7');
  await sleep(400);
  const probe = await readProbe();
  const state = await readStateGet<StateWithPanel>();
  return { sizeSet, opSet, probe, state };
}

interface PanelGuardResponse { error?: string }
interface PanelGuardEvidence { nan: PanelGuardResponse | null; type: PanelGuardResponse | null; range: PanelGuardResponse | null; state: StateWithPanel | null }

async function readPanelGuardResponse(script: string): Promise<PanelGuardResponse | null> {
  return await readOverlayScript(script) as PanelGuardResponse | null;
}

async function readPanelGuards(): Promise<PanelGuardEvidence> {
  const nan = await readPanelGuardResponse(`window.genshinOverlay.invoke('panel:settings', { opacity: NaN })`);
  const type = await readPanelGuardResponse(`window.genshinOverlay.invoke('panel:settings', { opacity: '0.9', markerSize: 1.4 })`);
  const range = await readPanelGuardResponse(`window.genshinOverlay.invoke('panel:settings', { opacity: 1.2, markerSize: 3 })`);
  const state = await readStateGet<StateWithPanel>();
  return { nan, type, range, state };
}

function panelGuardsReject(evidence: PanelGuardEvidence): boolean {
  return Boolean(evidence.nan?.error) && Boolean(evidence.type?.error) && Boolean(evidence.range?.error);
}

function sliderPassed(input: SliderInputResult, guards: PanelGuardEvidence): boolean {
  const sliderOk = input.sizeSet === '1.4' && input.opSet === '0.7';
  const savedOk = panelStateMatches(input.state?.panel);
  return sliderOk && panelProbeMatches(input.probe) && savedOk && panelGuardsReject(guards) && panelStateMatches(guards.state?.panel);
}

async function runSliderScenario(): Promise<void> {
  // P6: 슬라이더 실제 조작 경로(renderer [data-panel-slider] input 이벤트 → store → panel:settings 저장)로
  //     검증하고, 이어서 직접 채널 payload 가드(NaN/형식/범위 위반 → 전체 거부, 저장 무변경)를 확인한다.
  //     설정 탭이 열려 있어야 슬라이더가 마운트된다(P5에서 전환됨 — P5b ordinary 클릭은 탭을 바꾸지 않는다).
  const input = await applySliderInputs();
  const guards = await readPanelGuards();
  const guardUnchanged = panelStateMatches(guards.state?.panel);
  pushInputCheck(
    'panelSliderRealPathAndPayloadGuard',
    sliderPassed(input, guards),
    `slider(${input.sizeSet}/${input.opSet}→이벤트) store=${input.probe?.markerSize}/${input.probe?.panelOpacity} saved=${JSON.stringify(input.state?.panel)} guard rejects(nan=${JSON.stringify(guards.nan)}, type=${JSON.stringify(guards.type)}, range=${JSON.stringify(guards.range)}) 저장 무변경=${guardUnchanged}`,
  );
}

async function recordRestoreExpected(): Promise<void> {
  const expectedPath = path.join(S.userDataDir, 'restore-expected.json');
  try {
    const stFinal = await readStateGet<StateWithPanel>();
    const expected = {
      panel: { opacity: 0.7, markerSize: 1.4, hideCollected: false, ...S.persist.getSettingValidated<PartialPanelSettings>('panel', {}, isPanelSettingsPartial) },
      collapsed: S.persist.getSettingValidated<boolean>('panel.collapsed', false, isBooleanSetting),
      filters: Object.fromEntries(S.persist.getLabelFilters()),
      counts: stFinal?.counts ?? { total: 0, collected: 0 },
    };
    fs.writeFileSync(expectedPath, JSON.stringify(expected, null, 2), { mode: 0o600 });
  } catch (e) {
    reportError('restore-expected 기록 실패', e);
    pushInputCheck('restoreExpectedRecorded', false, `기록 실패: ${String(e)}`);
  }
  pushInputCheck('restoreExpectedRecorded', fs.existsSync(expectedPath), `path=${expectedPath}`);
}

async function runFinalPanelRestoreScenario(): Promise<void> {
  // 최종: 전체 켜기(press route) + 복구 기대값 기록(재실행 복구 검증이 같은 userData로 판독).
  // P5에서 설정 탭이 열려 있으므로 먼저 마커 탭으로 돌아간다(P5b 무 chord 클릭은 바꾸지 않았다).
  const tabBack = await panelPress('click', TAB_MARKERS_SELECTOR);
  await sleep(350);
  const probeTabBack = await readProbe();
  const okAllOn = await panelPress('click', '[data-press-action="filters:set_all_on"]');
  await sleep(500);
  const finalProbe = await readProbe();
  pushInputCheck('panelFilterAllOnRestored', Boolean(tabBack) && probeTabBack?.panelTab === 'markers' && Boolean(okAllOn) && (finalProbe?.screenMarkerCount ?? 0) > 0, `tabBack=${tabBack} storeTab=${probeTabBack?.panelTab} clicked=${okAllOn} screenMarkers=${finalProbe?.screenMarkerCount}`);
  await recordRestoreExpected();
}

export async function runPanelSettingsScenarios(): Promise<void> {
  await runOpenSettingsScenario();
  await runTabRejectionScenarios();
  await runSliderScenario();
  await runFinalPanelRestoreScenario();
  // J: 나머지 stale helper 안전: native sample 0 에서 healthy true; 실제 helper가 없는 상태에서 chord 반복
  await onNativeNative(3); await sleep(80);
  await onNativeNative(0); await sleep(80);
  finishInputSelftest();
}

