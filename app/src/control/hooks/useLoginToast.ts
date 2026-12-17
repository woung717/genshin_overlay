// 앱 시작 뒤 HoYoLAB 계정 미확인 안내 토스트를 한 번만 띄우고 자동으로 닫는다.
import { useEffect, useReducer } from 'react';
import { bridge } from '../../bridge';
import { useApp, type SyncState } from '../../store';
import { LOGIN_TOAST_VISIBLE_MS } from '../../time';
import { responseEnvelopeFailure } from '../model/controlActions';

interface LoginToastState { shown: boolean; visible: boolean }
interface ManagerOpenResult { ok?: boolean; error?: string }
type LoginToastAction = { type: 'show' } | { type: 'hide' };

function loginToastReducer(state: LoginToastState, action: LoginToastAction): LoginToastState {
  if (action.type === 'show') {
    if (state.shown) return state;
    return { shown: true, visible: true };
  }
  return state.visible ? { shown: state.shown, visible: false } : state;
}

async function requestOpenManager(): Promise<ManagerOpenResult | null> {
  try {
    return await bridge.invoke<ManagerOpenResult>('hoyolab_manager:open');
  } catch {
    return null;
  }
}

export function useLoginToast(): { visible: boolean; dismiss: () => void; openManager: () => Promise<void> } {
  const sync: SyncState = useApp((s) => s.sync);
  const [toast, dispatch] = useReducer(loginToastReducer, { shown: false, visible: false });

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
    const result = await requestOpenManager();
    if (!result || responseEnvelopeFailure(result, 'HoYoLAB 관리 창을 열지 못했습니다.')) return;
    dispatch({ type: 'hide' });
  };

  return { visible: toast.visible, dismiss: () => dispatch({ type: 'hide' }), openManager };
}
