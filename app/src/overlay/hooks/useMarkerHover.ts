// 마커 호버 말풍선·상세 캐시·큰 이미지 상태를 관리한다.
import { useLayoutEffect, useMemo, useReducer, useRef, useEffect, type Dispatch, type MutableRefObject } from 'react';
import { bridge } from '../../bridge';
import type { LabelMeta, MarkerItem } from '../../store';
import type { MarkerDetail, MarkerDetailResult } from '../../../electron/map/marker-detail';
import {
  detailErrorText, hoverAnchor, nextBrokenImages, sanitizeDetailResult, shiftedHoverMarker,
  type DetailState, type HoverMarker, type LargeImage, type Shift,
} from '../model/markerCanvasModel';

interface HoverUiState {
  hover: HoverMarker | null;
  detail: DetailState | null;
  largeImage: LargeImage | null;
  brokenImages: Record<string, boolean>;
}

const EMPTY_HOVER_UI: HoverUiState = { hover: null, detail: null, largeImage: null, brokenImages: {} };

type HoverAction =
  | { type: 'enter'; hover: HoverMarker; detail: DetailState }
  | { type: 'updateHover'; hover: HoverMarker }
  | { type: 'detail'; detail: DetailState }
  | { type: 'clear' }
  | { type: 'openLargeImage'; image: LargeImage }
  | { type: 'largeImageError'; url: string }
  | { type: 'brokenImage'; url: string };

function hoverReducer(state: HoverUiState, action: HoverAction): HoverUiState {
  switch (action.type) {
    case 'enter':
      return { ...state, hover: action.hover, detail: action.detail, largeImage: null };
    case 'updateHover':
      return { ...state, hover: action.hover };
    case 'detail':
      return { ...state, detail: action.detail };
    case 'clear':
      if (!state.hover && !state.detail && !state.largeImage) return state;
      return { ...state, hover: null, detail: null, largeImage: null };
    case 'openLargeImage':
      return { ...state, largeImage: action.image };
    case 'largeImageError':
      return { ...state, largeImage: null, brokenImages: nextBrokenImages(state.brokenImages, action.url) };
    case 'brokenImage':
      return { ...state, brokenImages: nextBrokenImages(state.brokenImages, action.url) };
    default:
      return state;
  }
}

interface HoverRuntime {
  hover: HoverMarker | null;
  detailCache: Map<number, MarkerDetail>;
  seq: number;
  timer: ReturnType<typeof setTimeout> | undefined;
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
  clearHover: () => void;
  openLargeImage: (image: LargeImage) => void;
  markBrokenImage: (url: string) => void;
  failLargeImage: (url: string) => void;
}

export function useMarkerHover(params: {
  markers: MarkerItem[];
  labels: LabelMeta[];
  minimap: boolean;
  mapOpen: boolean;
  chordHeld: boolean;
  shiftRef: MutableRefObject<Shift>;
}): MarkerHoverApi {
  const { markers, labels, minimap, mapOpen, chordHeld, shiftRef } = params;
  const [ui, dispatch] = useReducer(hoverReducer, EMPTY_HOVER_UI);
  const runtimeRef = useRef<HoverRuntime>({ hover: null, detailCache: new Map(), seq: 0, timer: undefined });
  const labelNames = useMemo(() => new Map(labels.map((l) => [l.label_id, l.name])), [labels]);

  function clearHover(): void {
    const runtime = runtimeRef.current;
    if (runtime.timer !== undefined) {
      clearTimeout(runtime.timer);
      runtime.timer = undefined;
    }
    runtime.seq += 1;
    runtime.hover = null;
    dispatch({ type: 'clear' });
  }

  function enterMarker(m: MarkerItem): void {
    // 이번 기능은 큰 지도 화면 전용이다. 미니맵은 커서가 숨겨져 있고 마커가
    // 계속 이동하므로 호버 말풍선을 띄우지 않는다.
    if (minimap) return;
    const runtime = runtimeRef.current;
    const previous = runtime.hover;
    if (previous && previous.marker.map_id === m.map_id && previous.marker.point_id === m.point_id) return;
    const next: HoverMarker = { marker: m, anchor: hoverAnchor(m, shiftRef.current) };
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
    const updated = shiftedHoverMarker(current, markers, shiftRef.current);
    if (!updated) { clearHover(); return; }
    runtime.hover = updated;
    dispatch({ type: 'updateHover', hover: updated });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [markers]);

  // 지도 모드/표시 상태가 바뀌면 이전 마커의 말풍선을 남기지 않는다.
  useEffect(() => { clearHover(); }, [minimap, mapOpen]);
  // 조합키를 떼면 고정된 말풍선과 큰 이미지 화면을 함께 닫는다.
  useEffect(() => { if (!chordHeld) clearHover(); }, [chordHeld]);
  useEffect(() => () => {
    const timer = runtimeRef.current.timer;
    if (timer !== undefined) clearTimeout(timer);
  }, []);

  return {
    hover: ui.hover,
    detail: ui.detail,
    largeImage: ui.largeImage,
    brokenImages: ui.brokenImages,
    labelNames,
    enterMarker,
    clearHover,
    openLargeImage: (image) => dispatch({ type: 'openLargeImage', image }),
    markBrokenImage: (url) => dispatch({ type: 'brokenImage', url }),
    failLargeImage: (url) => dispatch({ type: 'largeImageError', url }),
  };
}
