// HoYoLAB 페이지 브리지 스크립트 테스트 공용 fake page/Leaflet 도우미.
import { vi } from 'vitest';
import { buildHoyolabPageBridgeScript } from '../../../electron/hoyolab/hoyolab-map';
import { HOYOLAB_ORIGIN, DETAIL_IMAGE_URL } from './hoyolab-map-test-constants';

export interface FakeListener { type: string; fn: (event: Record<string, unknown>) => void }

interface TestFilterLeaf { layerVisible?: boolean }
interface TestFilterGroup { children?: TestFilterLeaf[] }
interface TestFilterPanel { filteredMarkerTypesData?: TestFilterGroup[] }

export function filterLeaf(panel: TestFilterPanel, groupIndex: number, childIndex: number): TestFilterLeaf {
  const child = panel.filteredMarkerTypesData?.[groupIndex]?.children?.[childIndex];
  if (!child) throw new Error(`missing filter panel leaf ${groupIndex}:${childIndex}`);
  return child;
}

export function dispatchPointerDown(listeners: FakeListener[]): void {
  const down = listeners.find((listener) => listener.type === 'pointerdown');
  if (!down) throw new Error('pointerdown listener missing');
  down.fn({});
}

export function installFakePage(options: { mapId?: number; paused?: boolean; withFilterPanel?: boolean; withWatch?: boolean; throwingChild?: boolean; withPinStore?: boolean; rootInitiallyMissing?: boolean; fetch?: (url: string, init?: RequestInit) => Promise<unknown> } = {}) {
  const listeners: FakeListener[] = [];
  const posts: unknown[] = [];
  const setView = vi.fn();
  const closePopup = vi.fn();
  const replace = vi.fn();
  const toggleLayer = vi.fn(async (node: { layerVisible?: boolean }, visible?: boolean) => {
    node.layerVisible = visible ?? !node.layerVisible;
  });
  const panel = {
    filteredMarkerTypesData: [
      { id: 3, name: '전사', children: [
        { id: 31, name: '상자', parent_id: 3, point_count: 5, layerVisible: true },
        { id: 32, name: '신상', parent_id: 3, point_count: 2, layerVisible: false },
        { id: 33, name: '미로드', parent_id: 3, point_count: 1 },
      ] },
      { id: 8, name: '월드', children: [
        { id: 81, name: '월드 퀘스트', parent_id: 8, point_count: 7, layerVisible: true },
      ] },
    ],
    toggleLayer,
  };
  const watchCallbacks: Array<() => void> = [];
  if (options.withWatch) {
    (panel as unknown as Record<string, unknown>).$watch = vi.fn((_expression: string, callback: () => void) => {
      watchCallbacks.push(callback);
    });
  }
  const router = { currentRoute: { params: { mapId: String(options.mapId ?? 2) }, query: { shown_types: '' } }, replace };
  const markerState = { marked: false };
  const marker = {
    getLatLng: () => ({ lat: 300, lng: 400 }),
    options: { state: 'selected', opacity: 1 },
    get marked() { return markerState.marked; },
    setMarkedState: vi.fn((kind: string) => { markerState.marked = kind === 'marked'; }),
    setOpacity: vi.fn((value: number) => { marker.options.opacity = value; }),
  };
  const marker2State = { marked: false };
  const marker2 = {
    getLatLng: () => ({ lat: 0, lng: 0 }),
    options: { state: 'selected', opacity: 1 },
    get marked() { return marker2State.marked; },
    setMarkedState: vi.fn((kind: string) => { marker2State.marked = kind === 'marked'; }),
    setOpacity: vi.fn((value: number) => { marker2.options.opacity = value; }),
  };
  const mapHandlers: Record<string, Array<(event: Record<string, unknown>) => void>> = {};
  const component = {
    currentMapId: options.mapId ?? 2,
    map: {
      setView,
      closePopup,
      getZoom: () => -3,
      on: (type: string, fn: (event: Record<string, unknown>) => void) => {
        (mapHandlers[type] ??= []).push(fn);
        return component.map;
      },
      fire: (type: string, event: Record<string, unknown>) => {
        for (const fn of mapHandlers[type] ?? []) fn(event);
        return component.map;
      },
      getContainer: () => ({
        getBoundingClientRect: () => ({ left: 0, top: 0 }),
        clientWidth: 800,
        clientHeight: 600,
      }),
      latLngToContainerPoint: (ll: { lat: number; lng: number }) => ({ x: ll.lng, y: ll.lat }),
    },
    markerList: [{ id: 101, label_id: 1, marker }, { id: 102, label_id: 1, marker: marker2 }],
  };
  const throwingChild: Record<string, unknown> = {};
  if (options.throwingChild) {
    Object.defineProperty(throwingChild, '$children', { get() { throw new Error('사이클 getter 오류'); } });
  }
  const pinSubscribers: Array<(mutation: { type: string }, state: unknown) => void> = [];
  const pinStore = {
    state: { markPointList: [{ point_id: 101 }] as Array<{ point_id: number }> },
    getters: { markedMarkerOpacity: 0.3 },
    subscribe: vi.fn((fn: (mutation: { type: string }, state: unknown) => void) => {
      pinSubscribers.push(fn);
      return () => undefined;
    }),
    commit: (type: string, payload: Array<{ point_id: number }>) => {
      pinStore.state.markPointList = payload;
      for (const fn of pinSubscribers) fn({ type }, pinStore.state);
    },
  };
  const root = {
    $router: router,
    $children: [
      component,
      ...(options.throwingChild ? [throwingChild] : []),
      ...(options.withFilterPanel ? [panel] : []),
    ],
    $store: options.withPinStore ? pinStore : {},
  };
  const rootRef: { current: Record<string, unknown> | null } = { current: options.rootInitiallyMissing ? null : root };
  const elementsById = new Map<string, Record<string, unknown>>();
  const elementListeners = new WeakMap<Record<string, unknown>, Array<{ type: string; fn: (event: Record<string, unknown>) => void }>>();
  const appendChild = (parent: { children?: unknown[] }, child: unknown) => {
    if (parent.children) parent.children.push(child);
    const row = child as Record<string, unknown> | null;
    if (row && typeof row.id === 'string' && row.id) elementsById.set(row.id, row);
    return child;
  };
  const makeElement = (tag: string) => {
    const row: Record<string, unknown> = {
      tagName: tag.toUpperCase(),
      style: {},
      attributes: {} as Record<string, string>,
      children: [] as unknown[],
      isConnected: true,
      setAttribute(name: string, value: unknown) {
        (row.attributes as Record<string, string>)[name] = String(value);
      },
      getAttribute(name: string) {
        return (row.attributes as Record<string, string>)[name] ?? null;
      },
      addEventListener(type: string, fn: (event: Record<string, unknown>) => void) {
        const list = elementListeners.get(row) || [];
        list.push({ type, fn });
        elementListeners.set(row, list);
      },
      appendChild: (child: unknown) => appendChild(row as { children?: unknown[] }, child),
      querySelector: () => null,
      contains: () => false,
    };
    return row;
  };
  const classList = () => {
    const values = new Set<string>();
    return {
      add: (name: string) => { values.add(name); },
      remove: (name: string) => { values.delete(name); },
      contains: (name: string) => values.has(name),
    };
  };
  const fakeDocument = {
    querySelector: (selector: string) => selector === '#root' && rootRef.current ? { __vue__: rootRef.current } : null,
    addEventListener: (type: string, fn: (event: Record<string, unknown>) => void) => { listeners.push({ type, fn }); },
    getElementById: (id: string) => elementsById.get(id) ?? null,
    createElement: makeElement,
    body: { appendChild: (child: unknown) => appendChild({}, child), classList: classList() },
    head: { appendChild: (child: unknown) => appendChild({}, child) },
    documentElement: { appendChild: (child: unknown) => appendChild({}, child), classList: classList() },
  };
  const fakeWindow: Record<string, unknown> = {
    addEventListener: (type: string, fn: (event: Record<string, unknown>) => void) => { listeners.push({ type, fn }); },
    postMessage: (payload: unknown) => { posts.push(payload); },
    ...(options.fetch ? { fetch: options.fetch } : {}),
  };
  const fakeLocation = { origin: HOYOLAB_ORIGIN };
  const run = new Function('window', 'document', 'location', buildHoyolabPageBridgeScript());
  run(fakeWindow, fakeDocument, fakeLocation);
  const bridge = (fakeWindow as { __genshinOverlayHoyolab?: Record<string, (...args: unknown[]) => unknown> }).__genshinOverlayHoyolab;
  if (!bridge) throw new Error('bridge not installed');
  return {
    bridge, listeners, posts, setView, closePopup, replace, router, panel, toggleLayer, watchCallbacks, pinStore,
    marker, markerState, marker2, marker2State, window: fakeWindow, document: fakeDocument,
    mapHandlers,
    fireMap: (type: string, event: Record<string, unknown>) => {
      for (const fn of mapHandlers[type] ?? []) fn(event);
    },
    elementListeners: (el: Record<string, unknown>) => elementListeners.get(el) || [],
    mountRoot: () => { rootRef.current = root; },
  };
}

