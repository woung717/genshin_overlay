// 앱 시작 뒤 HoYoLAB 계정 미확인 안내 토스트를 한 번만 띄우고 자동으로 닫는다.
import { useEffect, useReducer } from 'react';
import { bridge } from '../../bridge';
import { useApp, type SyncState } from '../../store';
import { LOGIN_TOAST_VISIBLE_MS } from '../../time';
import { responseEnvelopeFailure } from '../model/controlActions';

interface LoginToastState { shown: boolean; visible: boolean; error: string | null }
interface ManagerOpenResult { ok?: boolean; error?: string; reason?: string }
type LoginToastAction = { type: 'show' } | { type: 'hide' } | { type: 'error'; message: string };

function loginToastReducer(state: LoginToastState, action: LoginToastAction): LoginToastState {
  if (action.type === 'show') {
    if (state.shown) return state;
    return { shown: true, visible: true, error: null };
  }
  if (action.type === 'error') {
    return state.visible ? { ...state, error: action.message } : state;
  }
  return state.visible ? { shown: state.shown, visible: false, error: null } : state;
}

export function useLoginToast(): { visible: boolean; error: string | null; dismiss: () => void; openManager: () => Promise<void> } {
  const sync: SyncState = useApp((s) => s.sync);
  const [toast, dispatch] = useReducer(loginToastReducer, { shown: false, visible: false, error: null });

  // 앱 시작 뒤 계정 확인이 끝났는데 로그인되어 있지 않으면 한 번만 안내하고,
  // 로그인되면 즉시 닫는다.
  useEffect(() => {
    if (sync.account_known) { dispatch({ type: 'hide' }); return; }
    if (toast.shown) return;
    if (sync.state === 'account_unknown' && sync.last_error) dispatch({ type: 'show' });
  }, [sync.state, sync.account_known, sync.last_error, toast.shown]);

  useEffect(() => {
    if (!toast.visible) return;
    const timer = setTimeout(() => dispatch({ type: 'hide' }), LOGIN_TOAST_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [toast.visible]);

  const openManager = async (): Promise<void> => {
    try {
      const result = await bridge.invoke<ManagerOpenResult>('hoyolab_manager:open');
      const failure = responseEnvelopeFailure(result, 'HoYoLAB 관리 창을 열지 못했습니다.');
      if (!result || failure) {
        dispatch({ type: 'error', message: failure ?? 'HoYoLAB 관리 창을 열지 못했습니다.' });
        return;
      }
      dispatch({ type: 'hide' });
    } catch (error) {
      dispatch({ type: 'error', message: 'HoYoLAB 관리 창을 열지 못했습니다: ' + String(error) });
    }
  };

  return { visible: toast.visible, error: toast.error, dismiss: () => dispatch({ type: 'hide' }), openManager };
}
