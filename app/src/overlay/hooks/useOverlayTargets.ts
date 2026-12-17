// 조작 대상 rect를 클리핑해 메인에 등록한다.
// - 스크롤 컨테이너 절단, 뷰포트 절단, 패널 가림 제외를 적용한다.
// - 변경이 있을 때만 bridge.input.setTargets로 전송한다.
import { useEffect, useRef, type MutableRefObject } from 'react';
import { bridge } from '../../bridge';
import { OVERLAY_TARGETS_HEARTBEAT_MS } from '../../time';
import {
  clipElementRect, isEmptyRect, occlusionFractions, rectInsideViewport, subtractRects,
  type Rect,
} from '../model/overlayGeometry';

export interface PublishStats {
  rects: number; markerKeys: number; occludedMarkers: number; offscreenMarkers: number;
  scrollClippedTargets: number; viewportClippedTargets: number; ok: boolean;
}

interface PublisherState {
  lastPayload: string;
  stats: PublishStats;
}

function readPanelRoots(): Rect[] {
  return [...document.querySelectorAll<HTMLElement>('[data-panel-root="1"]')].map((el) => el.getBoundingClientRect());
}

function publishOverlayTargets(runtime: PublisherState): void {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  const rects: Rect[] = [];
  const markerKeys: string[] = [];
  const stats = runtime.stats;
  stats.occludedMarkers = 0; stats.offscreenMarkers = 0;
  stats.scrollClippedTargets = 0; stats.viewportClippedTargets = 0;
  const panelRoots = readPanelRoots();
  const els = document.querySelectorAll<HTMLElement>('[data-input-target="1"]');
  for (const el of els) {
    const r0 = el.getBoundingClientRect();
    if (!(r0.width > 0 && r0.height > 0)) continue;
    const isMarker = el.hasAttribute('data-marker-hit');
    const { rect: clipped, scrollClipped, viewportClipped } = clipElementRect(el, r0, { viewport });
    if (scrollClipped) stats.scrollClippedTargets += 1;
    if (viewportClipped) stats.viewportClippedTargets += 1;
    if (clipped === null || isEmptyRect(clipped)) {
      if (isMarker) stats.offscreenMarkers += 1;
      continue;
    }
    if (isMarker) {
      const pieces = subtractRects(clipped, panelRoots);
      if (pieces.length === 0) {
        stats.occludedMarkers += 1;
        continue;
      }
      rects.push(...pieces);
      markerKeys.push(`${el.getAttribute('data-map-id')}:${el.getAttribute('data-point-id')}`);
    } else {
      rects.push(clipped);
    }
  }
  stats.ok = rects.every((t) => rectInsideViewport(t, viewport));
  stats.rects = rects.length;
  stats.markerKeys = markerKeys.length;
  const next = JSON.stringify({ rects, keys: markerKeys });
  if (next !== runtime.lastPayload) {
    runtime.lastPayload = next;
    bridge.input.setTargets({
      rects,
      markerKeys,
      occlusions: occlusionFractions(panelRoots, viewport),
    });
  }
}

function isIgnorableMutation(records: MutationRecord[]): boolean {
  return records.length > 0 && records.every((r) => {
    if (r.type !== 'attributes' || r.attributeName !== 'style') return false;
    const el = r.target as HTMLElement;
    return el.hasAttribute?.('data-marker-shift-layer') || el.hasAttribute?.('data-marker-hit');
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

function startOverlayPublishing(runtimeRef: MutableRefObject<PublisherState | null>): () => void {
  const runtime: PublisherState = {
    lastPayload: '',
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

function publishActiveTargets(ready: boolean, runtimeRef: MutableRefObject<PublisherState | null>): void {
  const runtime = runtimeRef.current;
  if (ready && runtime) publishOverlayTargets(runtime);
}

/** ready 이후 히트타깃을 등록·갱신하고, 마커 목록이 바뀌면 즉시 다시 등록한다. */
export function useOverlayTargets(ready: boolean, collapsed: boolean, markers: unknown[]): void {
  const runtimeRef = useRef<PublisherState | null>(null);
  useEffect(() => {
    if (!ready) return undefined;
    return startOverlayPublishing(runtimeRef);
  }, [ready, collapsed, markers.length]);

  // 미니맵 마커는 10fps로 계속 움직인다. DOM MutationObserver의 1초 폴백을
  // 기다리지 않고 커밋 직후 히트 영역을 다시 등록해 Cmd+클릭이 빗나가지 않게 한다.
  useEffect(() => publishActiveTargets(ready, runtimeRef), [markers, ready]);
}
