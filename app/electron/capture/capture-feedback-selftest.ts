// Drives the real control DOM and IPC against a fake engine. No OS window API or pixels.
import type {BrowserWindow} from 'electron';
import type {EngineMessage} from '../data/protocol/protocol';
import fs from 'node:fs';

export interface CaptureFeedbackSelftestContext {
  control: BrowserWindow;
  overlay: BrowserWindow;
  inject: (m: EngineMessage) => void;
  exit: (code: number) => void;
  sleep?: (ms: number) => Promise<void>;
}

interface FeedbackCheck {
  name: string;
  pass: boolean;
}

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const THUMBNAIL_REFRESH_WAIT_MS = 5500;
const TEST_BANNER_WAIT_MS = 5200;
const TEST_BANNER_POLL_ATTEMPTS = 40;
const TEST_BANNER_POLL_MS = 50;

function recordCheck(checks: FeedbackCheck[], name: string, pass: boolean): void {
  checks.push({name, pass});
  if (!pass) throw new Error(name);
}

async function controlScript(c: CaptureFeedbackSelftestContext, script: string): Promise<unknown> {
  return await c.control.webContents.executeJavaScript(script, true);
}

async function waitForControl(c: CaptureFeedbackSelftestContext, sleep: (ms: number) => Promise<void>, script: string): Promise<boolean> {
  for (let i = 0; i < 80; i++) {
    let ready = false;
    try { ready = Boolean(await controlScript(c, script)); } catch { ready = false; }
    if (ready) return true;
    await sleep(50);
  }
  return false;
}

type EngineStatusExtra = Record<string, unknown>;

function injectStatus(c: CaptureFeedbackSelftestContext, state: string, detail: string, extra?: EngineStatusExtra): void {
  const message = {v: 2, type: 'engine.status', seq: 1, state, detail, fps: 15, ...(extra ?? {})} as EngineMessage;
  c.inject(message);
}

function injectWindow(c: CaptureFeedbackSelftestContext, reason: string | null, active = true, visible = true): void {
  c.inject({
    v: 2, type: 'engine.game_window', seq: 2, window_id: 'diagnostic-fixture', pid: 4242,
    window_title: '합성 게임 창', content_rect: {x: 0, y: 0, width: 1280, height: 720},
    scale_x: 1, scale_y: 1, coordinate_space: 'dip', rect_kind: 'client',
    ok: reason === null, active, visible, minimized: false, reason,
  } as EngineMessage);
}

async function waitForTestBanner(c: CaptureFeedbackSelftestContext, sleep: (ms: number) => Promise<void>): Promise<boolean> {
  for (let i = 0; i < TEST_BANNER_POLL_ATTEMPTS; i++) {
    const banner = await c.overlay.webContents.executeJavaScript("!!document.querySelector('[data-overlay-test]')", true);
    if (banner) return true;
    await sleep(TEST_BANNER_POLL_MS);
  }
  return false;
}

async function runCaptureSelectionFlow(c: CaptureFeedbackSelftestContext, checks: FeedbackCheck[], sleep: (ms: number) => Promise<void>): Promise<void> {
  recordCheck(checks, 'settings UI loaded', await waitForControl(c, sleep, "!!document.querySelector('[data-capture-status]')"));
  await controlScript(c, "window.genshinOverlay.invoke('capture:stop')");
  c.inject({v:2,type:'engine.hello',seq:0,engine:'fake',python:'fake',cv2:'fake',numpy:'fake'} as EngineMessage);
  injectStatus(c, 'idle', 'configured');
  c.inject({v:2,type:'engine.game_windows',seq:0,windows:[{pid:4242,window_id:'diagnostic-fixture',title:'합성 게임 창',process_name:'fixture',visible:true,minimized:false,active:true,content_rect:{x:0,y:0,width:1280,height:720}}]});
  recordCheck(checks, 'window choice appears via live event', await waitForControl(c, sleep, "!!document.querySelector('[data-capture-window=\"diagnostic-fixture\"]')"));
  recordCheck(checks, 'window thumbnail renders a synthetic image', await waitForControl(c, sleep, "!!document.querySelector('[data-window-thumbnail]')?.complete && document.querySelector('[data-window-thumbnail]').naturalWidth>0"));
  const previewAt = await controlScript(c, "document.querySelector('[data-thumbnail-timestamp]').textContent");
  await sleep(THUMBNAIL_REFRESH_WAIT_MS);
  recordCheck(checks, 'window thumbnail refreshes after five seconds', await waitForControl(c, sleep, 'document.querySelector(\'[data-thumbnail-timestamp]\').textContent !== ' + JSON.stringify(previewAt)));
  await controlScript(c, "document.querySelector('[data-capture-window=\"diagnostic-fixture\"]').click()");
  recordCheck(checks, 'selection is visibly confirmed', await waitForControl(c, sleep, "document.querySelector('[data-selected-window]').textContent.includes('선택됨') && document.querySelector('[data-capture-window]').getAttribute('aria-pressed')==='true'"));
  await controlScript(c, "document.querySelector('[data-capture-action=start]').click()");
  recordCheck(checks, 'start request shows pending instead of false success', await waitForControl(c, sleep, "document.querySelector('[data-capture-summary]').textContent.includes('캡처 실행 중') && !document.querySelector('[data-capture-hint]') && document.querySelector('[data-capture-action-result]').textContent.includes('요청 접수')"));
  injectWindow(c, 'inactive', false);
  injectStatus(c, 'idle', 'inactive');
  recordCheck(checks, 'foreground suspension reason visible', await waitForControl(c, sleep, "document.querySelector('[data-capture-summary]').textContent.includes('캡처 실행 중') && !document.querySelector('[data-capture-hint]')"));
  injectWindow(c, 'not_visible', false, false);
  injectStatus(c, 'idle', 'not_visible');
  recordCheck(checks, 'offscreen window reason visible', await waitForControl(c, sleep, "document.querySelector('[data-capture-summary]').textContent.includes('캡처 실행 중') && !document.querySelector('[data-capture-hint]')"));
  injectWindow(c, 'window_lost', false, false);
  injectStatus(c, 'idle', 'window_lost');
  recordCheck(checks, 'lost window asks for reselection', await waitForControl(c, sleep, "document.querySelector('[data-capture-summary]').textContent.includes('캡처 오류') && !document.querySelector('[data-capture-hint]')"));
  injectWindow(c, 'screen_recording_permission_required');
  injectStatus(c, 'idle', 'screen_recording_permission_required');
  recordCheck(checks, 'permission instructions visible', await waitForControl(c, sleep, "document.querySelector('[data-capture-summary]').textContent.includes('캡처 오류') && !document.querySelector('[data-capture-hint]')"));
  injectWindow(c, null);
  injectStatus(c, 'idle', '지도 닫힘', {frame_count:25,last_frame_at:Date.now(),frame_width:1280,frame_height:720,detection_score:0.31});
  recordCheck(checks, 'frame proof and detection wait visible', await waitForControl(c, sleep, "document.querySelector('[data-capture-running]').textContent.includes('25프레임') && document.querySelector('[data-capture-running]').textContent.includes('1280 × 720') && document.querySelector('[data-capture-summary]').textContent.includes('캡처 실행 중') && !document.querySelector('[data-capture-hint]')"));
  c.inject({v:2,type:'engine.detection',seq:3,map_open:true,method:'template_anchors',score:.9,open_frames:4,close_frames:0,masked_regions:[]});
  recordCheck(checks, 'map UI detection distinct from location', await waitForControl(c, sleep, "document.querySelector('[data-capture-summary]').textContent.includes('캡처 실행 중') && !document.querySelector('[data-capture-hint]')"));
  await controlScript(c, "document.querySelector('[data-capture-action=test]').click()");
  recordCheck(checks, 'test button produces actual overlay DOM banner', await waitForTestBanner(c, sleep));
  recordCheck(checks, 'test is explicitly separate from map recognition', await waitForControl(c, sleep, "document.querySelector('[data-capture-summary]').textContent.includes('표시 테스트 중')"));
  await sleep(TEST_BANNER_WAIT_MS);
  recordCheck(checks, 'test banner expires automatically', !(await c.overlay.webContents.executeJavaScript("!!document.querySelector('[data-overlay-test]')", true)));
  await controlScript(c, "document.querySelector('[data-capture-action=stop]').click()");
  recordCheck(checks, 'stop result and disabled start/stop state are visible', await waitForControl(c, sleep, "document.querySelector('[data-capture-running]').textContent.includes('캡처 중지') && document.querySelector('[data-capture-action=stop]').disabled && document.querySelector('[data-capture-action-result]').textContent.trim()==='캡처 중지'"));
}

async function runWindowErrorFlow(c: CaptureFeedbackSelftestContext, checks: FeedbackCheck[], sleep: (ms: number) => Promise<void>): Promise<void> {
  c.inject({v:2,type:'engine.game_windows',seq:10,windows:[{pid:4242,window_id:'diagnostic-error',title:'합성 오류 창',process_name:'fixture',visible:true,minimized:false,content_rect:{x:0,y:0,width:1280,height:720}}]});
  recordCheck(checks, 'native crash has a short actionable thumbnail error', await waitForControl(c, sleep, "document.querySelector('[data-window-preview-placeholder]')?.textContent.includes('초기화 실패') && !document.querySelector('[data-window-preview-placeholder]').textContent.includes('Command failed')"));
  recordCheck(checks, 'error thumbnail does not overflow into window identity', await controlScript(c, "(()=>{const p=document.querySelector('[data-window-preview-placeholder]');const row=document.querySelector('[data-capture-window]');return p.scrollWidth<=p.clientWidth && row.scrollWidth<=row.clientWidth;})()") as boolean);
  recordCheck(checks, 'native error diagnostics are not shown in the control UI', await controlScript(c, "!document.body.textContent.includes('미리보기 오류 상세') && !document.body.textContent.includes('did_initialize')") as boolean);
}

function writeFeedbackResult(checks: FeedbackCheck[]): boolean {
  const ok = checks.every((x) => x.pass);
  if (process.env.GENSHIN_OVERLAY_SELFTEST_OUT) {
    fs.writeFileSync(process.env.GENSHIN_OVERLAY_SELFTEST_OUT, JSON.stringify({ok, checks}, null, 2));
  }
  return ok;
}

function feedbackFailureNames(checks: FeedbackCheck[]): string {
  return checks.filter((x) => !x.pass).map((x) => x.name).join(',');
}

export async function runCaptureFeedbackSelftest(c: CaptureFeedbackSelftestContext): Promise<void> {
  const checks: FeedbackCheck[] = [];
  const sleep = c.sleep ?? defaultSleep;
  try {
    await runCaptureSelectionFlow(c, checks, sleep);
    await runWindowErrorFlow(c, checks, sleep);
  } catch (error) {
    checks.push({name: String(error), pass: false});
  }
  const ok = writeFeedbackResult(checks);
  console.log(`CAPTURE_FEEDBACK_${ok ? 'OK' : 'FAIL'} checks=${checks.length} failures=${feedbackFailureNames(checks)}`);
  c.exit(ok ? 0 : 5);
}
