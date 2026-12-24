// 앱 업데이트 섹션의 확인·다운로드·적용·폴링 상태와 IPC 동작.
import { useEffect, useReducer, useRef, type Dispatch, type MutableRefObject } from 'react';
import { bridge } from '../../bridge';
import { UPDATE_STATUS_POLL_MS } from '../../time';
import { responseEnvelopeFailure } from '../model/controlActions';
import {
  INITIAL_UPDATE_UI, updateReducer,
  type UpdateAction, type UpdateCheckView, type UpdateStatusView, type UpdateUiState,
} from '../model/updateSectionState';

type PollRef = MutableRefObject<ReturnType<typeof setInterval> | undefined>;

function stopPollTimer(pollRef: PollRef): void {
  if (pollRef.current !== undefined) {
    clearInterval(pollRef.current);
    pollRef.current = undefined;
  }
}

async function pollUpdateStatus(dispatch: Dispatch<UpdateAction>, pollRef: PollRef): Promise<void> {
  try {
    const s = await bridge.invoke<UpdateStatusView>('update:status');
    dispatch({ type: 'status', status: s });
    if (s.phase !== 'downloading') stopPollTimer(pollRef);
  } catch (error) {
    stopPollTimer(pollRef);
    dispatch({ type: 'message', failed: true, message: '업데이트 상태를 확인하지 못했습니다: ' + String(error) });
  }
}

function startPollTimer(dispatch: Dispatch<UpdateAction>, pollRef: PollRef): void {
  stopPollTimer(pollRef);
  void pollUpdateStatus(dispatch, pollRef);
  pollRef.current = setInterval(() => { void pollUpdateStatus(dispatch, pollRef); }, UPDATE_STATUS_POLL_MS);
}

export async function runUpdateCheck(force: boolean, dispatch: Dispatch<UpdateAction>): Promise<void> {
  dispatch({ type: 'checkStart' });
  try {
    const result = await bridge.invoke<UpdateCheckView>('update:check', { force });
    dispatch({ type: 'checkResult', result, checkedAt: new Date().toLocaleTimeString() });
  } catch (e) {
    dispatch({ type: 'checkFail', message: '확인 실패: ' + String(e) });
  }
}

export async function startUpdateDownload(dispatch: Dispatch<UpdateAction>, pollRef: PollRef): Promise<void> {
  dispatch({ type: 'downloadBegin' });
  try {
    const r = await bridge.invoke<{ ok?: boolean; error?: string; reason?: string }>('update:download');
    const failure = responseEnvelopeFailure(r, '다운로드를 시작하지 못했습니다.');
    if (failure) {
      dispatch({ type: 'message', failed: true, message: failure });
      return;
    }
    startPollTimer(dispatch, pollRef);
  } catch (e) {
    dispatch({ type: 'message', failed: true, message: '다운로드 실패: ' + String(e) });
  }
}

export async function cancelUpdateDownload(dispatch: Dispatch<UpdateAction>, pollRef: PollRef): Promise<void> {
  try { await bridge.invoke('update:cancel'); } catch { /* 폴링이 상태를 맞춘다 */ }
  stopPollTimer(pollRef);
  dispatch({ type: 'cancel' });
}

export async function applyUpdateDownload(dispatch: Dispatch<UpdateAction>): Promise<void> {
  if (!window.confirm('앱을 종료하고 새 버전을 적용한 뒤 다시 실행합니다.\n계속하시겠습니까?')) return;
  dispatch({ type: 'setFailed', failed: false });
  try {
    const r = await bridge.invoke<{ ok?: boolean; error?: string; reason?: string }>('update:apply');
    const failure = responseEnvelopeFailure(r, '적용을 시작하지 못했습니다.');
    if (failure) {
      dispatch({ type: 'message', failed: true, message: failure });
      return;
    }
    dispatch({ type: 'message', failed: false, message: '앱을 종료하고 업데이트를 적용한 뒤 다시 실행합니다. 잠시 기다려야 합니다.' });
  } catch (e) {
    dispatch({ type: 'message', failed: true, message: '적용 실패: ' + String(e) });
  }
}

export async function openUpdateRelease(dispatch: Dispatch<UpdateAction>): Promise<void> {
  try { await bridge.invoke('update:open_release'); }
  catch (e) { dispatch({ type: 'message', failed: true, message: '릴리즈 페이지를 열지 못했습니다: ' + String(e) }); }
}

export interface UpdateSectionApi {
  ui: UpdateUiState;
  checkNow: () => Promise<void>;
  startDownload: () => Promise<void>;
  cancelDownload: () => Promise<void>;
  applyDownload: () => Promise<void>;
  openRelease: () => Promise<void>;
}

export function useUpdateSection(): UpdateSectionApi {
  const [ui, dispatch] = useReducer(updateReducer, INITIAL_UPDATE_UI);
  const pollRef = useRef<ReturnType<typeof setInterval> | undefined>(undefined);

  useEffect(() => {
    void runUpdateCheck(false, dispatch);
    return () => stopPollTimer(pollRef);
  }, []);

  return {
    ui,
    checkNow: () => runUpdateCheck(true, dispatch),
    startDownload: () => startUpdateDownload(dispatch, pollRef),
    cancelDownload: () => cancelUpdateDownload(dispatch, pollRef),
    applyDownload: () => applyUpdateDownload(dispatch),
    openRelease: () => openUpdateRelease(dispatch),
  };
}
