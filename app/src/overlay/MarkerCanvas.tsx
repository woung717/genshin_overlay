// PixiJS 마커 렌더링 + DOM 히트 오버레이(클릭 대상 등록).
// - Pixi canvas는 pointer-events: none. 시각 전용.
// - 표시 크기·클릭 영역·HUD 클리핑은 공통 markerMetrics로 줌/수동 배율을 적용한다.
// - 입력 분류는 메인의 제스처 트래커(native 물리 버튼 비트 기반)가 결정한다.
//   renderer는 DOM 이벤트 종류만 전달하고 자체 추정(cb/ctrl 소스)으로는 변형하지 않는다.
//   → mac에서 Control+좌클릭이 contextmenu로 도착하는 경우에도 물리 좌클릭으로 올바르게 분류된다.
// - 좌클릭 = 수집(collected) 토글, 우클릭 = 로컬 즐겨찾기(favorite) 토글(같은 상호작용 1회 mutation).
import React, { useEffect, useLayoutEffect, useRef } from 'react';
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
import {insideMinimapCircle} from '../../electron/minimap';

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

  // 마커 로스터가 바뀌면 좌표 기준(원점)이 새 플레이어 위치이므로 shift를 0으로 되돌린다.
  // paint 전에 처리해야 새 좌표에 이전 shift가 한 프레임 적용되는 튐이 없다.
  useLayoutEffect(() => { applyShift(0, 0); drawMarkers(); }, [markers]);
  useEffect(() => { drawMarkers(); }, [panel, zoomScale, minimap]);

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
    latestShiftRef.current = { x, y };
    const container = containerRef.current;
    if (container) container.position.set(x, y);
    const layer = hitLayerRef.current;
    if (layer) layer.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    updateMarkerVisibility();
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
      requestAnimationFrame(()=>{void bridge.invoke('performance:rendered',{captured_at,render_ms});});
    }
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
              void bridge.invoke('markers:input', { kind: 'click', map_id: m.map_id, point_id: m.point_id, press: pressOf(e.currentTarget) });
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              if (pressDragged(e.currentTarget, e)) return;
              void bridge.invoke('markers:input', { kind: 'contextmenu', map_id: m.map_id, point_id: m.point_id, press: pressOf(e.currentTarget) });
            }}
          />
        ))}
      </div>
    </div>
  );
}
