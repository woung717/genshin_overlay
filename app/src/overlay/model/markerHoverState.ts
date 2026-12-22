// 마커 호버 말풍선·상세·큰 이미지 UI 상태 전이(순수 reducer).
import {
  nextBrokenImages,
  type DetailState, type HoverMarker, type LargeImage,
} from './markerCanvasModel';

export interface HoverUiState {
  hover: HoverMarker | null;
  detail: DetailState | null;
  largeImage: LargeImage | null;
  brokenImages: Record<string, boolean>;
}

export const EMPTY_HOVER_UI: HoverUiState = { hover: null, detail: null, largeImage: null, brokenImages: {} };

export type HoverAction =
  | { type: 'enter'; hover: HoverMarker; detail: DetailState }
  | { type: 'updateHover'; hover: HoverMarker }
  | { type: 'detail'; detail: DetailState }
  | { type: 'clear' }
  | { type: 'clearHover' }
  | { type: 'openLargeImage'; image: LargeImage }
  | { type: 'largeImageError'; url: string }
  | { type: 'brokenImage'; url: string };

export function hoverReducer(state: HoverUiState, action: HoverAction): HoverUiState {
  switch (action.type) {
    case 'enter':
      // 큰 이미지 화면은 호버 마커가 바뀌어도 유지한다(닫기는 조합키 해제/모드 변경).
      return { ...state, hover: action.hover, detail: action.detail };
    case 'updateHover':
      return { ...state, hover: action.hover };
    case 'detail':
      return { ...state, detail: action.detail };
    case 'clear':
      if (!state.hover && !state.detail && !state.largeImage) return state;
      return { ...state, hover: null, detail: null, largeImage: null };
    case 'clearHover':
      if (!state.hover && !state.detail) return state;
      return { ...state, hover: null, detail: null };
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
