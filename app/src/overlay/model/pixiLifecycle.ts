// Pixi 앱 초기화·타임아웃·파괴를 한 번만 수행하도록 조율하는 수명주기 가드.
export interface DisposablePixiApp {
  init(options: unknown): Promise<void>;
  destroy(...args: unknown[]): unknown;
}

export interface PixiTeardown {
  teardownFull: () => void;
  teardownMounted: () => void;
  isDestroyed: () => boolean;
}

interface TeardownState {
  destroyed: boolean;
  app: DisposablePixiApp;
}

function destroyPixiOnce(state: TeardownState, args: unknown[]): void {
  if (state.destroyed) return;
  state.destroyed = true;
  try {
    state.app.destroy(...args);
  } catch {
    /* 이미 파기된 인스턴스 */
  }
}

export function createPixiTeardown(app: DisposablePixiApp): PixiTeardown {
  const state: TeardownState = { destroyed: false, app };
  return {
    teardownFull: () => destroyPixiOnce(state, [false, { children: true, texture: true, textureSource: true }]),
    teardownMounted: () => destroyPixiOnce(state, [{ removeView: true }, { children: true }]),
    isDestroyed: () => state.destroyed,
  };
}

export interface PixiInitGuardOptions {
  app: DisposablePixiApp;
  initOptions: unknown;
  timeoutMs: number;
  teardown: PixiTeardown;
  /** true를 반환하면 마운트 성공, false면 즉시 파기한다. */
  onReady: () => boolean;
  onError?: (error: unknown) => void;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
}

export interface PixiInitGuard {
  cancel: () => void;
  isCancelled: () => boolean;
  isSettled: () => boolean;
}

interface PixiInitState {
  app: DisposablePixiApp;
  timeoutMs: number;
  teardown: PixiTeardown;
  onReady: () => boolean;
  onError?: (error: unknown) => void;
  clearTimer: (timer: ReturnType<typeof setTimeout>) => void;
  cancelled: boolean;
  settled: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
}

function clearGuardTimer(state: PixiInitState): void {
  if (state.timer === undefined) return;
  state.clearTimer(state.timer);
  state.timer = undefined;
}

function cancelGuard(state: PixiInitState): void {
  state.cancelled = true;
  clearGuardTimer(state);
}

function failGuardInit(state: PixiInitState, error: unknown): void {
  state.settled = true;
  clearGuardTimer(state);
  if (state.onError) state.onError(error);
  state.teardown.teardownFull();
}

function resolveGuardInit(state: PixiInitState): void {
  state.settled = true;
  clearGuardTimer(state);
  if (state.cancelled) {
    state.teardown.teardownFull();
    return;
  }
  if (!state.onReady()) state.teardown.teardownFull();
}

function guardTimedOut(state: PixiInitState): void {
  state.timer = undefined;
  if (state.settled || state.teardown.isDestroyed()) return;
  // init 약속이 아직 settle되지 않았으면 then/catch에서 정확히 한 번만 파기한다.
  state.cancelled = true;
}

/** 비동기 init을 추적해 타임아웃·해제·거부 경로에서도 파괴가 한 번만 일어나게 한다. */
export function startGuardedPixiInit(options: PixiInitGuardOptions): PixiInitGuard {
  const setTimer = options.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((timer: ReturnType<typeof setTimeout>) => clearTimeout(timer));
  const state: PixiInitState = {
    app: options.app,
    timeoutMs: options.timeoutMs,
    teardown: options.teardown,
    onReady: options.onReady,
    onError: options.onError,
    clearTimer,
    cancelled: false,
    settled: false,
    timer: undefined,
  };
  const result: PixiInitGuard = {
    cancel: () => cancelGuard(state),
    isCancelled: () => state.cancelled,
    isSettled: () => state.settled,
  };
  let initPromise: Promise<void>;
  try {
    initPromise = Promise.resolve(state.app.init(options.initOptions));
  } catch (error) {
    failGuardInit(state, error);
    return result;
  }
  void initPromise.then(() => resolveGuardInit(state), (error) => failGuardInit(state, error));
  state.timer = setTimer(() => guardTimedOut(state), state.timeoutMs);
  return result;
}
