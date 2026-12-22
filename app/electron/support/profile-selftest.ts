// Synthetic app DOM/IPC tests only. Never reads a real window or captures the screen.
import type { BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { Persist } from '../data/persist/persist';

type Context = { control: BrowserWindow; overlay: BrowserWindow; owner:()=>Persist; lookup:(id:string)=>Persist; dir:string; restore:boolean; finish:(code:number)=>void };
interface ExportedProgress { favorites: Array<{ point_id: number }>; display: { hideCollected: boolean } }
interface ProfileCheck { name: string; pass: boolean }
interface SelectedProfileIds { a: string; b: string }

const PROFILE_SELFTEST_RETRY_COUNT = 120;
const PROFILE_SELFTEST_RETRY_MS = 250;
const PROFILE_SETTLE_MS = 200;
const PROFILE_SWITCH_SETTLE_MS = 350;
const PROFILE_RESTORE_MARKER_SIZE = 1.7;
const PROFILE_HIDE_COLLECTED_OPACITY = 0.7;
const PROFILE_HIDE_COLLECTED_MARKER_SIZE = 1.4;

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function profileCheck(checks: ProfileCheck[], name: string, pass: boolean): void {
  checks.push({ name, pass });
  if (!pass) throw new Error(name);
}

async function invokeControl(c: Context, channel: string, payload?: unknown): Promise<unknown> {
  return await c.control.webContents.executeJavaScript(`window.genshinOverlay.invoke(${JSON.stringify(channel)},${JSON.stringify(payload) ?? 'undefined'})`, true);
}

async function waitForProfileOverlay(c: Context): Promise<void> {
  for (let i = 0; i < PROFILE_SELFTEST_RETRY_COUNT; i++) {
    let ready = false;
    try { ready = Boolean(await c.overlay.webContents.executeJavaScript('Boolean(window.__genshinOverlayProbe?.().screenMarkerCount)', true)); } catch { ready = false; }
    if (ready) return;
    await defaultSleep(PROFILE_SELFTEST_RETRY_MS);
  }
}

async function overlayCheck(c: Context, script: string): Promise<boolean> {
  return Boolean(await c.overlay.webContents.executeJavaScript(script, true));
}

async function runProfileRestoreChecks(c: Context, checks: ProfileCheck[], expectedFile: string): Promise<void> {
  const expected = JSON.parse(fs.readFileSync(expectedFile, 'utf8')) as { a: string; b: string; aDoc: unknown; bDoc: unknown };
  profileCheck(checks, 'selected profile survives full restart', c.owner().profileId === expected.b);
  profileCheck(checks, 'A records survive restart', JSON.stringify(c.lookup(expected.a).exportProfile()) === JSON.stringify(expected.aDoc));
  profileCheck(checks, 'B records survive restart', JSON.stringify(c.lookup(expected.b).exportProfile()) === JSON.stringify(expected.bDoc));
  await defaultSleep(PROFILE_SETTLE_MS);
  profileCheck(checks, 'renderer restores B settings', await overlayCheck(c, `window.__genshinOverlayProbe?.().profileId === ${JSON.stringify(expected.b)} && window.__genshinOverlayProbe?.().markerSize === ${PROFILE_RESTORE_MARKER_SIZE}`));
}

interface CurrentMarker {
  map_id: number;
  point_id: number;
  label_id: number;
}

async function collectFreshProfileTarget(c: Context): Promise<CurrentMarker> {
  const markers = await invokeControl(c, 'markers:current') as CurrentMarker[];
  const target = markers[0];
  if (!target) throw new Error('marker available');
  await invokeControl(c, 'collected:set', { map_id: target.map_id, point_id: target.point_id, collected: true });
  return target;
}

async function verifyFreshProfileExports(c: Context, checks: ProfileCheck[], target: CurrentMarker): Promise<void> {
  await defaultSleep(100);
  profileCheck(checks, 'collected count updates in actual renderer', await overlayCheck(c, 'window.__genshinOverlayProbe?.().collectedCount === 1'));
  await invokeControl(c, 'favorites:set', { map_id: target.map_id, point_id: target.point_id, favorite: true });
  await invokeControl(c, 'filters:set', { label_id: target.label_id, enabled: false });
  await invokeControl(c, 'panel:settings', { opacity: PROFILE_HIDE_COLLECTED_OPACITY, markerSize: PROFILE_HIDE_COLLECTED_MARKER_SIZE, hideCollected: true });
}

async function verifyFreshProfileImport(c: Context, checks: ProfileCheck[], ids: SelectedProfileIds, exportedJson: string, aDoc: unknown): Promise<void> {
  const imported = await invokeControl(c, 'import:progress', { json: exportedJson }) as { ok: boolean; profile_id: string };
  profileCheck(checks, 'import creates new local-only profile', imported.ok && imported.profile_id !== ids.a && imported.profile_id !== ids.b && c.lookup(imported.profile_id).profile().kind === 'local');
  profileCheck(checks, 'import preserves original A and active B', JSON.stringify(c.lookup(ids.a).exportProfile()) === JSON.stringify(aDoc) && c.owner().profileId === ids.b);
  profileCheck(checks, 'new profile restores exported state', JSON.stringify(c.lookup(imported.profile_id).exportProfile()) === JSON.stringify(aDoc));
}

async function verifyFreshProfileSwitches(c: Context, checks: ProfileCheck[], ids: SelectedProfileIds, target: CurrentMarker, aDoc: unknown): Promise<void> {
  await invokeControl(c, 'profiles:switch', { id: ids.a });
  profileCheck(checks, 'switch back restores A', JSON.stringify(c.owner().exportProfile()) === JSON.stringify(aDoc));
  profileCheck(checks, 'A keeps its favorites after switching back', c.owner().getFavorites(target.map_id).has(target.point_id));
  await invokeControl(c, 'profiles:switch', { id: ids.b });
  profileCheck(checks, 'B favorites stay isolated', c.owner().getFavorites(target.map_id).size === 0);
}

async function runProfileFreshChecks(c: Context, checks: ProfileCheck[], expectedFile: string): Promise<void> {
  const a = c.owner().profileId;
  const target = await collectFreshProfileTarget(c);
  await verifyFreshProfileExports(c, checks, target);
  const aDoc = c.owner().exportProfile();
  const exported = await invokeControl(c, 'export:progress') as { json: string };
  const exportedDoc = JSON.parse(exported.json) as ExportedProgress;
  profileCheck(checks, 'export IPC includes favorites and display', exportedDoc.favorites.some((r) => r.point_id === target.point_id) && exportedDoc.display.hideCollected);
  await invokeControl(c, 'profiles:create', { name: 'B 통합 테스트' });
  const created = c.owner().profiles().find((p) => p.name === 'B 통합 테스트');
  profileCheck(checks, 'creating a profile keeps the current profile active', c.owner().profileId === a && Boolean(created));
  const b = created?.id ?? '';
  await invokeControl(c, 'profiles:switch', { id: b });
  profileCheck(checks, 'profile switch isolates collected', !c.owner().getCollected(target.map_id).has(target.point_id));
  profileCheck(checks, 'profile switch isolates favorites and filters', c.owner().getFavorites(target.map_id).size === 0 && c.owner().getLabelFilters().size === 0);
  await invokeControl(c, 'panel:settings', { opacity: 0.8, markerSize: PROFILE_RESTORE_MARKER_SIZE, hideCollected: false });
  await defaultSleep(PROFILE_SWITCH_SETTLE_MS);
  profileCheck(checks, 'actual overlay store reflects B', await overlayCheck(c, `window.__genshinOverlayProbe?.().profileId === ${JSON.stringify(b)} && window.__genshinOverlayProbe?.().markerSize === ${PROFILE_RESTORE_MARKER_SIZE}`));
  profileCheck(checks, 'actual control list reflects B', Boolean(await c.control.webContents.executeJavaScript(`document.querySelector('[data-profile-active="1"]')?.getAttribute('data-profile-id') === ${JSON.stringify(b)}`, true)));
  await verifyFreshProfileImport(c, checks, { a, b }, exported.json, aDoc);
  await verifyFreshProfileSwitches(c, checks, { a, b }, target, aDoc);
  fs.writeFileSync(expectedFile, JSON.stringify({ a, b, aDoc: c.lookup(a).exportProfile(), bDoc: c.owner().exportProfile() }), { mode: 0o600 });
}

function writeProfileResult(checks: ProfileCheck[]): boolean {
  const ok = checks.every((c) => c.pass);
  const out = process.env.GENSHIN_OVERLAY_SELFTEST_OUT;
  if (out) fs.writeFileSync(out, JSON.stringify({ ok, checks }, null, 2), { mode: 0o600 });
  return ok;
}

function profileFailureNames(checks: ProfileCheck[]): string {
  return checks.filter((c) => !c.pass).map((c) => c.name).join(',');
}

export async function runProfileSelftest(c: Context): Promise<void> {
  const checks: ProfileCheck[] = [];
  const expectedFile = path.join(c.dir, 'profile-expected.json');
  try {
    await waitForProfileOverlay(c);
    profileCheck(checks, 'fixture renderer produces visible markers', await overlayCheck(c, 'window.__genshinOverlayProbe?.().screenMarkerCount'));
    if (c.restore) await runProfileRestoreChecks(c, checks, expectedFile);
    else await runProfileFreshChecks(c, checks, expectedFile);
  } catch (error) {
    checks.push({ name: String(error), pass: false });
  }
  const ok = writeProfileResult(checks);
  console.log(`PROFILE_${c.restore ? 'RESTORE_' : ''}SELFTEST_${ok ? 'OK' : 'FAIL'} checks=${checks.length} fails=${profileFailureNames(checks)}`);
  c.finish(ok ? 0 : 5);
}
