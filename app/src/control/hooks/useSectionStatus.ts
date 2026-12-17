// 섹션 공통의 busy/failed/message 상태를 하나의 reducer로 묶는다.
import { useReducer } from 'react';

export interface SectionStatusState {
  busy: boolean;
  failed: boolean;
  message: string;
}

export const INITIAL_SECTION_STATUS: SectionStatusState = { busy: false, failed: false, message: '' };

export type SectionStatusAction =
  | { type: 'begin'; message?: string }
  | { type: 'success'; message: string }
  | { type: 'fail'; message: string }
  | { type: 'setBusy'; busy: boolean }
  | { type: 'setFailed'; failed: boolean }
  | { type: 'setMessage'; message: string }
  | { type: 'reset' };

export function sectionStatusReducer(state: SectionStatusState, action: SectionStatusAction): SectionStatusState {
  switch (action.type) {
    case 'begin':
      return { busy: true, failed: false, message: action.message ?? state.message };
    case 'success':
      return { busy: false, failed: false, message: action.message };
    case 'fail':
      return { busy: false, failed: true, message: action.message };
    case 'setBusy':
      return state.busy === action.busy ? state : { ...state, busy: action.busy };
    case 'setFailed':
      return state.failed === action.failed ? state : { ...state, failed: action.failed };
    case 'setMessage':
      return state.message === action.message ? state : { ...state, message: action.message };
    case 'reset':
      return INITIAL_SECTION_STATUS;
    default:
      return state;
  }
}

export function useSectionStatus(initial: SectionStatusState = INITIAL_SECTION_STATUS): [SectionStatusState, React.Dispatch<SectionStatusAction>] {
  return useReducer(sectionStatusReducer, initial);
}
