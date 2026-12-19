// 조작 대상 rect를 클리핑해 메인에 등록한다.
// - DOM 대상은 패널/툴팁([data-input-target="1"])만 수집한다. 마커는 DOM rect 없이
//   메인/렌더러가 공용 기하로 직접 히트 테스트한다.
// - 스크롤 컨테이너 절단, 뷰포트 절단, 패널 가림(occlusion fractions)을 적용한다.
// - 변경이 있을 때만 bridge.input.setTargets로 전송한다.
import { useEffect, useRef, type MutableRefObject } from 'react';
import { bridge } from '../../bridge';
import { OVERLAY_TARGETS_HEARTBEAT_MS } from '../../time';
import {
  clipElementRect, isEmptyRect, occlusionFractions, rectInsideViewport,
  type Rect,
} from '../model/overlayGeometry';

export interface PublishStats {
  rects: number; markerKeys: number; occludedMarkers: number; offscreenMarkers: number;
  scrollClippedTargets: number; viewportClippedTargets: number; ok: boolean;
}

export interface OverlayMarkerIdentity {
  map_id: number;
  point_id: number;
}

interface PublisherState {
  lastPayload: string;
  markerKeys: string[];
  stats: PublishStats;
}

/** 현재 표시 마커 목록(store)에서 마커 정체 키를 만든다(마커별 DOM 조회 없음). */
export function overlayMarkerKeys(markers: readonly OverlayMarkerIdentity[]): string[] {
  const keys: string[] = [];
  const seen = new Set<string>();
  for (const m of markers) {
    if (!Number.isFinite(m.map_id) || !Number.isFinite(m.point_id)) continue;
    const key = `${m.map_id}:${m.point_id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    keys.push(key);
  }
  return keys;
}

function readPanelRoots(): Rect[] {
  return [...document.querySelectorAll<HTMLElement>('[data-panel-root="1"]')].map((el) => el.getBoundingClientRect());
}

function publishOverlayTargets(runtime: PublisherState): void {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  const rects: Rect[] = [];
  const stats = runtime.stats;
  stats.occludedMarkers = 0;
  stats.offscreenMarkers = 0;
  stats.scrollClippedTargets = 0;
  stats.viewportClippedTargets = 0;
  const panelRoots = readPanelRoots();
  const els = document.querySelectorAll<HTMLElement>('[data-input-target="1"]');
  for (const el of els) {
    // 단일 마커 히트 레이어는 DOM rect 대상이 아니다(기하 판정).
    if (el.hasAttribute('data-marker-hit-layer')) continue;
    const r0 = el.getBoundingClientRect();
    if (!(r0.width > 0 && r0.height > 0)) continue;
    const { rect: clipped, scrollClipped, viewportClipped } = clipElementRect(el, r0, { viewport });
    if (scrollClipped) stats.scrollClippedTargets += 1;
    if (viewportClipped) stats.viewportClippedTargets += 1;
    if (clipped === null || isEmptyRect(clipped)) continue;
    rects.push(clipped);
  }
  const occlusions = occlusionFractions(panelRoots, viewport);
  stats.ok = rects.every((t) => rectInsideViewport(t, viewport));
  stats.rects = rects.length;
  stats.markerKeys = runtime.markerKeys.length;
  const next = JSON.stringify({ rects, keys: runtime.markerKeys, occlusions });
  if (next !== runtime.lastPayload) {
    runtime.lastPayload = next;
    bridge.input.setTargets({
      rects,
      markerKeys: runtime.markerKeys,
      occlusions,
    });
  }
}

function isIgnorableMutation(records: MutationRecord[]): boolean {
  return records.length > 0 && records.every((r) => {
    if (r.type !== 'attributes' || r.attributeName !== 'style') return false;
    const el = r.target as HTMLElement;
    return el.hasAttribute?.('data-marker-shift-layer') || el.hasAttribute?.('data-marker-hit-layer');
  });
}

function readPublishStats(runtime: PublisherState): PublishStats {
  return { ...runtime.stats };
}

function handleMutationRecords(runtime: PublisherState, records: MutationRecord[]): void {
  if (isIgnorableMutation(records)) return;
  publishOverlayTargets(runtime);
}

function stopOverlayPublishing(
  runtimeRef: MutableRefObject<PublisherState | null>,
  publish: () => void,
  observer: ResizeObserver,
  mutationObserver: MutationObserver,
  timer: ReturnType<typeof setInterval>,
): void {
  runtimeRef.current = null;
  observer.disconnect();
  mutationObserver.disconnect();
  window.removeEventListener('resize', publish);
  window.removeEventListener('scroll', publish, true);
  clearInterval(timer);
}

function startOverlayPublishing(
  runtimeRef: MutableRefObject<PublisherState | null>,
  markers: readonly OverlayMarkerIdentity[],
): () => void {
  const runtime: PublisherState = {
    lastPayload: '',
    markerKeys: overlayMarkerKeys(markers),
    stats: { rects: 0, markerKeys: 0, occludedMarkers: 0, offscreenMarkers: 0, scrollClippedTargets: 0, viewportClippedTargets: 0, ok: true },
  };
  runtimeRef.current = runtime;
  const publish = publishOverlayTargets.bind(null, runtime);
  (window as unknown as Record<string, unknown>).__publish_stats = readPublishStats.bind(null, runtime);
  publish();
  const ro = new ResizeObserver(publish);
  ro.observe(document.body);
  const mo = new MutationObserver(handleMutationRecords.bind(null, runtime));
  mo.observe(document.body, { childList: true, subtree: true, attributes: true });
  window.addEventListener('resize', publish);
  window.addEventListener('scroll', publish, true);
  const timer = setInterval(publish, OVERLAY_TARGETS_HEARTBEAT_MS);
  return stopOverlayPublishing.bind(null, runtimeRef, publish, ro, mo, timer);
}

function publishActiveTargets(
  ready: boolean,
  runtimeRef: MutableRefObject<PublisherState | null>,
  markers: readonly OverlayMarkerIdentity[],
): void {
  const runtime = runtimeRef.current;
  if (!ready || !runtime) return;
  runtime.markerKeys = overlayMarkerKeys(markers);
  publishOverlayTargets(runtime);
}

/**
 * ready 이후 DOM 조작 대상(패널/툴팁)과 마커 정체 키를 등록·갱신한다.
 * 마커 목록은 store에서 키만 계산하며 마커별 DOM 요소를 조회/관찰하지 않는다.
 */
export function useOverlayTargets(
  ready: boolean,
  collapsed: boolean,
  markers: readonly OverlayMarkerIdentity[],
): void {
  const runtimeRef = useRef<PublisherState | null>(null);
  useEffect(() => {
    if (!ready) return undefined;
    return startOverlayPublishing(runtimeRef, markers);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  // 마커 목록/패널 접힘 변경 시 마커 키·대상 rect를 즉시 다시 등록한다.
  // 미니맵 shift는 store를 거치지 않으므로 여기서 publish를 유발하지 않는다.
  useEffect(
    () => publishActiveTargets(ready, runtimeRef, markers),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [markers, ready, collapsed],
  );
}
