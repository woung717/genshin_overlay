// Pixi 애플리케이션 수명주기, 마커 풀 그리기, per-frame shift, 히트 가시성/클릭 판정.
import { useEffect, useLayoutEffect, useRef, type MutableRefObject } from 'react';
import { Application, Container, Texture } from 'pixi.js';
import 'pixi.js/unsafe-eval';
import { bridge } from '../../bridge';
import { useApp, type MarkerItem, type OverlayPanelState } from '../../store';
import { IconTextureCache } from '../iconAssets';
import { markerMetrics } from '../../../electron/map/marker-sizing';
import {
  computeMarkerVisibility, markerKey, parseMarkersShift, pickClickedMarker,
  type Shift,
} from '../model/markerCanvasModel';
import { updateMarkerPool, type MarkerPoolItem } from '../canvas/markerDrawing';
import { PIXI_RENDER_ACK_INTERVAL_MS, PIXI_INIT_TIMEOUT_MS } from '../../time';
import { createPixiTeardown, startGuardedPixiInit } from '../model/pixiLifecycle';
import { invokeFailureMessage } from '../../control/model/controlActions';

interface EngineRuntime {
  app: Application | null;
  container: Container | null;
  pool: Map<string, MarkerPoolItem>;
  hitEls: Map<string, HTMLDivElement>;
  visible: Map<string, boolean>;
  iconCache: IconTextureCache<Texture> | null;
  lastAck: number;
}

interface EngineLatest {
  markers: MarkerItem[];
  panel: OverlayPanelState;
  zoomScale: number;
  minimap: boolean;
  onShiftChanged: () => void;
}

function createRuntime(): EngineRuntime {
  return {
    app: null, container: null, pool: new Map(), hitEls: new Map(),
    visible: new Map(), iconCache: null, lastAck: 0,
  };
}

// Pixi 티커는 초기화에 멈춘다(상시 렌더링 방지). 화면이 실제로 바뀐
// 지점(마커 재조정·시프트·리사이즈)에서만 한 프레임 그린다.
function renderScene(runtime: EngineRuntime): void {
  const app = runtime.app;
  if (app) app.renderer.render(app.stage);
}

function syncMarkerVisibility(runtime: EngineRuntime, latest: EngineLatest, shift: Shift, force = false): void {
  const circle = latest.minimap ? useApp.getState().minimap.circle : null;
  const next = computeMarkerVisibility(latest.markers, shift, latest.minimap, circle, latest.panel.markerSize);
  for (const [key, visible] of next) {
    if (!force && runtime.visible.get(key) === visible) continue;
    const item = runtime.pool.get(key);
    if (item) item.holder.visible = visible;
    const el = runtime.hitEls.get(key);
    if (el) el.style.visibility = visible ? '' : 'hidden';
  }
  runtime.visible = next;
}

function applySceneShift(
  runtime: EngineRuntime,
  latest: EngineLatest,
  hitLayerRef: MutableRefObject<HTMLDivElement | null>,
  shiftRef: MutableRefObject<Shift>,
  x: number,
  y: number,
): void {
  const previous = shiftRef.current;
  shiftRef.current = { x, y };
  if (previous.x !== x || previous.y !== y) latest.onShiftChanged();
  const container = runtime.container;
  if (container) container.position.set(x, y);
  const layer = hitLayerRef.current;
  if (layer) layer.style.transform = `translate3d(${x}px, ${y}px, 0)`;
  syncMarkerVisibility(runtime, latest, shiftRef.current);
  renderScene(runtime);
}

function drawScene(runtime: EngineRuntime, latest: EngineLatest, shiftRef: MutableRefObject<Shift>): void {
  const container = runtime.container;
  if (!container) return;
  const started = performance.now();
  updateMarkerPool({
    container,
    pool: runtime.pool,
    markers: latest.markers,
    panel: latest.panel,
    minimap: latest.minimap,
    zoomScale: latest.zoomScale,
    iconCache: runtime.iconCache,
  });
  syncMarkerVisibility(runtime, latest, shiftRef.current, true);
  const captured_at = useApp.getState().map.captured_at;
  if (captured_at && performance.now() - runtime.lastAck > PIXI_RENDER_ACK_INTERVAL_MS) {
    runtime.lastAck = performance.now();
    const render_ms = performance.now() - started;
    requestAnimationFrame(() => {
      void invokeFailureMessage(
        bridge.invoke,
        'performance:rendered',
        {
          captured_at, render_ms,
          pixi_renderer: runtime.app ? String(runtime.app.renderer.name) : undefined,
        },
        '렌더링 성능 보고 실패',
      ).then((failure) => {
        if (failure) useApp.getState().setActionError(failure);
      });
    });
  }
  renderScene(runtime);
}

// 마운트/언마운트 + 비동기 init 취소 리소스 정리 + host 크기 추적.
function mountPixiEngine(params: {
  runtime: EngineRuntime;
  pixiHostRef: MutableRefObject<HTMLDivElement | null>;
  hitLayerRef: MutableRefObject<HTMLDivElement | null>;
  latestRef: MutableRefObject<EngineLatest>;
  shiftRef: MutableRefObject<Shift>;
}): () => void {
  const { runtime, pixiHostRef, hitLayerRef, latestRef, shiftRef } = params;
  let cancelled = false;
  let mounted = false;
  let ro: ResizeObserver | undefined;
  let redrawScheduled = false;
  const app = new Application();
  const teardown = createPixiTeardown(app);
  runtime.iconCache = new IconTextureCache(async (url) => {
    const image = new Image();
    image.decoding = 'async';
    image.src = url;
    await image.decode();
    return Texture.from(image);
  }, (texture) => texture.destroy(true), () => {
    if (cancelled || redrawScheduled) return;
    redrawScheduled = true;
    requestAnimationFrame(() => {
      redrawScheduled = false;
      if (!cancelled) drawScene(runtime, latestRef.current, shiftRef);
    });
  });
  const syncSize = (): void => {
    const host = pixiHostRef.current;
    const w = host ? Math.max(1, host.clientWidth || window.innerWidth) : window.innerWidth;
    const h = host ? Math.max(1, host.clientHeight || window.innerHeight) : window.innerHeight;
    runtime.app?.renderer.resize(w, h);
    renderScene(runtime);
  };
  const initGuard = startGuardedPixiInit({
    app,
    initOptions: {
      backgroundAlpha: 0,
      antialias: true,
      preference: 'webgl',
      // host content bounds + DPR을 그대로 따른다(autoDensity로 CSS 크기 유지).
      resolution: window.devicePixelRatio || 1,
      autoDensity: true,
      resizeTo: pixiHostRef.current ?? window,
    },
    timeoutMs: PIXI_INIT_TIMEOUT_MS,
    teardown,
    onReady: () => {
      const host = pixiHostRef.current;
      if (!host) return false;
      mounted = true;
      host.appendChild(app.canvas);
      runtime.app = app;
      // 상시 렌더링 대신 변경 시점에만 그린다(renderScene). WebGL 폴백이
      // Canvas2D였는지 이름으로 남겨 GPU 진단 로그에 쓰인다.
      app.ticker.stop();
      console.info('overlay pixi renderer:', app.renderer.name, 'type:', app.renderer.type);
      app.canvas.style.position = 'absolute';
      app.canvas.style.inset = '0';
      app.canvas.style.pointerEvents = 'none';
      const c = new Container();
      app.stage.addChild(c);
      runtime.container = c;
      // resizeTo(window/element)가 초기 크기에 맞춰 캔버스 크기를 설정 — overlay 창 컨텐츠 bounds.
      syncSize();
      if (typeof ResizeObserver !== 'undefined') {
        ro = new ResizeObserver(syncSize);
        ro.observe(host);
      }
      window.addEventListener('resize', syncSize);
      applySceneShift(runtime, latestRef.current, hitLayerRef, shiftRef, shiftRef.current.x, shiftRef.current.y);
      drawScene(runtime, latestRef.current, shiftRef);
      // selftest/probe: Pixi renderer 증거를 제공한다(DOM과 별개).
      const w = window as unknown as Record<string, unknown>;
      w.__pixi_state = () => {
        const c2 = runtime.container;
        const loadedIcon = [...runtime.pool.values()].find((item) => item.icon.visible)?.icon;
        return {
          cssW: app.canvas.clientWidth,
          cssH: app.canvas.clientHeight,
          backingW: app.canvas.width,
          backingH: app.canvas.height,
          resolution: app.renderer.resolution,
          rendererName: app.renderer.name,
          rendererType: app.renderer.type,
          tickerStarted: app.ticker.started,
          iconSprites: [...runtime.pool.values()].filter((item) => item.icon.visible && item.holder.visible).length,
          markerDiameter: markerMetrics(latestRef.current.panel.markerSize, latestRef.current.zoomScale).radius * 2,
          iconExtent: loadedIcon ? Math.max(loadedIcon.width, loadedIcon.height) : 0,
          shiftX: c2?.x ?? 0, shiftY: c2?.y ?? 0,
          children: c2 ? c2.children.map((ch) => ({ x: ch.x, y: ch.y })) : [],
        };
      };
      return true;
    },
    onError: (error) => { console.warn('overlay pixi init failed:', error); },
  });
  return () => {
    cancelled = true;
    initGuard.cancel();
    try { ro?.disconnect(); } catch { /* noop */ }
    window.removeEventListener('resize', syncSize);
    runtime.app = null;
    runtime.container = null;
    runtime.pool.clear();
    runtime.hitEls.clear();
    runtime.visible.clear();
    shiftRef.current = { x: 0, y: 0 };
    if (mounted) teardown.teardownMounted();
    runtime.iconCache?.close();
    runtime.iconCache = null;
  };
}

export interface MarkerEngineApi {
  pixiHostRef: MutableRefObject<HTMLDivElement | null>;
  hitLayerRef: MutableRefObject<HTMLDivElement | null>;
  hitEls: Map<string, HTMLDivElement>;
  mapAnchorRadius: number;
  clickedMarker: (m: MarkerItem, e: { clientX: number; clientY: number }) => MarkerItem;
}

export function useMarkerEngine(params: {
  markers: MarkerItem[];
  panel: OverlayPanelState;
  zoomScale: number;
  minimap: boolean;
  shiftRef: MutableRefObject<Shift>;
  onShiftChanged: () => void;
}): MarkerEngineApi {
  const { markers, panel, zoomScale, minimap, shiftRef, onShiftChanged } = params;
  const runtimeRef = useRef<EngineRuntime>(createRuntime());
  const latestRef = useRef<EngineLatest>({ markers, panel, zoomScale, minimap, onShiftChanged });
  const pixiHostRef = useRef<HTMLDivElement | null>(null);
  const hitLayerRef = useRef<HTMLDivElement | null>(null);
  latestRef.current = { markers, panel, zoomScale, minimap, onShiftChanged };

  // 마커 로스터가 바뀌면 좌표 기준(원점)이 새 플레이어 위치이므로 shift를 0으로 되돌린다.
  // paint 전에 처리해야 새 좌표에 이전 shift가 한 프레임 적용되는 튐이 없다.
  useLayoutEffect(() => {
    const runtime = runtimeRef.current;
    applySceneShift(runtime, latestRef.current, hitLayerRef, shiftRef, 0, 0);
    drawScene(runtime, latestRef.current, shiftRef);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [markers]);
  useEffect(() => {
    drawScene(runtimeRef.current, latestRef.current, shiftRef);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panel, zoomScale, minimap]);

  // per-frame 경량 shift: React/Zustand를 거치지 않고 Pixi 컨테이너와 DOM 히트
  // 레이어를 함께 이동한다. 마커 목록은 로스터가 실제로 바뀔 때만 갱신된다.
  useEffect(() => {
    const off = bridge.input.onMarkersShift?.((v) => {
      const s = parseMarkersShift(v);
      if (s) applySceneShift(runtimeRef.current, latestRef.current, hitLayerRef, shiftRef, s.x, s.y);
    });
    return () => { off?.(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => mountPixiEngine({ runtime: runtimeRef.current, pixiHostRef, hitLayerRef, latestRef, shiftRef }), []);

  const mapAnchorRadius = markerMetrics(panel.markerSize, zoomScale).radius;

  return {
    pixiHostRef,
    hitLayerRef,
    hitEls: runtimeRef.current.hitEls,
    mapAnchorRadius,
    clickedMarker: (m, e) => {
      const latest = latestRef.current;
      return pickClickedMarker(m, latest.markers, latest.minimap, shiftRef.current, latest.panel.markerSize, runtimeRef.current.visible, { x: e.clientX, y: e.clientY });
    },
  };
}
