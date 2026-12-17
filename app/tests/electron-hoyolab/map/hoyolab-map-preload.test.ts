// HoYoLAB 지도/관리 창 preload의 origin 검증과 postMessage/IPC 전달 계약 검증.
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  ipcRenderer: {
    send: vi.fn(),
    on: vi.fn(),
  },
}));

vi.mock('electron', () => ({ ipcRenderer: mocks.ipcRenderer }));

const ALLOWED_ORIGIN = 'https://act.hoyolab.com';
const EXAMPLE_ORIGIN = 'https://example.com';
const EVIL_ORIGIN = 'https://evil.example';

type MessageListener = (event: {
  origin: string;
  source: unknown;
  data?: unknown;
}) => void;
type IpcListener = (event: unknown, value: unknown) => void;

interface PreloadHarness {
  windowObject: {
    addEventListener: ReturnType<typeof vi.fn>;
    postMessage: ReturnType<typeof vi.fn>;
  };
  posted: Array<{ message: unknown; targetOrigin: unknown }>;
  dispatchMessage: (event: Parameters<MessageListener>[0]) => void;
  ipcListener: (channel: string) => IpcListener;
}

let activeListeners: MessageListener[] = [];
let activePosted: Array<{ message: unknown; targetOrigin: unknown }> = [];
let activeIpcHandlers = new Map<string, IpcListener>();

function registerMessageListener(type: string, listener: MessageListener): void {
  if (type === 'message') activeListeners.push(listener);
}

function recordWindowMessage(message: unknown, targetOrigin: unknown): void {
  activePosted.push({ message, targetOrigin });
}

function dispatchActiveMessage(event: Parameters<MessageListener>[0]): void {
  for (const listener of activeListeners) listener(event);
}

function getActiveIpcListener(channel: string): IpcListener {
  const listener = activeIpcHandlers.get(channel);
  if (!listener) throw new Error(`missing ipc listener: ${channel}`);
  return listener;
}

async function loadPreload(origin = ALLOWED_ORIGIN): Promise<PreloadHarness> {
  activeListeners = [];
  activePosted = [];
  activeIpcHandlers = new Map();
  const windowObject = {
    addEventListener: vi.fn(registerMessageListener),
    postMessage: vi.fn(recordWindowMessage),
  };
  vi.stubGlobal('window', windowObject);
  vi.stubGlobal('location', { origin });
  mocks.ipcRenderer.send.mockReset();
  mocks.ipcRenderer.on.mockReset();
  vi.resetModules();
  await import('../../../electron/hoyolab-map-preload');
  for (const call of mocks.ipcRenderer.on.mock.calls) {
    const channel = String(call[0]);
    const listener = call[1] as IpcListener;
    activeIpcHandlers.set(channel, listener);
  }
  return {
    windowObject,
    posted: activePosted,
    dispatchMessage: dispatchActiveMessage,
    ipcListener: getActiveIpcListener,
  };
}

function pageMessage(data: Record<string, unknown>, overrides: Partial<{ origin: string; source: unknown }> = {}) {
  return {
    origin: overrides.origin ?? ALLOWED_ORIGIN,
    source: overrides.source,
    data: { __genshinOverlayHoyolab: true, ...data },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('HoYoLAB 지도 preload', () => {
  it('허용 origin이 아니면 페이지 메시지도 메인 이벤트도 전달하지 않는다', async () => {
    const harness = await loadPreload(EXAMPLE_ORIGIN);
    expect(harness.windowObject.addEventListener).toHaveBeenCalledWith('message', expect.any(Function));

    harness.dispatchMessage(pageMessage({ type: 'collapse_toggle' }, { source: harness.windowObject }));
    harness.dispatchMessage(pageMessage({ type: 'marker_context', map_id: 2, point_id: 101 }, { origin: EXAMPLE_ORIGIN, source: harness.windowObject }));
    expect(mocks.ipcRenderer.send).not.toHaveBeenCalled();

    const collapseState = harness.ipcListener('hoyolab_map:collapse_state');
    collapseState({}, { type: 'collapse_state', collapsed: true, hidden: false });
    const markerState = harness.ipcListener('hoyolab_map:marker_state');
    markerState({}, { type: 'marker_state', point_id: 101, favorite: true });
    expect(harness.posted).toEqual([]);
  });

  it('origin/source/플래그가 맞는 collapse_toggle만 메인으로 보낸다', async () => {
    const harness = await loadPreload();
    harness.dispatchMessage(pageMessage({ type: 'collapse_toggle' }, { source: harness.windowObject }));
    expect(mocks.ipcRenderer.send).toHaveBeenCalledTimes(1);
    expect(mocks.ipcRenderer.send).toHaveBeenCalledWith('hoyolab_map:collapse_toggle');

    harness.dispatchMessage(pageMessage({ type: 'collapse_toggle' }, { source: {} }));
    harness.dispatchMessage(pageMessage({ type: 'collapse_toggle' }, { origin: EVIL_ORIGIN, source: harness.windowObject }));
    harness.dispatchMessage({ origin: ALLOWED_ORIGIN, source: harness.windowObject, data: { type: 'collapse_toggle' } });
    expect(mocks.ipcRenderer.send).toHaveBeenCalledTimes(1);
  });

  it('labels_changed는 검증된 leaf/그룹 행만 전달하고 빈/잘못된 행은 버린다', async () => {
    const harness = await loadPreload();
    harness.dispatchMessage(pageMessage({
      type: 'labels_changed',
      labels: [{ label_id: 31, visible: true }, { label_id: 32, visible: false }],
      groups: [{ label_id: 3, visible: false }],
      page_map_id: '2',
      baseline: true,
      extra: 'ignored',
    }, { source: harness.windowObject }));
    expect(mocks.ipcRenderer.send).toHaveBeenCalledWith('hoyolab_map:labels_changed', {
      type: 'labels_changed',
      labels: [{ label_id: 31, visible: true }, { label_id: 32, visible: false }],
      groups: [{ label_id: 3, visible: false }],
      page_map_id: 2,
      baseline: true,
    });

    mocks.ipcRenderer.send.mockClear();
    harness.dispatchMessage(pageMessage({ type: 'labels_changed', labels: [], groups: [] }, { source: harness.windowObject }));
    harness.dispatchMessage(pageMessage({ type: 'labels_changed', labels: [{ label_id: -1, visible: true }] }, { source: harness.windowObject }));
    harness.dispatchMessage(pageMessage({
      type: 'labels_changed',
      labels: [{ label_id: 31, visible: true }],
      groups: [{ label_id: 3, visible: 'nope' }],
    }, { source: harness.windowObject }));
    expect(mocks.ipcRenderer.send).not.toHaveBeenCalled();

    harness.dispatchMessage(pageMessage({
      type: 'labels_changed',
      labels: [{ label_id: 31, visible: true }],
      page_map_id: 'bad',
      baseline: 'yes',
    }, { source: harness.windowObject }));
    expect(mocks.ipcRenderer.send).toHaveBeenCalledWith('hoyolab_map:labels_changed', {
      type: 'labels_changed',
      labels: [{ label_id: 31, visible: true }],
      groups: [],
      page_map_id: null,
      baseline: false,
    });
  });

  it('메인에서 내려온 collapse_state/marker_state는 허용 origin일 때만 페이지로 보낸다', async () => {
    const harness = await loadPreload();
    const collapseState = harness.ipcListener('hoyolab_map:collapse_state');
    collapseState({}, { type: 'collapse_state', collapsed: true, hidden: false });
    expect(harness.posted).toContainEqual({
      message: { __genshinOverlayHoyolab: true, type: 'collapse_state', collapsed: true, hidden: false },
      targetOrigin: ALLOWED_ORIGIN,
    });
    const markerState = harness.ipcListener('hoyolab_map:marker_state');
    markerState({}, { type: 'marker_state', point_id: 101, favorite: true });
    expect(harness.posted).toContainEqual({
      message: { __genshinOverlayHoyolab: true, type: 'marker_state', point_id: 101, favorite: true },
      targetOrigin: ALLOWED_ORIGIN,
    });
  });

  it('검증된 marker_context만 메인으로 보내고 잘못된 좌표는 버린다', async () => {
    const harness = await loadPreload();
    harness.dispatchMessage(pageMessage({ type: 'marker_context', map_id: 2, point_id: 101 }, { source: harness.windowObject }));
    expect(mocks.ipcRenderer.send).toHaveBeenCalledWith('hoyolab_map:marker_input', {
      type: 'marker_context',
      map_id: 2,
      point_id: 101,
    });
    mocks.ipcRenderer.send.mockClear();
    harness.dispatchMessage(pageMessage({ type: 'marker_context', map_id: 0, point_id: 101 }, { source: harness.windowObject }));
    harness.dispatchMessage(pageMessage({ type: 'marker_context', map_id: 2, point_id: -1 }, { source: harness.windowObject }));
    expect(mocks.ipcRenderer.send).not.toHaveBeenCalled();
  });

  it('검증된 pin_changed만 선택 메타와 함께 메인으로 보낸다', async () => {
    const harness = await loadPreload();
    harness.dispatchMessage(pageMessage({
      type: 'pin_changed', map_id: 2, point_id: 101, marked: true, record_id: 1101, label_id: 46,
    }, { source: harness.windowObject }));
    expect(mocks.ipcRenderer.send).toHaveBeenCalledWith('hoyolab_map:pin_changed', {
      type: 'pin_changed', map_id: 2, point_id: 101, marked: true, record_id: 1101, label_id: 46,
    });
    mocks.ipcRenderer.send.mockClear();
    harness.dispatchMessage(pageMessage({ type: 'pin_changed', map_id: 2, point_id: 101, marked: 'yes' }, { source: harness.windowObject }));
    expect(mocks.ipcRenderer.send).not.toHaveBeenCalled();
  });
});
