// PixiJS 마커 렌더링 + DOM 히트 오버레이(클릭 대상 등록).
// - Pixi canvas는 pointer-events: none. 시각 전용.
// - 표시 크기·클릭 영역·HUD 클리핑은 공통 markerMetrics로 줌/수동 배율을 적용한다.
// - 입력 분류는 메인의 제스처 트래커(native 물리 버튼 비트 기반)가 결정한다.
//   renderer는 DOM 이벤트 종류만 전달하고 자체 추정(cb/ctrl 소스)으로는 변형하지 않는다.
//   → mac에서 Control+좌클릭이 contextmenu로 도착하는 경우에도 물리 좌클릭으로 올바르게 분류된다.
// - 좌클릭 = 수집(collected) 토글, 우클릭 = 로컬 즐겨찾기(favorite) 토글(같은 상호작용 1회 mutation).
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
// CSP가 unsafe-eval을 금지하므로 Pixi의 eval 기반 uniform sync를 polyfill로 대체한다.
import 'pixi.js/unsafe-eval';
import { Application, Container, Graphics, Sprite, Texture } from 'pixi.js';
import { bridge } from '../bridge';
import { useApp, type MarkerItem } from '../store';
import { recordPress, pressOf, pressDragged } from './press';
import { reconcileMarkers } from './markerPool';
import {IconTextureCache,markerIconPath} from './icon-assets';
import {markerMetrics,minimapMarkerMetrics} from '../../electron/marker-sizing';
import {markerAnchorDy} from '../../electron/marker-anchor';
import {nearestMarkerAtPoint, type MarkerHitTarget} from '../../electron/marker-hit';
import {insideMinimapCircle} from '../../electron/minimap';
import type { MarkerDetail, MarkerDetailResult } from '../../electron/marker-detail';
import { matchesClickChord } from '../../electron/click-chord';
import { placeDetailTooltip } from './detailTooltip';

interface HoverMarker { marker: MarkerItem; anchor: { x: number; y: number } }
interface LargeImage { url: string; alt: string }
type DetailState =
  | { point_id: number; state: 'loading' }
  | { point_id: number; state: 'ready'; detail: MarkerDetail }
  | { point_id: number; state: 'error'; error: string };

const markerKey=(m:{map_id:number;point_id:number}):string=>`${m.map_id}:${m.point_id}`;

function makeMarkerFrame(g: Graphics, size: number, color: number, fallback:boolean): void {
  g.clear();
  g.circle(0,0,size-0.7);
  g.fill({color:0x17232d,alpha:.86});
  g.stroke({width:1.2,color,alpha:.9});
  if(fallback)g.circle(0,0,size*.22).fill({color,alpha:.85});
}

export default function MarkerCanvas() {
  const pixiHostRef = useRef<HTMLDivElement | null>(null);
  const appRef = useRef<Application | null>(null);
  const containerRef = useRef<Container | null>(null);
  const hitLayerRef = useRef<HTMLDivElement | null>(null);
  const hitElsRef = useRef(new Map<string, HTMLDivElement>());
  const visibleRef = useRef(new Map<string, boolean>());
  const latestShiftRef = useRef({ x: 0, y: 0 });
  const poolRef = useRef(new Map<string, {holder: Container; graphic: Graphics; icon:Sprite; style: string}>());
  const iconCacheRef=useRef<IconTextureCache<Texture>|null>(null);
  const lastAckRef=useRef(0);
  const markers = useApp((s) => s.markers);
  const panel = useApp((s) => s.panel);
  const zoomScale=useApp(s=>s.map.marker_zoom_scale??1);
  const zoomScaleRef=useRef(zoomScale);
  zoomScaleRef.current=zoomScale;
  const minimap=useApp(s=>s.minimap.active);
  const minimapRef=useRef(minimap);
  minimapRef.current=minimap;
  const panelRef = useRef(panel);
  const markersRef = useRef(markers);
  panelRef.current = panel;
  markersRef.current = markers;

  // 마커 호버 말풍선: 상세는 HoYoLAB 관리 창의 공개 상세 API를 페이지 어댑터로 읽어 캐시한다.
  const labels = useApp((s) => s.labels);
  const mapOpen = useApp((s) => s.map.open);
  const inputState = useApp((s) => s.inputState);
  const chordMask = useApp((s) => s.chordMask);
  const clickChord = useApp((s) => s.clickChord);
  const chordHeld = matchesClickChord(inputState, chordMask);
  const chordHeldRef = useRef(chordHeld);
  chordHeldRef.current = chordHeld;
  const labelNames = useMemo(() => new Map(labels.map((l) => [l.label_id, l.name])), [labels]);
  const [hover, setHover] = useState<HoverMarker | null>(null);
  const [detail, setDetail] = useState<DetailState | null>(null);
  const [largeImage, setLargeImage] = useState<LargeImage | null>(null);
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});
  const hoverRef = useRef<HoverMarker | null>(null);
  hoverRef.current = hover;
  const detailCacheRef = useRef(new Map<number, MarkerDetail>());
  const hoverSeqRef = useRef(0);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  function clearHover(): void {
    if (hoverTimerRef.current !== undefined) {
      clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = undefined;
    }
    hoverSeqRef.current += 1;
    hoverRef.current = null;
    setHover(null);
    setDetail(null);
    setLargeImage(null);
  }

  function enterMarker(m: MarkerItem): void {
    // 이번 기능은 큰 지도 화면 전용이다. 미니맵은 커서가 숨겨져 있고 마커가
    // 계속 이동하므로 호버 말풍선을 띄우지 않는다.
    if (minimapRef.current) return;
    const previous = hoverRef.current;
    if (previous && previous.marker.map_id === m.map_id && previous.marker.point_id === m.point_id) return;
    setLargeImage(null);
    const shift = latestShiftRef.current;
    const next: HoverMarker = { marker: m, anchor: { x: m.x + shift.x, y: m.y + shift.y } };
    hoverRef.current = next;
    setHover(next);
    const seq = ++hoverSeqRef.current;
    if (hoverTimerRef.current !== undefined) {
      clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = undefined;
    }
    const cached = detailCacheRef.current.get(m.point_id);
    if (cached) {
      setDetail({ point_id: m.point_id, state: 'ready', detail: cached });
      return;
    }
    setDetail({ point_id: m.point_id, state: 'loading' });
    // 빠르게 지나가는 마커까지 매번 원격 조회하지 않도록 짧게 기다린다.
    hoverTimerRef.current = setTimeout(() => {
      hoverTimerRef.current = undefined;
      void loadDetail(m.point_id, seq);
    }, 90);
  }

  async function loadDetail(pointId: number, seq: number): Promise<void> {
    let result: MarkerDetailResult;
    try {
      result = await bridge.invoke<MarkerDetailResult>('hoyolab:detail', { point_id: pointId });
    } catch (error) {
      result = { ok: false, error: String(error) };
    }
    if (!result || typeof result !== 'object' || typeof (result as { ok?: unknown }).ok !== 'boolean') {
      result = { ok: false, error: 'HoYoLAB 응답 형식 오류' };
    }
    if (seq !== hoverSeqRef.current || hoverRef.current?.marker.point_id !== pointId) return;
    if (result.ok) {
      detailCacheRef.current.set(pointId, result);
      setDetail({ point_id: pointId, state: 'ready', detail: result });
    } else {
      setDetail({ point_id: pointId, state: 'error', error: String(result.error ?? 'HoYoLAB 마커 상세를 읽지 못했습니다.').slice(0, 300) });
    }
  }

  // 마커 로스터가 바뀌면 좌표 기준(원점)이 새 플레이어 위치이므로 shift를 0으로 되돌린다.
  // paint 전에 처리해야 새 좌표에 이전 shift가 한 프레임 적용되는 튐이 없다.
  useLayoutEffect(() => {
    applyShift(0, 0);
    drawMarkers();
    const current = hoverRef.current;
    if (!current) return;
    const next = markers.find((m) => m.map_id === current.marker.map_id && m.point_id === current.marker.point_id);
    if (!next) { clearHover(); return; }
    const shift = latestShiftRef.current;
    const updated: HoverMarker = { marker: next, anchor: { x: next.x + shift.x, y: next.y + shift.y } };
    hoverRef.current = updated;
    setHover(updated);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [markers]);
  useEffect(() => { drawMarkers(); }, [panel, zoomScale, minimap]);

  // 지도 모드/표시 상태가 바뀌면 이전 마커의 말풍선을 남기지 않는다.
  useEffect(() => { clearHover(); }, [minimap, mapOpen]);
  // 조합키를 떼면 고정된 말풍선과 큰 이미지 화면을 함께 닫는다.
  useEffect(() => { if (!chordHeld) clearHover(); }, [chordHeld]);
  useEffect(() => () => {
    if (hoverTimerRef.current !== undefined) clearTimeout(hoverTimerRef.current);
  }, []);

  // per-frame 경량 shift: React/Zustand를 거치지 않고 Pixi 컨테이너와 DOM 히트
  // 레이어를 함께 이동한다. 마커 목록은 로스터가 실제로 바뀔 때만 갱신된다.
  useEffect(() => {
    const off = bridge.input.onMarkersShift?.((v) => {
      const s = v as { x?: unknown; y?: unknown } | null;
      if (typeof s?.x === 'number' && Number.isFinite(s.x) && typeof s.y === 'number' && Number.isFinite(s.y)) applyShift(s.x, s.y);
    });
    return () => { off?.(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function applyShift(x: number, y: number): void {
    const previous = latestShiftRef.current;
    latestShiftRef.current = { x, y };
    if (hoverRef.current && (previous.x !== x || previous.y !== y)) clearHover();
    const container = containerRef.current;
    if (container) container.position.set(x, y);
    const layer = hitLayerRef.current;
    if (layer) layer.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    updateMarkerVisibility();
    renderNow();
  }

  // Pixi 티커는 초기화에 멈춘다(상시 렌더링 방지). 화면이 실제로 바뀐
  // 지점(마커 재조정·시프트·리사이즈)에서만 한 프레임 그린다.
  function renderNow(): void {
    const app = appRef.current;
    if (app) app.renderer.render(app.stage);
  }

  /** 미니맵 원 안에 완전히 들어오는 마커만 보이게 하고, DOM 히트 영역도 같이 숨긴다. */
  function updateMarkerVisibility(force = false): void {
    const mini = minimapRef.current;
    const shift = latestShiftRef.current;
    const next = new Map<string, boolean>();
    const circle = mini ? useApp.getState().minimap.circle : null;
    const metrics = mini ? minimapMarkerMetrics(panelRef.current.markerSize) : null;
    const half = metrics ? Math.max(metrics.radius, metrics.hitHalf) + 1 : 0;
    for (const m of markersRef.current) {
      const key = markerKey(m);
      const visible = !mini || Boolean(circle) && insideMinimapCircle({ x: m.x + shift.x, y: m.y + shift.y }, circle!, half);
      next.set(key, visible);
      if (!force && visibleRef.current.get(key) === visible) continue;
      const item = poolRef.current.get(key);
      if (item) item.holder.visible = visible;
      const el = hitElsRef.current.get(key);
      if (el) el.style.visibility = visible ? '' : 'hidden';
    }
    visibleRef.current = next;
  }

  /**
   * 미니맵에서 클릭 좌표에 가장 가까운 마커를 고른다.
   * 히트박스가 아이콘보다 커서 가까운 마커끼리 겹치면, DOM 순서(나중 요소)가
   * 포인터 끝이 아닌 몸통 쪽 마커를 클릭 대상으로 만들 수 있기 때문이다.
   * 큰 지도는 기존처럼 실제로 클릭된 DOM 요소를 그대로 쓴다.
   */
  function clickedMarker(m: MarkerItem, e: { clientX: number; clientY: number }): MarkerItem {
    if (!minimapRef.current) return m;
    const list = markersRef.current;
    if (list.length === 0) return m;
    const shift = latestShiftRef.current;
    const half = minimapMarkerMetrics(panelRef.current.markerSize).hitHalf;
    const targets: MarkerHitTarget[] = list.map((it) => ({
      x: it.x + shift.x,
      y: it.y + shift.y,
      half,
      visible: visibleRef.current.get(markerKey(it)) === true,
    }));
    const fallback = list.findIndex((it) => it.map_id === m.map_id && it.point_id === m.point_id);
    const index = nearestMarkerAtPoint(targets, { x: e.clientX, y: e.clientY }, fallback);
    return index >= 0 ? list[index] : m;
  }

  function drawMarkers(): void {
    const container = containerRef.current;
    if (!container) return;
    const started=performance.now();
    const pool = poolRef.current;
    reconcileMarkers(pool, markersRef.current.map(markerKey), () => {
      const holder=new Container(), graphic=new Graphics(),icon=new Sprite(Texture.EMPTY);
      icon.anchor.set(.5);icon.visible=false;
      holder.addChild(graphic,icon);container.addChild(holder);
      return {holder, graphic, icon, style:''};
    }, item => item.holder.destroy({children:true}));
    const mini=minimapRef.current;
    const metrics=mini?minimapMarkerMetrics(panelRef.current.markerSize):markerMetrics(panelRef.current.markerSize,zoomScaleRef.current);
    const size=metrics.radius, alpha=panelRef.current.opacity;
    for(const m of markersRef.current){
      const item=pool.get(markerKey(m))!;
      item.holder.position.set(m.x,m.y+markerAnchorDy(m.label_id,mini,size));
      item.holder.alpha=alpha*(m.collected?.5:1);
      const url=markerIconPath(m.label_id);
      const texture=url?iconCacheRef.current?.get(url):undefined;
      item.icon.visible=!!texture;
      item.icon.texture=texture??Texture.EMPTY;
      const iconFactor=mini?minimapMarkerMetrics(panelRef.current.markerSize).iconFactor:1.65;
      if(texture)item.icon.scale.set(size*iconFactor/Math.max(texture.width,texture.height));
      const style=`${size}:${m.collected}:${m.favorite}:${!!texture}`;
      if(item.style!==style){
        makeMarkerFrame(item.graphic,size,m.favorite?0xf5ce71:m.collected?0x8b969c:0xe5efeb,!texture);
        item.style=style;
      }
    }
    updateMarkerVisibility(true);
    const captured_at=useApp.getState().map.captured_at;
    if(captured_at && performance.now()-lastAckRef.current>1000){
      lastAckRef.current=performance.now();
      const render_ms=performance.now()-started;
      requestAnimationFrame(()=>{void bridge.invoke('performance:rendered',{captured_at,render_ms,pixi_renderer:appRef.current?String(appRef.current.renderer.name):undefined});});
    }
    renderNow();
  }

  // 마운트/언마운트 + 비동기 init 취소 리소스 정리 + host 크기 추적.
  useEffect(() => {
    let cancelled = false;
    const app = new Application();
    let inited = false;
    let timer: number | ReturnType<typeof setTimeout> | undefined;
    let ro: ResizeObserver | undefined;
    let redrawScheduled=false;
    iconCacheRef.current=new IconTextureCache(async url=>{
      const image=new Image();image.decoding='async';image.src=url;
      await image.decode();
      return Texture.from(image);
    },texture=>texture.destroy(true),()=>{
      if(cancelled||redrawScheduled)return;
      redrawScheduled=true;
      requestAnimationFrame(()=>{redrawScheduled=false;if(!cancelled)drawMarkers();});
    });
    const syncSize = () => {
      const host = pixiHostRef.current;
      const w = host ? Math.max(1, host.clientWidth || window.innerWidth) : window.innerWidth;
      const h = host ? Math.max(1, host.clientHeight || window.innerHeight) : window.innerHeight;
      appRef.current?.renderer.resize(w, h);
      renderNow();
    };
    void app.init({
      backgroundAlpha: 0,
      antialias: true,
      preference: 'webgl',
      // host content bounds + DPR을 그대로 따른다(autoDensity로 CSS 크기 유지).
      resolution: window.devicePixelRatio || 1,
      autoDensity: true,
      resizeTo: pixiHostRef.current ?? window,
    }).then(() => {
      if (cancelled) {
        // init 완료 전에 언마운트됨: 이미 완성된 인스턴스를 즉시 파기한다.
        app.destroy(false, { children: true, texture: true, textureSource: true });
        return;
      }
      inited = true;
      const host = pixiHostRef.current;
      if (!host) { app.destroy(false, { children: true, texture: true, textureSource: true }); appRef.current = null; return; }
      host.appendChild(app.canvas);
      appRef.current = app;
      // 상시 렌더링 대신 변경 시점에만 그린다(renderNow). WebGL 폴백이
      // Canvas2D였는지 이름으로 남겨 GPU 진단 로그에 쓰인다.
      app.ticker.stop();
      console.info('[overlay] pixi renderer:', app.renderer.name, 'type:', app.renderer.type);
      app.canvas.style.position = 'absolute';
      app.canvas.style.inset = '0';
      app.canvas.style.pointerEvents = 'none';
      const c = new Container();
      app.stage.addChild(c);
      containerRef.current = c;
      // resizeTo(window/element)가 초기 크기에 맞춰 캔버스 크기를 설정 — overlay 창 컨텐츠 bounds.
      syncSize();
      if (typeof ResizeObserver !== 'undefined' && host) {
        ro = new ResizeObserver(syncSize);
        ro.observe(host);
      }
      window.addEventListener('resize', syncSize);
      applyShift(latestShiftRef.current.x, latestShiftRef.current.y);
      drawMarkers();
      // selftest/probe: Pixi renderer 증거를 제공한다(DOM과 별개).
      const w = window as unknown as Record<string, unknown>;
      w.__pixi_state = () => {
        const c = containerRef.current;
        const loadedIcon=[...poolRef.current.values()].find(item=>item.icon.visible)?.icon;
        return {
          cssW: app.canvas.clientWidth,
          cssH: app.canvas.clientHeight,
          backingW: app.canvas.width,
          backingH: app.canvas.height,
          resolution: app.renderer.resolution,
          rendererName: app.renderer.name,
          rendererType: app.renderer.type,
          tickerStarted: app.ticker.started,
          iconSprites:[...poolRef.current.values()].filter(item=>item.icon.visible&&item.holder.visible).length,
          markerDiameter:markerMetrics(panelRef.current.markerSize,zoomScaleRef.current).radius*2,
          iconExtent:loadedIcon?Math.max(loadedIcon.width,loadedIcon.height):0,
          shiftX:c?.x??0,shiftY:c?.y??0,
          children: c ? c.children.map((ch) => ({ x: ch.x, y: ch.y })) : [],
        };
      };
    });
    // init이 실패·무기한 지연되는 경로에 대한 안전 해제(10초 후 아직 초기화 전이면 보류).
    timer = setTimeout(() => {
      if (!inited && !cancelled) { cancelled = true; try { app.destroy(false, { children: true, texture: true, textureSource: true }); } catch { /* noop */ } }
    }, 10000);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      try { ro?.disconnect(); } catch { /* noop */ }
      window.removeEventListener('resize', syncSize);
      const a = appRef.current;
      appRef.current = null;
      containerRef.current = null;
      poolRef.current.clear();
      hitElsRef.current.clear();
      visibleRef.current.clear();
      latestShiftRef.current = { x: 0, y: 0 };
      if (a || inited) {
        try {
          // 단일 destroy. renderer.destroy를 병행 호출하지 않는다(이중 파기 금지).
          // Sprites share icon textures; release those once through the cache.
          app.destroy({ removeView: true }, { children: true });
        } catch { /* 이미 파기된 경우 무시 */ }
      }
      iconCacheRef.current?.close();iconCacheRef.current=null;
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // DOM 히트 오버레이(클릭 타깃). hit rect는 마커 표시 크기·좌표와 일치한다.
  const hitHalf = minimap ? minimapMarkerMetrics(panel.markerSize).hitHalf : markerMetrics(panel.markerSize,zoomScale).hitHalf;
  const mapAnchorRadius = markerMetrics(panel.markerSize,zoomScale).radius;
  return (
    <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
      <div ref={pixiHostRef} style={{ position: 'absolute', inset: 0 }} />
      {/* 모든 히트박스를 하나의 레이어로 묶어 CSS transform 한 번으로 함께 이동한다. */}
      <div
        ref={hitLayerRef}
        data-marker-shift-layer="1"
        style={{ position: 'absolute', inset: 0, transform: 'translate3d(0px, 0px, 0)', willChange: 'transform' }}
      >
        {markers.map((m: MarkerItem) => (
          <div
            key={`${m.map_id}:${m.point_id}`}
            ref={(el) => {
              const key = markerKey(m);
              if (el) hitElsRef.current.set(key, el);
              else hitElsRef.current.delete(key);
            }}
            data-input-target="1"
            data-marker-hit="1"
            data-map-id={m.map_id}
            data-point-id={m.point_id}
            style={{
              position: 'absolute',
              left: m.x - hitHalf, top: m.y + markerAnchorDy(m.label_id, minimap, minimap ? 0 : mapAnchorRadius) - hitHalf,
              width: hitHalf * 2, height: hitHalf * 2,
              pointerEvents: 'auto', background: 'transparent',
            }}
            onMouseEnter={() => enterMarker(m)}
            // 창이 클릭 통과에서 수신으로 바뀐 직후 mouseenter가 생략되는 경우의 폴백.
            onMouseMove={() => enterMarker(m)}
            // 조합키를 누른 동안에는 마커를 벗어나도 말풍선을 유지해 이미지를 클릭할 수 있다.
            onMouseLeave={() => { if (!chordHeldRef.current) clearHover(); }}
            onMouseDown={(e) => {
              // press 시작 기록(DOM down→up/제스처 ID 상관). 여기서 preventDefault하지 않는다.
              recordPress(e.currentTarget, e);
            }}
            onClick={(e) => {
              e.preventDefault();
              // 물리 버튼 좌/우 분류는 메인 제스처 트래커(NATIVE 비트)가 한다.
              // press 식별자로 DOM down 시점과 물리 제스처를 상관시켜 중복·오래된 제스처 재사용을 막는다.
              // 클릭 모드 드래그 보호: 마커 위에서 지도를 끌면 클릭으로 취급하지 않는다.
              if (pressDragged(e.currentTarget, e)) return;
              const target = clickedMarker(m, e);
              void bridge.invoke('markers:input', { kind: 'click', map_id: target.map_id, point_id: target.point_id, press: pressOf(e.currentTarget) });
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              if (pressDragged(e.currentTarget, e)) return;
              const target = clickedMarker(m, e);
              void bridge.invoke('markers:input', { kind: 'contextmenu', map_id: target.map_id, point_id: target.point_id, press: pressOf(e.currentTarget) });
            }}
          />
        ))}
      </div>
      {!minimap && hover && (() => {
        const placement = placeDetailTooltip(hover.anchor, { width: window.innerWidth, height: window.innerHeight });
        const current = detail && detail.point_id === hover.marker.point_id ? detail : null;
        const ready = current?.state === 'ready' ? current.detail : null;
        const label = ready?.label_name ?? labelNames.get(hover.marker.label_id) ?? `HoYoLAB 마커 #${hover.marker.point_id}`;
        const image = ready?.image_url && !brokenImages[ready.image_url] ? ready.image_url : null;
        const icon = markerIconPath(hover.marker.label_id);
        // 오버레이 루트의 공통 불투명도(88%) 밖(body)에 그려서 HoYoLAB 이미지를
        // 원본 그대로 불투명하게 보여 준다.
        return createPortal(
          <div
            role="tooltip"
            data-marker-tooltip="1"
            data-input-target="1"
            data-point-id={hover.marker.point_id}
            style={{
              position: 'fixed',
              left: placement.left, top: placement.top,
              width: placement.width, maxWidth: 'calc(100vw - 16px)', maxHeight: placement.maxHeight,
              transform: placement.transform,
              boxSizing: 'border-box', userSelect: 'none',
              display: 'flex', flexDirection: 'column', gap: 8,
              padding: 10, overflow: 'hidden', pointerEvents: 'auto', zIndex: 20,
              background: '#0f151b', border: '1px solid rgba(125,238,192,0.55)', borderRadius: 10,
              boxShadow: '0 10px 28px rgba(0,0,0,0.55)', color: '#e7f2ee',
              fontFamily: 'system-ui, -apple-system, sans-serif', fontSize: 12, lineHeight: 1.45,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 7, minHeight: 20 }}>
              {icon && <img src={icon} alt="" style={{ width: 20, height: 20, objectFit: 'contain', flex: '0 0 auto' }} />}
              <div style={{ fontSize: 13, fontWeight: 600, color: '#f4fff9', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {label}
              </div>
            </div>
            {image && (
              // 이미지 영역 높이를 고정해 로딩 중에도 히트 rect가 흔들리지 않게 한다.
              <div style={{
                position: 'relative', width: '100%', height: 160, display: 'flex', alignItems: 'center', justifyContent: 'center',
                overflow: 'hidden', borderRadius: 7, background: '#0a0f13',
              }}>
                <img
                  src={image}
                  alt=""
                  referrerPolicy="no-referrer"
                  decoding="async"
                  onClick={(e) => {
                    if (!chordHeld) return;
                    e.preventDefault();
                    e.stopPropagation();
                    setLargeImage({ url: image, alt: label });
                  }}
                  // macOS에서 Control을 누른 채 클릭하면 click 대신 contextmenu가 온다.
                  onContextMenu={(e) => {
                    if (!chordHeld) return;
                    e.preventDefault();
                    e.stopPropagation();
                    setLargeImage({ url: image, alt: label });
                  }}
                  onError={() => setBrokenImages((prev) => prev[image] ? prev : { ...prev, [image]: true })}
                  style={{
                    display: 'block', maxWidth: '100%', maxHeight: '100%', objectFit: 'contain',
                    cursor: chordHeld ? 'zoom-in' : 'default',
                  }}
                />
                {chordHeld && (
                  <div style={{
                    position: 'absolute', right: 6, bottom: 6, padding: '2px 6px',
                    borderRadius: 4, background: 'rgba(15,21,27,0.82)',
                    border: '1px solid rgba(125,238,192,0.35)', color: '#bfe9d7',
                    fontSize: 10, pointerEvents: 'none',
                  }}>
                    클릭해 크게 보기
                  </div>
                )}
              </div>
            )}
            <div style={{ minHeight: 0, overflow: 'hidden', color: '#cfded7', whiteSpace: 'pre-wrap' }}>
              {current?.state === 'loading' && <span style={{ color: '#93a89e' }}>HoYoLAB 지도에서 설명을 불러오는 중…</span>}
              {current?.state === 'error' && <span style={{ color: '#ffcf9a' }}>{current.error}</span>}
              {current?.state === 'ready' && (current.detail.content
                ? current.detail.content
                : (!image ? <span style={{ color: '#93a89e' }}>HoYoLAB 지도에 등록된 이미지나 설명이 없습니다.</span> : null))}
              {!current && <span style={{ color: '#93a89e' }}>마커 정보를 불러오는 중…</span>}
            </div>
            {current?.state === 'ready' && (
              <div style={{ fontSize: 10, color: '#6f877d', borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: 5 }}>
                HoYoLAB 인터랙티브 지도 · {hover.marker.point_id}
              </div>
            )}
          </div>,
          document.body,
        );
      })()}
      {!minimap && largeImage && createPortal(
        <div
          data-marker-large-image="1"
          style={{
            position: 'fixed', inset: 0, zIndex: 30, userSelect: 'none',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            background: 'rgba(0,0,0,0.82)', pointerEvents: 'none',
          }}
        >
          <img
            src={largeImage.url}
            alt={largeImage.alt}
            referrerPolicy="no-referrer"
            decoding="async"
            onError={() => {
              setBrokenImages((prev) => prev[largeImage.url] ? prev : { ...prev, [largeImage.url]: true });
              setLargeImage(null);
            }}
            style={{
              maxWidth: '94vw', maxHeight: '88vh', objectFit: 'contain',
              borderRadius: 8, background: '#0a0f13',
              boxShadow: '0 18px 70px rgba(0,0,0,0.7)',
            }}
          />
          <div style={{
            position: 'absolute', left: '50%', bottom: 18, transform: 'translateX(-50%)',
            padding: '5px 10px', borderRadius: 6, fontSize: 11, color: '#cfded7',
            background: 'rgba(15,21,27,0.9)', border: '1px solid rgba(255,255,255,0.12)',
            fontFamily: 'system-ui, -apple-system, sans-serif', whiteSpace: 'nowrap',
          }}>
            {clickChord} 조합키를 떼면 닫힙니다
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
