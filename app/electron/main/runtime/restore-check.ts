// 앱 재실행 복구 검증(restore-expected 대조).
import fs from 'node:fs';
import path from 'node:path';
import type { InputStepCheck, Probe } from '../../main-types';
import { exitApp } from './app-lifecycle';
import { readProbe, sleep } from '../overlay/probe';
import { S } from '../../main-state';

/**
 * 재실행 복구 검증(--fixture --selftest-restore):
 * 이전 실행(--selftest-input)이 userData에 남긴 restore-expected.json과 같은 userData로
 * 완전 재시작한 뒤(앱 재실행 복구) state:get의 저장값·st preset를 비교한다.
 */
interface RestoreExpected {
  panel?: { opacity: number; markerSize: number; hideCollected: boolean };
  collapsed?: boolean;
  filters?: Record<string, boolean>;
  counts?: { total?: number; collected?: number };
}

interface RestoreState {
  panel?: { opacity: number; markerSize: number; hideCollected: boolean };
  collapsed?: boolean;
  filters?: Record<string, boolean>;
  counts?: { total: number; collected: number } | null;
}

async function loadRestoreExpected(checks: InputStepCheck[]): Promise<RestoreExpected | null> {
  const expectedPath = path.join(S.userDataDir, 'restore-expected.json');
  try {
    const raw = await fs.promises.readFile(expectedPath, 'utf8');
    const parsed = JSON.parse(raw) as RestoreExpected;
    checks.push({ name: 'restoreExpectedLoaded', pass: true, detail: `path=${expectedPath}` });
    return parsed;
  } catch (e) {
    checks.push({ name: 'restoreExpectedLoaded', pass: false, detail: `없거나 파싱 실패: ${String(e)}` });
    return null;
  }
}

async function waitForRestoreProbe(expected: RestoreExpected | null): Promise<Probe | null> {
  // renderer 준비 대기(스토어 snapshot이 persist에서 복구된 값으로 채워지는 지점).
  let probe: Probe | null = null;
  for (let i = 0; i < 60; i++) {
    probe = await readProbe();
    if (probe && expected?.panel && probe.markerSize === expected.panel.markerSize && (probe.screenMarkerCount ?? 0) > 0) break;
    await sleep(500);
  }
  return probe;
}

async function readRestoreState(): Promise<RestoreState | null> {
  return (await S.overlay?.webContents.executeJavaScript(`window.genshinOverlay.invoke('state:get')`, true)) as RestoreState | null;
}

function pushRestorePanelChecks(checks: InputStepCheck[], expected: RestoreExpected, st: RestoreState): void {
  const panelOk = st.panel != null && expected.panel != null &&
    st.panel.markerSize === expected.panel.markerSize &&
    st.panel.opacity === expected.panel.opacity &&
    st.panel.hideCollected === expected.panel.hideCollected;
  checks.push({ name: 'restorePanelValues', pass: panelOk, detail: `persist=${JSON.stringify(st.panel)} expected=${JSON.stringify(expected.panel)}` });
  const collapsedOk = st.collapsed === expected.collapsed;
  checks.push({ name: 'restoreCollapsed', pass: collapsedOk, detail: `collapsed=${st.collapsed} expected=${expected.collapsed}` });
}

function pushRestoreFilterChecks(checks: InputStepCheck[], expected: RestoreExpected, st: RestoreState): void {
  const filterKeys = Object.keys(expected.filters ?? {});
  const filtersOk = filterKeys.every((k) => (st.filters?.[k] ?? null) === expected.filters?.[k]);
  checks.push({ name: 'restoreTouchedFilters', pass: filtersOk && filterKeys.length > 0, detail: `touched=${filterKeys.join(',')} values=${filterKeys.map((k) => st.filters?.[k])} expected=${filterKeys.map((k) => expected.filters?.[k])}` });
  const countsOk = expected.counts != null && st.counts != null && st.counts.collected === expected.counts.collected && st.counts.total === expected.counts.total;
  checks.push({ name: 'restoreCountsPersisted', pass: countsOk, detail: `counts=${JSON.stringify(st.counts)} expected=${JSON.stringify(expected.counts)}` });
}

function numbersNearlyEqual(a: number | undefined, b: number | undefined): boolean {
  return a !== undefined && b !== undefined && Math.abs(a - b) < 0.001;
}

function probeAgreesWithPersist(probe: Probe | null, st: RestoreState): boolean {
  if (!probe || probe.panelOpacity === undefined || probe.markerSize === undefined) return false;
  return numbersNearlyEqual(probe.markerSize, st.panel?.markerSize)
    && numbersNearlyEqual(probe.panelOpacity, st.panel?.opacity);
}

function pushRestoreAgreementCheck(checks: InputStepCheck[], probe: Probe | null, st: RestoreState): void {
  checks.push({ name: 'restoreStoreRendererAgreement', pass: probeAgreesWithPersist(probe, st), detail: `store markerSize=${probe?.markerSize}/opacity=${probe?.panelOpacity} vs persist ${JSON.stringify(st.panel)}` });
}

function restoreRendererReady(probe: Probe | null, expected: RestoreExpected | null): boolean {
  if (!probe || !expected) return false;
  return probe.markerSize === expected.panel?.markerSize;
}

function restoreFailures(checks: InputStepCheck[]): string {
  return checks.filter((c) => !c.pass).map((c) => `${c.name}(${c.detail})`).join(', ');
}

async function writeRestoreResult(ok: boolean, checks: InputStepCheck[]): Promise<void> {
  const out = process.env.GENSHIN_OVERLAY_SELFTEST_OUT;
  if (!out) return;
  try { await fs.promises.writeFile(out, JSON.stringify({ ok, checks }, null, 2), { mode: 0o600 }); } catch { /* noop */ }
}

function restoreChecksPass(checks: InputStepCheck[]): boolean {
  return checks.every((c) => c.pass);
}

export async function startRestoreCheck(): Promise<void> {
  const checks: InputStepCheck[] = [];
  const expected = await loadRestoreExpected(checks);
  const probe = await waitForRestoreProbe(expected);
  checks.push({ name: 'restoreRendererReady', pass: restoreRendererReady(probe, expected), detail: `probe=${Boolean(probe)} storePanel=${JSON.stringify({ markerSize: probe?.markerSize, opacity: probe?.panelOpacity })} expected=${JSON.stringify(expected?.panel)}` });
  const st = await readRestoreState();
  checks.push({ name: 'restoreStateReadable', pass: Boolean(st?.panel), detail: `panel=${JSON.stringify(st?.panel)}` });
  if (expected && st) {
    pushRestorePanelChecks(checks, expected, st);
    pushRestoreFilterChecks(checks, expected, st);
    pushRestoreAgreementCheck(checks, probe, st);
  }
  const ok = restoreChecksPass(checks);
  await writeRestoreResult(ok, checks);
  console.log(`RESTORE_CHECK_${ok ? 'OK' : 'FAIL'}. checks=${checks.length} fails=${restoreFailures(checks) || 'none'}`);
  exitApp(ok ? 0 : 5);
}

