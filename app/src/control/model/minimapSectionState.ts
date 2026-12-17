// 미니맵 섹션 UI 상태와 상태 전이.
import type { MinimapState } from '../../store';

export interface MinimapUiState {
  scale: number;
  enabled: boolean;
  auto: boolean;
  placeCache: boolean;
  message: string;
  failed: boolean;
}

export interface MinimapPatch {
  enabled?: boolean;
  auto?: boolean;
  placeCache?: boolean;
  scale?: number;
}

export interface MinimapSaveResult {
  message: string;
  failed: boolean;
}

export type MinimapAction =
  | { type: 'sync'; minimap: MinimapState }
  | { type: 'setScale'; scale: number }
  | { type: 'setEnabled'; enabled: boolean }
  | { type: 'setAuto'; auto: boolean }
  | { type: 'setPlaceCache'; placeCache: boolean }
  | { type: 'setFailed'; failed: boolean }
  | { type: 'result'; message: string; failed: boolean };

export function minimapReducer(state: MinimapUiState, action: MinimapAction): MinimapUiState {
  switch (action.type) {
    case 'sync': {
      const { minimap } = action;
      return {
        ...state,
        enabled: minimap.enabled,
        auto: minimap.auto !== false,
        placeCache: minimap.placeCache === true,
        // 서버가 확정한 값으로 맞춘다. 드래그 중에는 같은 값이 돌아오므로 튀지 않는다.
        scale: Number.isFinite(minimap.scale) && minimap.scale > 0 ? minimap.scale : state.scale,
      };
    }
    case 'setScale':
      return { ...state, scale: action.scale };
    case 'setEnabled':
      return { ...state, enabled: action.enabled };
    case 'setAuto':
      return { ...state, auto: action.auto };
    case 'setPlaceCache':
      return { ...state, placeCache: action.placeCache };
    case 'setFailed':
      return state.failed === action.failed ? state : { ...state, failed: action.failed };
    case 'result':
      return { ...state, message: action.message, failed: action.failed };
    default:
      return state;
  }
}

export function initialMinimapUi(minimap: MinimapState): MinimapUiState {
  return {
    scale: minimap.scale || 1,
    enabled: minimap.enabled,
    auto: minimap.auto !== false,
    placeCache: minimap.placeCache === true,
    message: '',
    failed: false,
  };
}
