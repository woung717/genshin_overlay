// HoYoLAB 계정 미확인 안내 토스트: 미연결 상태면 계속 표시하고, '더 이상 표시하지 않기'는 저장한다.
import { useEffect, useReducer } from 'react';
import { bridge } from '../../bridge';
import { useApp, type SyncState } from '../../store';
import { responseEnvelopeFailure } from '../model/controlActions';

const LOGIN_TOAST_SUPPRESS_KEY = 'genshinOverlay.loginToast.suppressed';

interface LoginToastState { suppressed: boolean; error: string | null }
interface ManagerOpenResult { ok?: boolean; error?: string; reason?: string }
type LoginToastAction =
  | { type: 'error'; message: string }
  | { type: 'clearError' }
  | { type: 'suppress' };

function readSuppressed(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(LOGIN_TOAST_SUPPRESS_KEY) === '1';
  } catch {
    return false;
  }
}

function writeSuppressed(): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(LOGIN_TOAST_SUPPRESS_KEY, '1');
  } catch { /* 저장 실패 시에도 이번 세션은 숨긴다. */ }
}

function loginToastReducer(state: LoginToastState, action: LoginToastAction): LoginToastState {
  if (action.type === 'error') return { ...state, error: action.message };
  if (action.type === 'clearError') return state.error ? { ...state, error: null } : state;
  if (action.type === 'suppress') return { suppressed: true, error: null };
  return state;
}

export function useLoginToast(): {
  visible: boolean;
  error: string | null;
  suppress: () => void;
  openManager: () => Promise<void>;
} {
  const sync: SyncState = useApp((s) => s.sync);
  const [toast, dispatch] = useReducer(loginToastReducer, { suppressed: readSuppressed(), error: null });
  const visible = !sync.account_known && !toast.suppressed;

  useEffect(() => {
    if (sync.account_known && toast.error) dispatch({ type: 'clearError' });
  }, [sync.account_known, toast.error]);

  const suppress = (): void => {
    writeSuppressed();
    dispatch({ type: 'suppress' });
  };

  const openManager = async (): Promise<void> => {
    try {
      const result = await bridge.invoke<ManagerOpenResult>('hoyolab_manager:open');
      const failure = responseEnvelopeFailure(result, 'HoYoLAB 관리 창을 열지 못했습니다.');
      if (!result || failure) {
        dispatch({ type: 'error', message: failure ?? 'HoYoLAB 관리 창을 열지 못했습니다.' });
        return;
      }
      dispatch({ type: 'clearError' });
    } catch (error) {
      dispatch({ type: 'error', message: 'HoYoLAB 관리 창을 열지 못했습니다: ' + String(error) });
    }
  };

  return { visible, error: toast.error, suppress, openManager };
}
