// 마커 호버 말풍선·상세 캐시·큰 이미지 상태를 관리한다.
import { useLayoutEffect, useMemo, useReducer, useRef, useEffect, type Dispatch, type MutableRefObject } from 'react';
import { bridge } from '../../bridge';
import type { LabelMeta, MarkerItem } from '../../store';
import type { MarkerDetail, MarkerDetailResult } from '../../../electron/map/marker-detail';
import {
  detailErrorText, hoverAnchor, sanitizeDetailResult, shiftedHoverMarker,
  type DetailState, type HoverMarker, type LargeImage, type MarkerHoverGeometry, type Shift,
} from '../model/markerCanvasModel';
import { EMPTY_HOVER_UI, hoverReducer, type HoverAction } from '../model/markerHoverState';

/** 마커 경계에서 포인터가 살짝 흔들려도 말풍선이 깜빡이지 않게 유지하는 유예 시간. */
export const HOVER_LEAVE_GRACE_MS = 140;

interface HoverRuntime {
  hover: HoverMarker | null;
  detailCache: Map<number, MarkerDetail>;
  seq: number;
  timer: ReturnType<typeof setTimeout> | undefined;
  clearTimer: ReturnType<typeof setTimeout> | undefined;
  largeImageOpen: boolean;
}

async function requestMarkerDetail(pointId: number): Promise<MarkerDetailResult> {
  let result: MarkerDetailResult;
  try {
    result = await bridge.invoke<MarkerDetailResult>('hoyolab:detail', { point_id: pointId });
  } catch (error) {
    result = { ok: false, error: String(error) };
  }
  return sanitizeDetailResult(result);
}

async function loadDetail(runtime: HoverRuntime, pointId: number, seq: number, dispatch: Dispatch<HoverAction>): Promise<void> {
  const result = await requestMarkerDetail(pointId);
  if (seq !== runtime.seq || runtime.hover?.marker.point_id !== pointId) return;
  if (result.ok) {
    runtime.detailCache.set(pointId, result);
    dispatch({ type: 'detail', detail: { point_id: pointId, state: 'ready', detail: result } });
  } else {
    dispatch({ type: 'detail', detail: { point_id: pointId, state: 'error', error: detailErrorText(result) } });
  }
}

export interface MarkerHoverApi {
  hover: HoverMarker | null;
  detail: DetailState | null;
  largeImage: LargeImage | null;
  brokenImages: Record<string, boolean>;
  labelNames: ReadonlyMap<number, string>;
  enterMarker: (m: MarkerItem) => void;
  leaveHover: () => void;
  clearHover: () => void;
  openLargeImage: (image: LargeImage) => void;
  markBrokenImage: (url: string) => void;
  failLargeImage: (url: string) => void;
}

export function useMarkerHover(params: {
  markers: MarkerItem[];
  labels: LabelMeta[];
  markerSize: number;
  zoomScale: number;
  minimap: boolean;
  mapOpen: boolean;
  chordHeld: boolean;
  shiftRef: MutableRefObject<Shift>;
}): MarkerHoverApi {
  const { markers, labels, markerSize, zoomScale, minimap, mapOpen, chordHeld, shiftRef } = params;
  const [ui, dispatch] = useReducer(hoverReducer, EMPTY_HOVER_UI);
  const runtimeRef = useRef<HoverRuntime>({
    hover: null, detailCache: new Map(), seq: 0, timer: undefined, clearTimer: undefined, largeImageOpen: false,
  });
  const geometryRef = useRef<MarkerHoverGeometry>({ markerSize, zoomScale });
  geometryRef.current = { markerSize, zoomScale };
  const labelNames = useMemo(() => new Map(labels.map((l) => [l.label_id, l.name])), [labels]);

  function cancelPendingClear(runtime: HoverRuntime): void {
    if (runtime.clearTimer !== undefined) {
      clearTimeout(runtime.clearTimer);
      runtime.clearTimer = undefined;
    }
  }

  function clearHover(): void {
    const runtime = runtimeRef.current;
    runtime.largeImageOpen = false;
    cancelPendingClear(runtime);
    if (runtime.timer !== undefined) {
      clearTimeout(runtime.timer);
      runtime.timer = undefined;
    }
    runtime.seq += 1;
    runtime.hover = null;
    dispatch({ type: 'clear' });
  }

  // 호버만 정리한다. 큰 이미지 화면은 조합키 해제/모드 변경 전까지 유지한다.
  function clearHoverOnly(): void {
    const runtime = runtimeRef.current;
    cancelPendingClear(runtime);
    if (runtime.timer !== undefined) {
      clearTimeout(runtime.timer);
      runtime.timer = undefined;
    }
    runtime.seq += 1;
    runtime.hover = null;
    dispatch({ type: 'clearHover' });
  }

  // 마커 경계/겹침 부근에서 포인터가 살짝 흔들리거나 말풍선으로 넘어가는
  // 순간 바로 지우지 않고 잠시 유지한다. 유예 안에 같은 마커로 돌아오면
  // 깜빡임 없이 그대로 이어진다.
  function leaveHover(): void {
    const runtime = runtimeRef.current;
    if (runtime.largeImageOpen || !runtime.hover || runtime.clearTimer !== undefined) return;
    runtime.clearTimer = setTimeout(() => {
      runtime.clearTimer = undefined;
      if (runtime.hover) clearHoverOnly();
    }, HOVER_LEAVE_GRACE_MS);
  }

  function enterMarker(m: MarkerItem): void {
    // 이번 기능은 큰 지도 화면 전용이다. 미니맵은 커서가 숨겨져 있고 마커가
    // 계속 이동하므로 호버 말풍선을 띄우지 않는다.
    if (minimap) return;
    const runtime = runtimeRef.current;
    // 큰 이미지 화면을 보는 동안에는 마우스 이동으로 호버 대상이 바뀌어도
    // 사진 화면을 닫지 않는다.
    if (runtime.largeImageOpen) return;
    cancelPendingClear(runtime);
    const previous = runtime.hover;
    if (previous && previous.marker.map_id === m.map_id && previous.marker.point_id === m.point_id) return;
    const next: HoverMarker = { marker: m, anchor: hoverAnchor(m, shiftRef.current, geometryRef.current) };
    runtime.hover = next;
    if (runtime.timer !== undefined) {
      clearTimeout(runtime.timer);
      runtime.timer = undefined;
    }
    const seq = ++runtime.seq;
    const cached = runtime.detailCache.get(m.point_id);
    if (cached) {
      dispatch({ type: 'enter', hover: next, detail: { point_id: m.point_id, state: 'ready', detail: cached } });
      return;
    }
    dispatch({ type: 'enter', hover: next, detail: { point_id: m.point_id, state: 'loading' } });
    // 빠르게 지나가는 마커까지 매번 원격 조회하지 않도록 짧게 기다린다.
    runtime.timer = setTimeout(() => {
      runtime.timer = undefined;
      void loadDetail(runtime, m.point_id, seq, dispatch);
    }, 90);
  }

  // 마커 로스터가 바뀌면 좌표 기준(원점)이 새 플레이어 위치이므로 호버 앵커도 새 좌표로 맞춘다.
  useLayoutEffect(() => {
    const runtime = runtimeRef.current;
    const current = runtime.hover;
    if (!current) return;
    const updated = shiftedHoverMarker(current, markers, shiftRef.current, geometryRef.current);
    if (!updated) { clearHoverOnly(); return; }
    runtime.hover = updated;
    dispatch({ type: 'updateHover', hover: updated });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [markers, markerSize, zoomScale]);

  // 지도 모드/표시 상태가 바뀌면 이전 마커의 말풍선을 남기지 않는다.
  useEffect(() => { clearHover(); }, [minimap, mapOpen]);
  // 조합키를 떼면 고정된 말풍선과 큰 이미지 화면을 함께 닫는다.
  useEffect(() => { if (!chordHeld) clearHover(); }, [chordHeld]);
  useEffect(() => () => {
    const runtime = runtimeRef.current;
    if (runtime.timer !== undefined) clearTimeout(runtime.timer);
    if (runtime.clearTimer !== undefined) clearTimeout(runtime.clearTimer);
  }, []);

  return {
    hover: ui.hover,
    detail: ui.detail,
    largeImage: ui.largeImage,
    brokenImages: ui.brokenImages,
    labelNames,
    enterMarker,
    leaveHover,
    clearHover,
    openLargeImage: (image) => {
      runtimeRef.current.largeImageOpen = true;
      dispatch({ type: 'openLargeImage', image });
    },
    markBrokenImage: (url) => dispatch({ type: 'brokenImage', url }),
    failLargeImage: (url) => {
      runtimeRef.current.largeImageOpen = false;
      dispatch({ type: 'largeImageError', url });
    },
  };
}
