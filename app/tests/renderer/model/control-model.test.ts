// control model의 순수 파서·액션 해석·Pixi 수명주기 가드 테스트.
import { describe, expect, it, vi } from 'vitest';
import { SYNC_STATES } from '../../../electron/hoyolab/hoyolab-types';
import {
  parseDebugSnapshot, parseEngineState, parseMapCalibrationSnapshot, parseSyncState,
} from '../../../src/control/model/controlSnapshot';
import {
  exceptionOutcome, failureOutcome, responseEnvelopeFailure, responseFailure, responseRecord, successOutcome,
  type ActionInvoke,
} from '../../../src/control/model/controlActions';
import *
  as HoyolabActions from '../../../src/control/model/hoyolabMapActions';
import { interpretSyncFollowResponse, requestSyncFollow } from '../../../src/control/model/syncActions';
import { interpretRecognitionLayerResponse } from '../../../src/control/model/recognitionActions';
import { initialMinimapUi, minimapReducer } from '../../../src/control/model/minimapSectionState';
import { INITIAL_SHORTCUTS_UI, shortcutsReducer } from '../../../src/control/model/shortcutsSectionState';
import { parseInputStatus, resolveInitialShortcut } from '../../../src/control/model/shortcutsInputParsing';
import {
  createPixiTeardown, startGuardedPixiInit,
  type DisposablePixiApp, type PixiInitGuard,
} from '../../../src/overlay/model/pixiLifecycle';

const engineSnapshot = { state: 'tracking', detail: 'zoom=3', started: true, source: 'fixture' };
const syncSnapshot = {
  state: 'ready', account: 'acct', account_name: 'player', account_known: true,
  last_error: null, pending_writes: 2, interval_missing: null, page_map_id: 2,
};

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
}

describe('controlSnapshot parsers', () => {
  it('validates engine snapshots and drops malformed shapes', () => {
    expect(parseEngineState(engineSnapshot)).toEqual(engineSnapshot);
    expect(parseEngineState({ state: 'idle' })).toEqual({ state: 'idle', detail: '' });
    expect(parseEngineState({ state: 'idle', detail: 5 })).toEqual({ state: 'idle', detail: '' });
    expect(parseEngineState(null)).toBeNull();
    expect(parseEngineState([])).toBeNull();
    expect(parseEngineState({ detail: 'no state' })).toBeNull();
    expect(parseEngineState({ state: 'bogus', detail: 'x' })).toBeNull();
  });

  it('validates sync snapshots including optional fields', () => {
    expect(parseSyncState(syncSnapshot)).toEqual(syncSnapshot);
    const minimal = {
      state: 'disconnected', account: null, account_known: false,
      last_error: null, pending_writes: 0, interval_missing: null,
    };
    expect(parseSyncState(minimal)).toEqual({ ...minimal, account_name: null, page_map_id: null });
    expect(parseSyncState({ ...minimal, account_name: null, page_map_id: null }))
      .toEqual({ ...minimal, account_name: null, page_map_id: null });
    for (const state of SYNC_STATES) {
      expect(parseSyncState({ ...minimal, state }))
        .toEqual({ ...minimal, state, account_name: null, page_map_id: null });
    }
    expect(parseSyncState({ ...minimal, state: 'connected' })).toBeNull();
    expect(parseSyncState({ ...minimal, account_name: 1 })).toBeNull();
    expect(parseSyncState({ ...minimal, page_map_id: '2' })).toBeNull();
    expect(parseSyncState({ ...minimal, pending_writes: Number.NaN })).toBeNull();
    expect(parseSyncState({ ...minimal, account_known: 'yes' })).toBeNull();
    expect(parseSyncState(null)).toBeNull();
  });

  it('validates calibration snapshot sub-objects and rejects malformed values', () => {
    const calibration = {
      enabled: true,
      pairs: 12,
      maps: [{ mapId: 2, floorId: null, pairs: 5, updatedAt: 100 }],
      current: { mapId: 2, floorId: 1, pairs: 3, mode: 'affine', coverage: 0.75 },
      lastIcons: { at: 10, count: 2, kinds: { chest: 1, domain: 1 } },
      lastReject: 'low_confidence',
    };
    expect(parseMapCalibrationSnapshot(calibration)).toEqual(calibration);
    expect(parseMapCalibrationSnapshot({ enabled: false })).toEqual({ enabled: false });
    expect(parseMapCalibrationSnapshot({ current: null, lastIcons: null, lastReject: null }))
      .toEqual({ current: null, lastIcons: null, lastReject: null });
    expect(parseMapCalibrationSnapshot({ maps: [{ mapId: 2, floorId: 0, pairs: 1 }] }))
      .toEqual({ maps: [{ mapId: 2, floorId: 0, pairs: 1 }] });

    const malformed = [
      null, [], 'bad',
      { ...calibration, enabled: 'yes' },
      { ...calibration, pairs: Number.NaN },
      { ...calibration, maps: 'bad' },
      { ...calibration, maps: [{ mapId: 2, floorId: null, pairs: 1, updatedAt: 'today' }] },
      { ...calibration, current: { ...calibration.current, mode: 'nearest' } },
      { ...calibration, current: { ...calibration.current, coverage: '0.5' } },
      { ...calibration, lastIcons: { ...calibration.lastIcons, kinds: { chest: '1' } } },
      { ...calibration, lastIcons: { ...calibration.lastIcons, kinds: null } },
      { ...calibration, lastReject: 4 },
    ];
    for (const value of malformed) expect(parseMapCalibrationSnapshot(value)).toBeNull();
  });

  it('validates debug snapshot values', () => {
    expect(parseDebugSnapshot({ captureOverlay: true })).toEqual({ captureOverlay: true });
    expect(parseDebugSnapshot({ captureOverlay: false })).toEqual({ captureOverlay: false });
    expect(parseDebugSnapshot({})).toEqual({});
    expect(parseDebugSnapshot({ captureOverlay: 'yes' })).toBeNull();
    expect(parseDebugSnapshot(null)).toBeNull();
    expect(parseDebugSnapshot([])).toBeNull();
  });
});

describe('controlActions outcomes', () => {
  it('builds success, failure and exception outcomes', () => {
    expect(successOutcome('ok')).toEqual({ failed: false, message: 'ok' });
    expect(failureOutcome('no')).toEqual({ failed: true, message: 'no' });
    expect(exceptionOutcome('실패', new Error('boom'))).toEqual({ failed: true, message: '실패: Error: boom' });
  });

  it('extracts response envelopes and errors', () => {
    expect(responseRecord(null)).toBeNull();
    expect(responseRecord([1])).toBeNull();
    expect(responseRecord({ ok: true })).toEqual({ ok: true });
    expect(responseFailure(undefined, 'fallback')).toBe('fallback');
    expect(responseFailure({ ok: false, error: 'err' }, 'fallback')).toBe('err');
    expect(responseFailure({ ok: false, reason: 'why' }, 'fallback')).toBe('why');
    expect(responseFailure({ ok: false }, 'fallback')).toBe('fallback');
    expect(responseFailure({ error: 'bad' }, 'fallback')).toBe('bad');
    expect(responseFailure({}, 'fallback', true)).toBe('fallback');
    expect(responseFailure({ ok: true }, 'fallback', true)).toBeNull();
    expect(responseFailure({ ok: true, error: 'bad' }, 'fallback')).toBe('bad');
    expect(responseEnvelopeFailure(null, 'fallback')).toBeNull();
    expect(responseEnvelopeFailure(true, 'fallback')).toBeNull();
    expect(responseEnvelopeFailure({ ok: true }, 'fallback')).toBeNull();
    expect(responseEnvelopeFailure({ error: 'bad' }, 'fallback')).toBe('bad');
    expect(responseEnvelopeFailure({ ok: false, reason: 'why' }, 'fallback')).toBe('why');
    expect(responseEnvelopeFailure({ ok: false }, 'fallback')).toBe('fallback');
  });
});

describe('recognitionActions', () => {
  it('treats error envelopes as failures and boolean success as success', () => {
    expect(interpretRecognitionLayerResponse(true).failed).toBe(false);
    expect(interpretRecognitionLayerResponse({ ok: true }).failed).toBe(false);
    expect(interpretRecognitionLayerResponse({ error: '층 모드 오류' })).toEqual({ failed: true, message: '층 모드 오류' });
    expect(interpretRecognitionLayerResponse({ ok: false, reason: '층을 선택하세요' })).toEqual({ failed: true, message: '층을 선택하세요' });
    expect(interpretRecognitionLayerResponse({ ok: false })).toEqual({ failed: true, message: '적용 실패' });
  });
});

describe('hoyolabMapActions', () => {
  const invokeReturning = (response: unknown): ActionInvoke => vi.fn(async () => response);
  const invokeRejecting = (error: unknown): ActionInvoke => vi.fn(async () => { throw error; });

  it('interprets success and error envelopes for every action', () => {
    expect(HoyolabActions.interpretHoyolabFollow({ ok: true, follow: true }).failed).toBe(false);
    expect(HoyolabActions.interpretHoyolabFollow({ ok: true, follow: false }).message).toContain('따라다니기를 껐어요');
    expect(HoyolabActions.interpretHoyolabFollow({ ok: false, error: 'follow error' })).toEqual({ failed: true, message: 'follow error' });
    expect(HoyolabActions.interpretHoyolabFollow({ error: 'missing ok' }).failed).toBe(true);
    expect(HoyolabActions.interpretHoyolabFollow(null).failed).toBe(true);
    expect(HoyolabActions.interpretHoyolabFollow({ ok: false, reason: 'reason' })).toEqual({ failed: true, message: 'reason' });

    expect(HoyolabActions.interpretHoyolabOpenManager({ ok: true }).failed).toBe(false);
    expect(HoyolabActions.interpretHoyolabOpenManager({ ok: false, error: 'open error' }).message).toBe('open error');
    expect(HoyolabActions.interpretHoyolabToggle({ ok: true, enabled: true }).failed).toBe(false);
    expect(HoyolabActions.interpretHoyolabToggle({ ok: true, enabled: false }).message).toContain('껐어요');
    expect(HoyolabActions.interpretHoyolabToggle({ ok: false, error: 'toggle error' }).message).toBe('toggle error');
    expect(HoyolabActions.interpretHoyolabInteraction({ ok: true, interaction: true }).failed).toBe(false);
    expect(HoyolabActions.interpretHoyolabInteraction(null).failed).toBe(true);
    expect(HoyolabActions.interpretHoyolabFocus({ ok: true }).failed).toBe(false);
    expect(HoyolabActions.interpretHoyolabFocus({ ok: false, reason: 'no position' }).message).toBe('no position');
    expect(HoyolabActions.interpretHoyolabFocus({ error: 'focus error' }).message).toBe('focus error');
    expect(HoyolabActions.interpretHoyolabAccount({ ok: true, account: 'acct', name: 'name' }).message).toContain('name (acct)');
    expect(HoyolabActions.interpretHoyolabAccount({ ok: true, account: 'acct' }).message).toContain('acct');
    expect(HoyolabActions.interpretHoyolabAccount({ ok: false, error: 'login required' }).failed).toBe(true);
    expect(HoyolabActions.interpretHoyolabResetBounds({ ok: true }).failed).toBe(false);
    expect(HoyolabActions.interpretHoyolabResetBounds(null).failed).toBe(true);
    expect(HoyolabActions.interpretHoyolabReload({ ok: true }).failed).toBe(false);
    expect(HoyolabActions.interpretHoyolabReload({ ok: false, error: 'reload error' }).message).toBe('reload error');
  });

  it('requests actions and converts rejections into failed outcomes', async () => {
    const follow = await HoyolabActions.requestHoyolabFollow(invokeReturning({ ok: true, follow: true }), true);
    expect(follow.failed).toBe(false);
    const followError = await HoyolabActions.requestHoyolabFollow(invokeReturning({ ok: false, error: 'failed' }), true);
    expect(followError).toEqual({ failed: true, message: 'failed' });
    const followThrow = await HoyolabActions.requestHoyolabFollow(invokeRejecting(new Error('boom')), true);
    expect(followThrow).toEqual({ failed: true, message: '위치 추적 설정 실패: Error: boom' });

    const openThrow = await HoyolabActions.requestHoyolabOpenManager(invokeRejecting('down'));
    expect(openThrow.message).toBe('HoYoLAB 관리 창 열기 실패: down');
    const toggleThrow = await HoyolabActions.requestHoyolabToggle(invokeRejecting('down'), true);
    expect(toggleThrow.message).toBe('설정 실패: down');
    const interactionThrow = await HoyolabActions.requestHoyolabInteraction(invokeRejecting('down'), false);
    expect(interactionThrow.message).toBe('조작 모드 실패: down');
    const focusThrow = await HoyolabActions.requestHoyolabFocus(invokeRejecting('down'));
    expect(focusThrow.message).toBe('지도 이동 실패: down');
    const accountThrow = await HoyolabActions.requestHoyolabAccount(invokeRejecting('down'));
    expect(accountThrow.message).toBe('로그인 확인 실패: down');
    const boundsThrow = await HoyolabActions.requestHoyolabResetBounds(invokeRejecting('down'));
    expect(boundsThrow.message).toBe('창 위치 초기화 실패: down');
    const reloadThrow = await HoyolabActions.requestHoyolabReload(invokeRejecting('down'));
    expect(reloadThrow.message).toBe('새로고침 실패: down');

    const invoke = invokeReturning({ ok: true });
    expect((await HoyolabActions.requestHoyolabOpenManager(invoke)).failed).toBe(false);
    expect((await HoyolabActions.requestHoyolabFocus(invoke)).failed).toBe(false);
  });
});

describe('syncActions', () => {
  it('classifies follow responses and rejects error envelopes', () => {
    expect(interpretSyncFollowResponse({ ok: true, enabled: true })).toMatchObject({ ok: true, enabled: true });
    expect(interpretSyncFollowResponse({ ok: true, enabled: false }).message).toBe('자동 따라가기를 껐어요.');
    expect(interpretSyncFollowResponse({ ok: false, error: 'denied' })).toEqual({ ok: false, message: 'denied' });
    expect(interpretSyncFollowResponse({ error: 'bad envelope' })).toEqual({ ok: false, message: 'bad envelope' });
    expect(interpretSyncFollowResponse({ ok: false, reason: 'reason' })).toEqual({ ok: false, message: 'reason' });
    expect(interpretSyncFollowResponse(null)).toEqual({ ok: false, message: '자동 따라가기 설정 실패' });
    expect(interpretSyncFollowResponse({ ok: true, error: 'bad' })).toEqual({ ok: false, message: 'bad' });
  });

  it('requests follow state and converts thrown errors', async () => {
    const ok = await requestSyncFollow(vi.fn(async () => ({ ok: true, enabled: true })), true);
    expect(ok).toMatchObject({ ok: true, enabled: true });
    const rejected = await requestSyncFollow(vi.fn(async () => { throw new Error('boom'); }), true);
    expect(rejected).toEqual({ ok: false, message: '설정 실패: Error: boom' });
    const failed = await requestSyncFollow(vi.fn(async () => ({ ok: false, error: 'denied' })), true);
    expect(failed).toEqual({ ok: false, message: 'denied' });
  });
});

function deferred(): { promise: Promise<void>; resolve: () => void; reject: (error: unknown) => void } {
  let resolve: () => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makePixiApp(initFn: (options: unknown) => Promise<void>): DisposablePixiApp & {
  init: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
} {
  const init = vi.fn(initFn);
  const destroy = vi.fn();
  return { init, destroy };
}

describe('pixiLifecycle guards', () => {
  it('destroys a Pixi app at most once for full and mounted teardown', () => {
    const app = makePixiApp(async () => undefined);
    const teardown = createPixiTeardown(app);
    expect(teardown.isDestroyed()).toBe(false);
    teardown.teardownFull();
    teardown.teardownMounted();
    expect(teardown.isDestroyed()).toBe(true);
    expect(app.destroy).toHaveBeenCalledTimes(1);
    expect(app.destroy).toHaveBeenCalledWith(false, { children: true, texture: true, textureSource: true });
  });

  it('calls onReady after init and lets cancel happen without destroying', async () => {
    const deferredInit = deferred();
    const app = makePixiApp(() => deferredInit.promise);
    const teardown = createPixiTeardown(app);
    const onReady = vi.fn(() => true);
    const clearTimer = vi.fn();
    const guard = startGuardedPixiInit({
      app, initOptions: {}, timeoutMs: 10, teardown, onReady,
      setTimer: () => 1 as unknown as ReturnType<typeof setTimeout>, clearTimer,
    });
    deferredInit.resolve();
    await flushMicrotasks();
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(clearTimer).toHaveBeenCalledTimes(1);
    expect(app.destroy).not.toHaveBeenCalled();
    expect(guard.isSettled()).toBe(true);
    guard.cancel();
    expect(guard.isCancelled()).toBe(true);
    expect(app.destroy).not.toHaveBeenCalled();
  });

  it('defers timeout destruction until a delayed init settles and destroys once', async () => {
    const deferredInit = deferred();
    const app = makePixiApp(() => deferredInit.promise);
    const teardown = createPixiTeardown(app);
    let timeoutFn: (() => void) | undefined;
    const guard = startGuardedPixiInit({
      app, initOptions: {}, timeoutMs: 10, teardown,
      onReady: () => true,
      setTimer: (fn) => { timeoutFn = fn; return 1 as unknown as ReturnType<typeof setTimeout>; },
      clearTimer: vi.fn(),
    });
    expect(timeoutFn).toBeDefined();
    if (!timeoutFn) throw new Error('timeout callback not scheduled');
    timeoutFn();
    expect(app.destroy).not.toHaveBeenCalled();
    expect(guard.isCancelled()).toBe(true);
    deferredInit.resolve();
    await flushMicrotasks();
    expect(app.destroy).toHaveBeenCalledTimes(1);
    guard.cancel();
    expect(app.destroy).toHaveBeenCalledTimes(1);
  });

  it('handles rejected init and synchronous init throws once', async () => {
    const deferredInit = deferred();
    const app = makePixiApp(() => deferredInit.promise);
    const onError = vi.fn();
    const clearTimer = vi.fn();
    startGuardedPixiInit({
      app, initOptions: {}, timeoutMs: 10, teardown: createPixiTeardown(app),
      onReady: () => true, onError,
      setTimer: () => 1 as unknown as ReturnType<typeof setTimeout>, clearTimer,
    });
    deferredInit.reject(new Error('init failed'));
    await flushMicrotasks();
    expect(onError).toHaveBeenCalledWith(expect.any(Error));
    expect(app.destroy).toHaveBeenCalledTimes(1);

    const throwApp = makePixiApp(() => { throw new Error('sync init failed'); });
    const throwGuard: PixiInitGuard = startGuardedPixiInit({
      app: throwApp, initOptions: {}, timeoutMs: 10, teardown: createPixiTeardown(throwApp),
      onReady: () => true, onError,
    });
    expect(throwGuard.isSettled()).toBe(true);
    expect(throwApp.destroy).toHaveBeenCalledTimes(1);
  });

  it('destroys when onReady reports no host or when init resolves after cancellation', async () => {
    const rejectedHost = makePixiApp(async () => undefined);
    const guard1 = startGuardedPixiInit({
      app: rejectedHost, initOptions: {}, timeoutMs: 10, teardown: createPixiTeardown(rejectedHost),
      onReady: () => false,
      setTimer: () => 1 as unknown as ReturnType<typeof setTimeout>, clearTimer: vi.fn(),
    });
    await flushMicrotasks();
    expect(rejectedHost.destroy).toHaveBeenCalledTimes(1);
    expect(guard1.isSettled()).toBe(true);

    const deferredInit = deferred();
    const cancelledApp = makePixiApp(() => deferredInit.promise);
    const onReady = vi.fn(() => true);
    const guard2 = startGuardedPixiInit({
      app: cancelledApp, initOptions: {}, timeoutMs: 10, teardown: createPixiTeardown(cancelledApp),
      onReady,
      setTimer: () => 1 as unknown as ReturnType<typeof setTimeout>, clearTimer: vi.fn(),
    });
    guard2.cancel();
    deferredInit.resolve();
    await flushMicrotasks();
    expect(onReady).not.toHaveBeenCalled();
    expect(cancelledApp.destroy).toHaveBeenCalledTimes(1);
  });
});


describe('section state reducers', () => {
  it('transitions minimap ui state through sync, toggle and result actions', () => {
    const minimap = {
      enabled: true, auto: true, dynamicScale: true, placeCache: false, scaleByMap: {},
      calibration: { state: 'idle' as const }, active: false, anchored: false,
      anchor_map_id: null, anchor_floor: null, anchor_source: null, visible: false,
      lost: false, tracking: false, circle: null, scale: 2, dx: 0, dy: 0,
      visible_markers: 0, calibrating: false, pending: false,
    };
    let ui = initialMinimapUi(minimap);
    expect(ui).toMatchObject({ scale: 2, enabled: true, auto: true, placeCache: false });
    ui = minimapReducer(ui, { type: 'setScale', scale: 3 });
    ui = minimapReducer(ui, { type: 'setAuto', auto: false });
    ui = minimapReducer(ui, { type: 'result', message: 'saved', failed: false });
    expect(ui).toMatchObject({ scale: 3, auto: false, message: 'saved', failed: false });
    ui = minimapReducer(ui, { type: 'sync', minimap: { ...minimap, enabled: false, scale: Number.NaN, placeCache: true } });
    expect(ui).toMatchObject({ enabled: false, scale: 3, placeCache: true });
  });

  it('normalizes canonical and legacy overlay input payloads into one typed shape', () => {
    expect(parseInputStatus({
      armed: true, clickChord: 'Alt', clickChordMask: 8, healthy: true, receiving: true,
      state: 3, clickMode: true, mode: 'minimap',
      protection: { ok: true, error: 'partial' }, elevation: { self: true, game: null },
    })).toEqual({
      armed: true, clickChord: 'Alt', clickChordMask: 8, healthy: true, receiving: true,
      state: 3, clickMode: true, mode: 'minimap',
      protection: { ok: true, error: 'partial' }, elevation: { self: true, game: null },
    });
    expect(parseInputStatus({
      armed: false, chord: 'Ctrl', chordMask: 2, healthy: false, receiving: false,
      state: 1, clickMode: false, protectionOk: false, elevation: null,
    })).toEqual({
      armed: false, clickChord: 'Ctrl', clickChordMask: 2, healthy: false, receiving: false,
      state: 1, clickMode: false, protection: { ok: false }, elevation: null,
    });
    expect(parseInputStatus({ armed: 'yes' })).toBeNull();
    expect(parseInputStatus({ clickChordMask: 1.5 })).toBeNull();
    expect(parseInputStatus({ mode: 'other' })).toBeNull();
    expect(parseInputStatus({ protection: { ok: true, error: 4 } })).toBeNull();
    expect(parseInputStatus(null)).toBeNull();
  });

  it('resolves initial shortcut payloads and applies shortcut transitions', () => {
    expect(resolveInitialShortcut(null)).toEqual({ input: null, shortcut: null });
    const resolved = resolveInitialShortcut({
      shortcuts: { toggle: 'Ctrl+Alt+O', quit: 'Ctrl+Alt+Q' },
      input: { clickChord: 'Ctrl', clickMode: true, armed: true },
    });
    expect(resolved.input).toMatchObject({ clickChord: 'Ctrl', clickMode: true, armed: true });
    expect(resolved.shortcut).toEqual({ toggle: 'Ctrl+Alt+O', quit: 'Ctrl+Alt+Q', chord: 'Ctrl' });
    expect(resolveInitialShortcut({ shortcuts: { toggle: 'Ctrl+O', quit: 4 }, input: { clickChord: 5 } }))
      .toEqual({ input: null, shortcut: { toggle: 'Ctrl+O', quit: '', chord: 'Shift' } });
    let ui = shortcutsReducer(INITIAL_SHORTCUTS_UI, { type: 'initial', input: resolved.input, shortcut: resolved.shortcut });
    expect(ui).toMatchObject({ toggle: 'Ctrl+Alt+O', quit: 'Ctrl+Alt+Q', saved: { clickChord: 'Ctrl' } });
    ui = shortcutsReducer(ui, { type: 'toggleBit', bit: 1, on: true });
    expect(ui.mask).toBe(ui.mask | 1);
    ui = shortcutsReducer(ui, { type: 'toggleBit', bit: 1, on: false });
    expect(ui.mask & 1).toBe(0);
    ui = shortcutsReducer(ui, { type: 'failed', message: 'boom' });
    expect(ui).toMatchObject({ failed: true, message: 'boom' });
    ui = shortcutsReducer(ui, { type: 'success', message: 'ok', mask: 2 });
    expect(ui).toMatchObject({ failed: false, message: 'ok', mask: 2 });
  });
});
