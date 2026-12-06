import React, { useEffect, useRef, useState } from 'react';
import { bridge } from '../bridge';
import { useApp } from '../store';
import { wireStoreElectron } from './storeSync';
import { ko } from '../i18n.ko';
import MarkerCanvas from './MarkerCanvas';
import Panel from './Panel';
import {installOverlayWheelGate} from './wheel';

// 오버레이 창: Pixi 마커 캔버스(전체) + 오른쪽 불투명 접이식 패널.
// 입력 정책: 창 레벨에서 일반·Alt 단독 클릭 통과. Ctrl+Shift 동안 실제 조작 대상 rect만 수신.
// 상태: storeSync가 main 브로드캐스트(markers:set/location/status/panel)와
// 초기 snapshot(state:get + markers:current)을 zustand로 연결한다.
export default function OverlayApp() {
  const rootRef = useRef<HTMLDivElement>(null);
  const publishTargetsRef = useRef<(() => void) | null>(null);
  const [ready, setReady] = useState(false);
  // 미니맵 상태는 dx·dy가 10Hz로 갱신된다. 전체 store를 구독하면 오버레이가
  // 매 프레임 React 리렌더되므로, 실제 렌더에 필요한 값만 개별 구독한다.
  const markers = useApp((s) => s.markers);
  const collapsed = useApp((s) => s.collapsed);
  const engineState = useApp((s) => s.engine.state);
  const engineDetail = useApp((s) => s.engine.detail);
  const armed = useApp((s) => s.armed);
  const captureTestUntil = useApp((s) => s.capture.testUntil);
  const minimapActive = useApp((s) => s.minimap.active);
  const minimapEnabled = useApp((s) => s.minimap.enabled);
  const minimapPending = useApp((s) => s.minimap.pending);
  const mapOpen = useApp((s) => s.map.open);
  const clickMode = useApp((s) => s.clickMode);
  const windows = typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent);

  useEffect(()=>installOverlayWheelGate(document,()=>useApp.getState().armed,()=>useApp.getState().chordMask),[]);

  // main 프로세스 → store 배선(구독 + 초기 snapshot). snapshot 적용이 완료되면 ready.
  useEffect(() => wireStoreElectron(() => setReady(true)), []);

  // selftest/DOM probe: store + 실제 DOM 히트타깃 + Pixi renderer 상태(화면안 좌표만 유효 마커로 계산).
  useEffect(() => {
    (window as unknown as Record<string, unknown>).__genshinOverlayProbe = () => {
      const s = useApp.getState();
      const inScreen = (v: number): boolean => Number.isFinite(v);
      const domAll = [...document.querySelectorAll<HTMLElement>('[data-input-target="1"]')];
      const domMarkersRaw = domAll.filter((el) => el.hasAttribute('data-marker-hit'));
      const wx = window.innerWidth, wy = window.innerHeight;
      const domMarkers = domMarkersRaw.map((el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, pointId: Number(el.getAttribute('data-point-id')), mapId: Number(el.getAttribute('data-map-id')) }; })
        // 화면(오버레이 창) 안쪽 rect만 표시로 계산 — 화면 밖의 마커를 세지 않는다.
        .filter((r) => r.w > 0 && r.h > 0 && inScreen(r.x) && inScreen(r.y) && r.x >= -r.w * 0.5 && r.y >= -r.h * 0.5 && r.x < wx && r.y < wy);
      const domTargets = domAll.map((el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })
        .filter((r) => r.w > 0 && r.h > 0);
      const pixiState = (window as unknown as { __pixi_state?: () => { cssW: number; cssH: number; backingW: number; backingH: number; resolution: number; children: Array<{ x: number; y: number }> } }).__pixi_state?.() ?? null;
      const pixiVisible = pixiState ? pixiState.children.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y) && p.x >= 0 && p.y >= 0 && p.x < pixiState.cssW && p.y < pixiState.cssH).length : -1;
      const published = (window as unknown as { __publish_stats?: () => { rects: number; markerKeys: number; occludedMarkers: number; offscreenMarkers: number; scrollClippedTargets: number; viewportClippedTargets: number; ok: boolean } }).__publish_stats?.() ?? null;
      return {
        profileId: s.profile?.id ?? null,
        collectedCount: s.counts?.collected ?? null,
        markerCount: s.markers.length,
        screenMarkerCount: domMarkers.length,
        pixiVisible,
        domAllTargets: domTargets.length,
        firstMarker: s.markers[0] ?? null,
        firstDomMarker: domMarkers[0] ?? null,
        markerAtFirstDom: domMarkers[0] ? (s.markers.find((mm) => mm.point_id === domMarkers[0]!.pointId && mm.map_id === domMarkers[0]!.mapId) ?? null) : null,
        firstDomPointId: domMarkers[0]?.pointId ?? null,
        firstDomMapId: domMarkers[0]?.mapId ?? null,
        publishedStats: published,
        mapOpen: s.map.open,
        located: s.map.located,
        mapId: s.map.map_id,
        floor: s.map.floor,
        zoom: s.map.zoom,
        engineState: s.engine.state,
        engineDetail: s.engine.detail,
        collapsed: s.collapsed,
        panelTab: s.panelTab,
        panelOpacity: s.panel.opacity,
        markerSize: s.panel.markerSize,
        markerZoomScale:s.map.marker_zoom_scale??1,
        armed: s.armed,
        minimapActive: s.minimap.active,
        minimapCircle: s.minimap.circle,
        minimapScale: s.minimap.scale,
        canvasCss: pixiState ? { w: pixiState.cssW, h: pixiState.cssH } : null,
        canvasBacking: pixiState ? { w: pixiState.backingW, h: pixiState.backingH, resolution: pixiState.resolution } : null,
      };
    };
  }, []);

  // (state:get은 storeSync의 초기 snapshot 한 곳에서만 호출한다 — 중복 경쟁 제거)

  // 조작 대상 rect를 클리핑해 메인에 등록한다.
  // - 스크롤 컨테이너 절단(overflow auto/scroll/hidden/clip인 조상),
  // - 뷰포트 절단(화면 밖 부분 제거),
  // - 패널 가림 제외: 마커 히트 rect는 [data-panel-root] 영역과 겹치는 조각을 잘라 등록한다.
  //   완전히 가려지거나 화면 밖인 마커는 등록하지 않으며, 등록된 마커 정체 집합도 함께 보낸다.
  //   probe는 이 통계를 노출해 selftest가 renderer↔main 등록 일치를 검증한다.
  // (패널 자체 UX는 STEP02B; 여기서는 입력 정책의 히트타깃 정확성만 다룬다.)
  useEffect(() => {
    if (!ready) return;
    type Rect = { x: number; y: number; width: number; height: number };
    let targets: Rect[] = [];
    let lastPayload = '';
    const publishStats = { rects: 0, markerKeys: 0, occludedMarkers: 0, offscreenMarkers: 0, scrollClippedTargets: 0, viewportClippedTargets: 0, ok: true };
    (window as unknown as Record<string, unknown>).__publish_stats = () => ({ ...publishStats });
    const empty = (r: Rect | null): boolean => !r || r.width <= 0.01 || r.height <= 0.01;
    const intersect = (a: Rect | null, b: Rect | null): Rect | null => {
      if (!a || !b) return null;
      const x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y);
      const x2 = Math.min(a.x + a.width, b.x + b.width), y2 = Math.min(a.y + a.height, b.y + b.height);
      return x2 > x1 && y2 > y1 ? { x: x1, y: y1, width: x2 - x1, height: y2 - y1 } : null;
    };
    const subtractOne = (r: Rect, oc: Rect): Rect[] => {
      const core = intersect(r, oc);
      if (!core) return [r];
      const out: Rect[] = [];
      if (core.x - r.x > 0.01) out.push({ x: r.x, y: r.y, width: core.x - r.x, height: r.height });
      if ((r.x + r.width) - (core.x + core.width) > 0.01) out.push({ x: core.x + core.width, y: r.y, width: (r.x + r.width) - (core.x + core.width), height: r.height });
      if (core.y - r.y > 0.01) out.push({ x: core.x, y: r.y, width: core.width, height: core.y - r.y });
      if ((r.y + r.height) - (core.y + core.height) > 0.01) out.push({ x: core.x, y: core.y + core.height, width: core.width, height: (r.y + r.height) - (core.y + core.height) });
      return out;
    };
    const subtractRects = (r: Rect, occluders: Rect[]): Rect[] => {
      let parts: Rect[] = [r];
      for (const oc of occluders) {
        const nextParts: Rect[] = [];
        for (const p of parts) nextParts.push(...subtractOne(p, oc));
        parts = nextParts;
        if (parts.length === 0) break;
      }
      return parts;
    };
    const clipScrollViewport = (el: HTMLElement, r: Rect | null): { rect: Rect | null; scrollClipped: boolean; viewportClipped: boolean } => {
      let cur: Rect | null = r;
      let scrollClipped = false;
      let node: HTMLElement | null = el.parentElement;
      while (node && node !== document.documentElement && cur) {
        const cs = getComputedStyle(node);
        if (/(auto|scroll|hidden|clip)/.test(`${cs.overflowY}${cs.overflowX}`)) {
          const b = node.getBoundingClientRect();
          const before = cur;
          cur = intersect(cur, { x: b.x + node.clientLeft, y: b.y + node.clientTop, width: node.clientWidth, height: node.clientHeight });
          if (!cur) return { rect: null, scrollClipped: true, viewportClipped: false };
          if (cur.width * cur.height < (before?.width ?? 0) * (before?.height ?? 0) - 0.01) scrollClipped = true;
        }
        node = node.parentElement;
      }
      const wx = window.innerWidth, wy = window.innerHeight;
      const beforeVp = cur;
      cur = intersect(cur, { x: 0, y: 0, width: wx, height: wy });
      return {
        rect: cur,
        scrollClipped,
        viewportClipped: cur === null ? true : (cur.width * cur.height < (beforeVp?.width ?? 0) * (beforeVp?.height ?? 0) - 0.01),
      };
    };

    const publish = () => {
      const rects: Rect[] = [];
      const markerKeys: string[] = [];
      publishStats.occludedMarkers = 0; publishStats.offscreenMarkers = 0;
      publishStats.scrollClippedTargets = 0; publishStats.viewportClippedTargets = 0;
      const panelRoots = [...document.querySelectorAll<HTMLElement>('[data-panel-root="1"]')].map((el) => el.getBoundingClientRect());
      const els = document.querySelectorAll<HTMLElement>('[data-input-target="1"]');
      els.forEach((el) => {
        const r0 = el.getBoundingClientRect();
        if (!(r0.width > 0 && r0.height > 0)) return;
        const isMarker = el.hasAttribute('data-marker-hit');
        const { rect: clipped, scrollClipped, viewportClipped } = clipScrollViewport(el, r0);
        if (scrollClipped) publishStats.scrollClippedTargets += 1;
        if (viewportClipped) publishStats.viewportClippedTargets += 1;
        if (clipped === null || empty(clipped)) {
          // 완전히 절단됨: 화면밖/스크롤 절단 — 등록 없음
          if (isMarker) publishStats.offscreenMarkers += 1;
          return;
        }
        if (isMarker) {
          const pieces = subtractRects(clipped, panelRoots);
          if (pieces.length === 0) {
            publishStats.occludedMarkers += 1; // 패널 뒤 완전 가림 — 등록 없음
            return;
          }
          rects.push(...pieces);
          markerKeys.push(`${el.getAttribute('data-map-id')}:${el.getAttribute('data-point-id')}`);
        } else {
          rects.push(clipped);
        }
      });
      // invariant: 모든 조각은 뷰포트 안쪽 넓이>0
      publishStats.ok = rects.every((t) => t.x >= -0.01 && t.y >= -0.01 && t.x + t.width <= window.innerWidth + 0.01 && t.y + t.height <= window.innerHeight + 0.01 && t.width > 0 && t.height > 0);
      publishStats.rects = rects.length;
      publishStats.markerKeys = markerKeys.length;
      const next = JSON.stringify({ rects, keys: markerKeys });
      if (next !== lastPayload) {
        lastPayload = next;
        targets = rects;
        bridge.input.setTargets({ rects: targets, markerKeys, occlusions: panelRoots.map(r => ({ x: Math.max(0, r.x) / window.innerWidth, y: Math.max(0, r.y) / window.innerHeight, width: Math.min(r.width, window.innerWidth) / window.innerWidth, height: Math.min(r.height, window.innerHeight) / window.innerHeight })) });
      }
    };
    publish();
    publishTargetsRef.current = publish;
    const ro = new ResizeObserver(publish);
    ro.observe(document.body);
    const mo = new MutationObserver((records) => {
      // 미니맵 shift 레이어의 transform과 마커 visibility 갱신은 매 프레임 일어난다.
      // 히트 rect 자체(마커 추가/삭제, 패널/스크롤 변화)만 publish 대상으로 삼는다.
      if (records.length > 0 && records.every((r) => {
        if (r.type !== 'attributes' || r.attributeName !== 'style') return false;
        const el = r.target as HTMLElement;
        return el.hasAttribute?.('data-marker-shift-layer') || el.hasAttribute?.('data-marker-hit');
      })) return;
      publish();
    });
    mo.observe(document.body, { childList: true, subtree: true, attributes: true });
    window.addEventListener('resize', publish);
    window.addEventListener('scroll', publish, true);
    const t = setInterval(publish, 1000);
    return () => { publishTargetsRef.current = null; ro.disconnect(); mo.disconnect(); window.removeEventListener('resize', publish); window.removeEventListener('scroll', publish, true); clearInterval(t); };
  }, [ready, collapsed, markers.length]);

  // 미니맵 마커는 10fps로 계속 움직인다. DOM MutationObserver의 1초 폴백을
  // 기다리지 않고 커밋 직후 히트 영역을 다시 등록해 Cmd+클릭이 빗나가지 않게 한다.
  useEffect(() => { if (ready) publishTargetsRef.current?.(); }, [markers, ready]);

  useEffect(() => { bridge.input.setReady(); }, []);

  if (!ready) return <div ref={rootRef} />;

  return (
    <>
      {windows && armed && (
        // Windows의 투명 레이어드 창은 alpha 0 픽셀을 OS 히트테스트에서 통과시킨다.
        // 조합키를 누르는 동안 1/255 근투명 바탕을 미리 깔아, 마커 위로 이동한 뒤
        // 클릭이 게임으로 새지 않게 한다(육안으로는 구분되지 않음).
        <div data-overlay-hit-backdrop="1" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.004)', pointerEvents: 'none' }} />
      )}
      {/* fixed + inset 0: 브라우저 기본 body margin(8px)이 있는 환경에서도 컨테이너 원점이
          오버레이 창(뷰포트) 원점과 일치해야 마커 store 좌표(DIP) = DOM/Pixi 렌더 좌표가 된다. */}
      <div ref={rootRef} data-overlay-root="1" style={{ position: 'fixed', inset: 0, overflow: 'hidden', userSelect: 'none', opacity: .88 }}>
        {captureTestUntil>Date.now() ? <div data-overlay-test="1" style={{position:'absolute',top:50,left:40,padding:'20px 28px',background:'#122a25',border:'3px solid #7deec0',color:'#fff',fontSize:25,pointerEvents:'none'}}>Genshin Overlay 표시 테스트 ✓<div style={{fontSize:15,marginTop:8}}>5초 후 자동으로 사라집니다 · 클릭은 게임으로 통과합니다</div></div> : <><MarkerCanvas />{!minimapActive && <Panel />}</>}
        {mapOpen && minimapEnabled && minimapPending && (
          <div data-minimap-pending="1" style={{position:'absolute',top:72,left:'50%',transform:'translateX(-50%)',padding:'8px 14px',borderRadius:8,background:'rgba(18,32,28,0.92)',border:'1px solid rgba(125,238,192,0.55)',color:'#e7f2ee',fontSize:13,fontFamily:'system-ui',pointerEvents:'none',whiteSpace:'nowrap'}}>
            미니맵 기준 인식 중 · 지도를 움직이지 마세요
          </div>
        )}
        {engineState === 'failed' && (
          <div style={{
            position: 'absolute', left: 12, top: 14, padding: '8px 12px',
            background: 'rgba(30,16,16,0.92)', color: '#ffcf9a', borderRadius: 8,
            fontSize: 12, fontFamily: 'system-ui', pointerEvents: 'none',
          }}>
            {ko.status.engineFailed}: {engineDetail}
          </div>
        )}
        {!armed && (<div style={{ position: 'absolute', width: 0, height: 0 }} data-armed-flag="0" />)}
        {clickMode && (
          <div data-click-mode-flag="1" style={{ position: 'absolute', left: 8, bottom: 8, padding: '3px 8px', borderRadius: 6, background: 'rgba(29,59,49,0.85)', border: '1px solid rgba(125,238,192,0.55)', color: '#7deec0', fontSize: 11, fontFamily: 'system-ui', pointerEvents: 'none' }}>
            {ko.panel.clickModeHint}
          </div>
        )}
      </div>
    </>
  );
}
