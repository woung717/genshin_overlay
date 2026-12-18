// storeSync 테스트 공용 fake bridge·store 초기화 하네스.
import { useApp } from '../../../src/store';
import type { WirableBridge } from '../../../src/overlay/storeSync';
import type { InputApi, OverlayInputStatePayload } from '../../../electron/preload';

type Cb = (v: unknown) => void;
type Unsub = () => void;

export interface FakeBridgeState {
  listeners: { channel: string; cb: Cb }[];
  handlers: Map<string, Cb[]>;
  invokeHandlers: Map<string, () => unknown>;
}

function makeFakeBridge(): { bridge: WirableBridge; state: FakeBridgeState } {
  const state: FakeBridgeState = { listeners: [], handlers: new Map(), invokeHandlers: new Map() };
  const reg = <T = unknown>(channel: string) => (cb: (v: T) => void): Unsub => {
    const listener: Cb = (v) => cb(v as T);
    const entry = { channel, cb: listener };
    state.listeners.push(entry);
    state.handlers.set(channel, [...(state.handlers.get(channel) ?? []), listener]);
    return () => {
      state.listeners.length = 0;
      state.listeners.push(...state.listeners.filter((l2) => l2 !== entry));
      state.handlers.set(channel, (state.handlers.get(channel) ?? []).filter((c) => c !== listener));
    };
  };
  const input: Partial<InputApi> = {
    onProfile: reg('profile:changed'),
    onGameWindows: reg('game:windows'),
    onCapture: reg('capture:status'),
    onMinimap: reg('minimap:state'),
    onCounts: reg('counts:set'),
    onState: reg<OverlayInputStatePayload>('overlay:state'),
    onCollapse: reg<boolean>('panel:collapse'),
    onSettings: reg('panel:settings'),
    onMarkers: reg('markers:set'),
    onFilters: reg('filters:set'),
    onPanelTab: reg('panel:tab'),
    onLocation: reg('engine:location'),
    onEngineStatus: reg('engine:status'),
    onGameContent: reg('game:content'),
    onMapState: reg('engine:map'),
    onHoyolabMap: reg('hoyolab_map:state'),
  };
  const invoke = <T = unknown>(channel: string, _payload?: unknown): Promise<T> =>
    Promise.resolve((state.invokeHandlers.get(channel) ?? (() => null))() as T);
  return { bridge: { invoke, input }, state };
}

export const { bridge, state } = makeFakeBridge();

export async function settleAsync(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

export function push(channel: string, v: unknown): void {
  for (const cb of state.handlers.get(channel) ?? []) cb(v);
}

export const SNAPSHOT: Record<string, unknown> = {
  engine: { state: 'tracking', detail: 'zoom=3' },
  map: { open: true, located: true, zoom: 3, floor: null, map_id: null },
  sync: { state: 'ready', account: null, account_known: false, last_error: null, pending_writes: 0, interval_missing: null },
  filters: { 1: false },
  collapsed: true,
  panel: { opacity: 0.7, markerSize: 1.2, hideCollected: false },
};
export const SNAPSHOT_MARKERS = [{ map_id: 2, point_id: 1, label_id: 4, x: 10, y: 20, collected: false, favorite: false }];
export const SNAPSHOT_LABELS = [{ label_id: 4, name: '모험', parent_id: 0 }];

export function resetInvoke(defaults: { snapshot?: Record<string, unknown>; markers?: unknown[]; labels?: unknown[] } = {}): void {
  state.invokeHandlers.set('state:get', () => 'snapshot' in defaults ? defaults.snapshot ?? null : SNAPSHOT);
  state.invokeHandlers.set('markers:current', () => 'markers' in defaults ? defaults.markers ?? [] : SNAPSHOT_MARKERS);
  state.invokeHandlers.set('labels:list', () => 'labels' in defaults ? defaults.labels ?? [] : SNAPSHOT_LABELS);
}

export function resetStore(): void {
  useApp.setState({
    engine: { state: 'idle', detail: '' },
    map: { open: false, located: false, zoom: null, floor: null, map_id: null },
    sync: { state: 'disconnected', account: null, account_known: false, last_error: null, pending_writes: 0, interval_missing: null },
    hoyolabMap: { enabled: false, open: false, visible: false, follow: true, manager_open: false, manager_visible: false, manager_ready: false, manager_loading: false, manager_error: null, opacity: 0.8, account: null, account_name: null, session_source: null, page_ready: false, tracking: false, interaction: false, map_id: null, floor: null, last_center_at: null, last_error: null, bounds: null },
    filters: {},
    labels: [],
    markers: [],
    collapsed: false,
    panel: { opacity: 0.9, markerSize: 1.0, hideCollected: false },
    counts: null,
    armed: false,
  });
}
