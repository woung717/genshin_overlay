// 입력 셀프테스트 STEP02B 패널 press 경로 시나리오 (P0~P4).
import { readProbe, sleep } from '../overlay/probe';
import { aimCursorAt } from './input-selftest-dom';
import { panelPress, onNativeNative } from '../input/input-native-state';
import { pushInputCheck, readStateGet } from './input-selftest-support';
import type { WheelMods } from '../../main-types';
import { S } from '../../main-state';
import { panelPreferences } from '../panel/panel-preferences';

export interface PanelCounts { total: number; collected: number }

export async function readPanelCountsBefore(): Promise<PanelCounts | null> {
  const st = await readStateGet<{ counts?: PanelCounts | null }>();
  return st?.counts ?? null;
}

async function runPanelExpandScenario(): Promise<void> {
  // P0: 접힌 탭을 press route로 펼친다(코드 arm → 커서 정조준 → 좌 down → click → release).
  await onNativeNative(3); await sleep(90);
  const panelExpanded = await panelPress('click', '[data-panel-root="1"]');
  await sleep(350);
  const probeP0 = await readProbe();
  pushInputCheck('panelExpandByPressRoute', Boolean(panelExpanded) && probeP0?.collapsed === false, `tabClick=${panelExpanded} storeCollapsed=${probeP0?.collapsed}`);
}

async function runPanelAllOffScenario(countsBefore: PanelCounts | null): Promise<void> {
  // P1: 전체 끄기(press route) → 화면 마커 0, 카운트 불변(collected/favorite 기록 무변경).
  const okP1 = await panelPress('click', '[data-press-action="filters:set_all_off"]');
  await sleep(500);
  const probeP1 = await readProbe();
  const stP1 = await readStateGet<{ filters?: Record<string, boolean>; counts?: PanelCounts | null }>();
  const allOff = Boolean(stP1?.filters && Object.keys(stP1.filters).length > 0 && Object.values(stP1.filters).every((v) => v === false));
  const countsUnchanged = JSON.stringify(countsBefore) === JSON.stringify(stP1?.counts ?? null);
  const pass = Boolean(okP1) && allOff && probeP1?.screenMarkerCount === 0 && countsUnchanged;
  pushInputCheck('panelFilterAllOffByPressRoute', pass, `clicked=${okP1} filtersAllOff=${allOff} screenMarkers=${probeP1?.screenMarkerCount} counts불변=${countsUnchanged}(${JSON.stringify(countsBefore)}→${JSON.stringify(stP1?.counts)})`);
}

function regionalFilterState(): Record<string, boolean> {
  return panelPreferences().regionFilters ?? {};
}

function allRegionalOff(entries: Array<[string, boolean]>, regionKey: string): boolean {
  if (entries.length === 0) return false;
  return entries.every(([k, v]) => k.startsWith(regionKey + ':') && !v);
}

async function runPanelRegionFilter(regionSelector: string, regionKey: string): Promise<void> {
  const ctxOff = await panelPress('contextmenu', regionSelector); await sleep(250);
  const offEntries = Object.entries(regionalFilterState());
  const offOk = allRegionalOff(offEntries, regionKey);
  const rightDispatch = await panelPress('contextmenu', regionSelector, 35); await sleep(150);
  const rightIgnored = JSON.stringify(Object.entries(regionalFilterState())) === JSON.stringify(offEntries);
  const clickOn = await panelPress('click', regionSelector); await sleep(250);
  const values = Object.values(regionalFilterState());
  const onOk = values.length > 0 && values.every(Boolean);
  pushInputCheck('panelRegionFilterByPressRoute', Boolean(ctxOff && rightDispatch && clickOn) && offOk && rightIgnored && onOk, `region=${regionKey} off=${offOk} rightIgnored=${rightIgnored} on=${onOk}`);
}

async function readOverlayBoolean(script: string): Promise<boolean> {
  const scriptResult = await S.overlay?.webContents.executeJavaScript(script, true);
  return Boolean(scriptResult);
}

async function runPanelCategoryCollapse(regionKey: string): Promise<void> {
  const treeSelector = `[data-tree-key="${regionKey}"]`;
  const folded = await panelPress('click', treeSelector); await sleep(150);
  const foldedOk = await readOverlayBoolean(`document.querySelector('${treeSelector}')?.getAttribute('aria-expanded')==='false'`);
  const unfolded = await panelPress('click', treeSelector); await sleep(150);
  const unfoldedOk = await readOverlayBoolean(`document.querySelector('${treeSelector}')?.getAttribute('aria-expanded')==='true'`);
  const categoryKey = await S.overlay?.webContents.executeJavaScript(`document.querySelector('[data-region-group="${regionKey}"] [data-tree-key]:not([data-tree-key="${regionKey}"])')?.dataset.treeKey`, true) as string;
  await S.overlay?.webContents.executeJavaScript(`document.querySelector('[data-tree-key="${categoryKey}"]')?.scrollIntoView({block:'nearest'})`, true); await sleep(150);
  const categoryClick = await panelPress('click', `[data-tree-key="${categoryKey}"]`); await sleep(150);
  const childShown = await readOverlayBoolean(`!!document.querySelector('[data-region-group="${regionKey}"] [data-role="child"]')`);
  pushInputCheck('panelRegionCategoryCollapseByPressRoute', Boolean(folded && foldedOk && unfolded && unfoldedOk && categoryClick && childShown), `fold=${foldedOk} unfold=${unfoldedOk} category=${categoryKey} clicked=${categoryClick} categoryChildren=${childShown}`);
}

async function runPanelRegionScenarios(): Promise<void> {
  // P2: 지역 체크·접기/펼치기를 실제 DOM press route로 검사한다.
  await panelPress('click', '[data-press-action="filters:set_all_on"]'); await sleep(250);
  const regionSelector = '[data-press-action="filters:region"][data-role="region"]';
  const regionKey = await S.overlay?.webContents.executeJavaScript(`document.querySelector('${regionSelector}')?.dataset.region`, true) as string;
  await runPanelRegionFilter(regionSelector, regionKey);
  await runPanelCategoryCollapse(regionKey);
}

interface PanelWheelSample { top: number; prevented: boolean }

async function readPanelWheelReleaseable(state: number, mods: WheelMods, horizontal = false): Promise<PanelWheelSample> {
  await onNativeNative(state); await sleep(80);
  const script = `(()=>{const el=document.querySelector('[data-panel-scroll="1"]');el.scrollTop=0;const event=new WheelEvent('wheel',{bubbles:true,cancelable:true,deltaY:${horizontal ? 0 : 80},deltaX:${horizontal ? 80 : 0},...${JSON.stringify(mods)}});el.dispatchEvent(event);return {top:el.scrollTop,prevented:event.defaultPrevented};})()`;
  return await S.overlay?.webContents.executeJavaScript(script, true) as { top: number; prevented: boolean };
}

function panelWheelAccepted(samples: Record<string, PanelWheelSample>): boolean {
  const { noWheel, altWheel, chordWheel, horizontalWheel, releasedWheel, staleWheel } = samples;
  if (noWheel.top !== 0 || altWheel.top !== 0 || chordWheel.top <= 0) return false;
  if (horizontalWheel.top !== chordWheel.top || releasedWheel.top !== 0 || staleWheel.top !== 0) return false;
  return chordWheel.prevented;
}

async function runPanelWheelScenario(): Promise<void> {
  // wheel 자체도 현재 조합키와 native armed를 재검사한다(관성/지연 도착 포함).
  await aimCursorAt('[data-panel-scroll="1"]');
  const noWheel = await readPanelWheelReleaseable(0, { ctrlKey: false, shiftKey: false, altKey: false, metaKey: false });
  const altWheel = await readPanelWheelReleaseable(4, { ctrlKey: false, shiftKey: false, altKey: true, metaKey: false });
  const chordWheel = await readPanelWheelReleaseable(3, { ctrlKey: true, shiftKey: true, altKey: false, metaKey: false });
  const horizontalWheel = await readPanelWheelReleaseable(3, { ctrlKey: true, shiftKey: true, altKey: false, metaKey: false }, true);
  const releasedWheel = await readPanelWheelReleaseable(0, { ctrlKey: true, shiftKey: true, altKey: false, metaKey: false });
  const staleWheel = await readPanelWheelReleaseable(3, { ctrlKey: false, shiftKey: false, altKey: false, metaKey: false });
  const samples = { noWheel, altWheel, chordWheel, horizontalWheel, releasedWheel, staleWheel };
  pushInputCheck('panelWheelRequiresCurrentChord', panelWheelAccepted(samples), JSON.stringify(samples));
  await S.overlay?.webContents.executeJavaScript(`document.querySelector('[data-panel-scroll="1"]').scrollTop=0`, true);
}

function panelHideCheckPassed(state: {
  markCollected: boolean; allOn: boolean; okHide: boolean; hiddenFewer: boolean;
  countsStill: boolean; okShow: boolean; restored: boolean;
}): boolean {
  return state.markCollected && state.allOn && state.okHide && state.hiddenFewer && state.countsStill && state.okShow && state.restored;
}

async function markFirstDomCollected(probe: Awaited<ReturnType<typeof readProbe>>): Promise<boolean> {
  const domM = probe?.markerAtFirstDom ?? null;
  if (!domM) return false;
  const script = `window.genshinOverlay.invoke('collected:set', { map_id: ${domM.map_id}, point_id: ${domM.point_id}, collected: true })`;
  return Boolean(await S.overlay?.webContents.executeJavaScript(script, true));
}

interface HiddenCollectedState { panel?: { hideCollected?: boolean }; counts?: { collected: number } | null }
interface HideCollectedProbe { hideProbe: Awaited<ReturnType<typeof readProbe>>; okHide: boolean; hiddenProbe: Awaited<ReturnType<typeof readProbe>>; hiddenState: HiddenCollectedState | null }
interface ShowCollectedProbe { okShow: boolean; shownProbe: Awaited<ReturnType<typeof readProbe>> }

async function hideCollectedMarker(): Promise<HideCollectedProbe> {
  const hideProbe = await readProbe();
  const okHide = await panelPress('click', '[data-press-action="panel:hide_collected"]');
  await sleep(500);
  const hiddenProbe = await readProbe();
  const hiddenState = await readStateGet<HiddenCollectedState>();
  return { hideProbe, okHide, hiddenProbe, hiddenState };
}

async function showCollectedMarker(): Promise<ShowCollectedProbe> {
  const okShow = await panelPress('click', '[data-press-action="panel:hide_collected"]');
  await sleep(500);
  return { okShow, shownProbe: await readProbe() };
}

function markerCountValue(probe: Awaited<ReturnType<typeof readProbe>>): number {
  return probe?.screenMarkerCount ?? 0;
}

function hiddenFewerThanVisible(hiddenProbe: Awaited<ReturnType<typeof readProbe>>, hideProbe: Awaited<ReturnType<typeof readProbe>>): boolean {
  return markerCountValue(hiddenProbe) < markerCountValue(hideProbe);
}

function collectedCountStillMatches(countsBefore: PanelCounts | null, hiddenState: HiddenCollectedState | null): boolean {
  if (!countsBefore) return true;
  return hiddenState?.counts?.collected === countsBefore.collected;
}

function shownRestoresVisibleCount(shownProbe: Awaited<ReturnType<typeof readProbe>>, hideProbe: Awaited<ReturnType<typeof readProbe>>): boolean {
  return markerCountValue(shownProbe) === markerCountValue(hideProbe);
}

function hideCollectedDetail(
  markCollected: boolean, preProbe: Awaited<ReturnType<typeof readProbe>>,
  hideProbe: Awaited<ReturnType<typeof readProbe>>, hiddenProbe: Awaited<ReturnType<typeof readProbe>>,
  shownProbe: Awaited<ReturnType<typeof readProbe>>, hiddenState: HiddenCollectedState | null,
  countsStill: boolean,
): string {
  const visibleBefore = markerCountValue(preProbe);
  const visibleAfterShow = markerCountValue(hideProbe);
  const hiddenCount = markerCountValue(hiddenProbe);
  const shownCount = markerCountValue(shownProbe);
  return `collect(${markCollected}) visible ${visibleBefore}→(${visibleAfterShow})→숨김(${hiddenCount})→해제(${shownCount}) hideCollected저장=${hiddenState?.panel?.hideCollected} collectedCount불변=${countsStill}`;
}

async function runPanelHideCollectedScenario(countsBefore: PanelCounts | null): Promise<void> {
  // P3: 수집 완료 숨기기 — 카운트(collected) 불변, 화면에서 수집 마커만 사라졌다 돌아온다.
  // (P1이 전체 끄기를 남겼을 수 있으므로 먼저 전체 켜기로 화면 마커를 살린다)
  const allOnPreP3 = await panelPress('click', '[data-press-action="filters:set_all_on"]');
  await sleep(400);
  const probeP3pre = await readProbe();
  const markCollected = await markFirstDomCollected(probeP3pre);
  await sleep(400);
  const { hideProbe, okHide, hiddenProbe, hiddenState } = await hideCollectedMarker();
  const hiddenFewer = hiddenFewerThanVisible(hiddenProbe, hideProbe);
  const countsStill = collectedCountStillMatches(countsBefore, hiddenState);
  const { okShow, shownProbe } = await showCollectedMarker();
  const restored = shownRestoresVisibleCount(shownProbe, hideProbe);
  const pass = panelHideCheckPassed({ markCollected, allOn: Boolean(allOnPreP3), okHide: Boolean(okHide), hiddenFewer, countsStill, okShow: Boolean(okShow), restored });
  pushInputCheck('panelHideCollectedByPressRoute', pass, hideCollectedDetail(markCollected, probeP3pre, hideProbe, hiddenProbe, shownProbe, hiddenState, countsStill));
}

function panelCollapsePassed(
  okFold: boolean, probeFolded: { collapsed?: boolean } | null, stFold: { collapsed?: boolean } | null,
  okUnfold: boolean, probeUnfolded: { collapsed?: boolean } | null, stUnfold: { collapsed?: boolean } | null,
): boolean {
  if (!okFold || probeFolded?.collapsed !== true || stFold?.collapsed !== true) return false;
  return okUnfold && probeUnfolded?.collapsed === false && stUnfold?.collapsed === false;
}

async function runPanelCollapseScenario(): Promise<void> {
  // P4: 접기/펼치기도 press route — 저장값 panel.collapsed가 스토어와 즉시 일치.
  const okFold = await panelPress('click', '[data-press-action="panel:collapse"]');
  await sleep(300);
  const probeFolded = await readProbe();
  const stFold = await readStateGet<{ collapsed?: boolean }>();
  const okUnfold = await panelPress('click', '[data-panel-root="1"]');
  await sleep(350);
  const probeUnfolded = await readProbe();
  const stUnfold = await readStateGet<{ collapsed?: boolean }>();
  pushInputCheck('panelCollapseByPressRoute', panelCollapsePassed(okFold, probeFolded, stFold, okUnfold, probeUnfolded, stUnfold), `fold=${okFold}(store=${probeFolded?.collapsed}/persist=${stFold?.collapsed}) unfold=${okUnfold}(store=${probeUnfolded?.collapsed}/persist=${stUnfold?.collapsed})`);
}

export async function runPanelBasicScenarios(countsBefore: PanelCounts | null): Promise<void> {
  // ==================== STEP02B 패널 press 경로 시나리오 ====================
  // panel:input은 마커 입력과 동등한 press 상관/chord 검증을 요구한다(fake native 스케줄로
  // 물리 down sample을 누른 뒤 dispatch, 후에 release — 실제 클릭 순서와 동일).
  // 필터는 화면 표시 필터일 뿐 collected/favorite 카운트를 바꾸지 않는다.
  await runPanelExpandScenario();
  await runPanelAllOffScenario(countsBefore);
  await runPanelRegionScenarios();
  await runPanelWheelScenario();
  await runPanelHideCollectedScenario(countsBefore);
  await runPanelCollapseScenario();
}
