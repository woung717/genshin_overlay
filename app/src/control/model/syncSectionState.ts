// HoYoLAB 연동 섹션 상태 리듀서.
export interface SyncPending {
  direction: 'pull' | 'push';
  diff: Record<string, unknown>;
}

export interface SyncUiState {
  busy: boolean;
  busyAt: number;
  busySeconds: number;
  message: string;
  failed: boolean;
  pending: SyncPending | null;
}

export const INITIAL_SYNC_UI: SyncUiState = {
  busy: false, busyAt: 0, busySeconds: 0, message: '', failed: false, pending: null,
};

export type SyncAction =
  | { type: 'begin'; at?: number; message?: string }
  | { type: 'seconds'; seconds: number }
  | { type: 'setBusy'; busy: boolean }
  | { type: 'setMessage'; message: string }
  | { type: 'success'; message: string }
  | { type: 'fail'; message: string }
  | { type: 'pending'; pending: SyncPending | null };

export function syncReducer(state: SyncUiState, action: SyncAction): SyncUiState {
  switch (action.type) {
    case 'begin':
      return {
        ...state,
        busy: true,
        failed: false,
        busyAt: action.at ?? state.busyAt,
        message: action.message ?? state.message,
      };
    case 'seconds':
      return state.busySeconds === action.seconds ? state : { ...state, busySeconds: action.seconds };
    case 'setBusy':
      return { ...state, busy: action.busy };
    case 'setMessage':
      return { ...state, message: action.message };
    case 'success':
      return { ...state, busy: false, failed: false, message: action.message };
    case 'fail':
      return { ...state, busy: false, failed: true, message: action.message };
    case 'pending':
      return { ...state, pending: action.pending };
    default:
      return state;
  }
}
