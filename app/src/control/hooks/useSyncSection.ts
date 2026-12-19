// HoYoLAB 연동 섹션의 폴링·IPC 액션·확인 대기 상태.
import { useEffect, useReducer, type Dispatch } from 'react';
import { bridge } from '../../bridge';
import { useApp, type HoyolabMapState, type ProfileInfo, type SyncState } from '../../store';
import { MS_PER_SECOND, SYNC_BUSY_CONFIRM_MS, SYNC_BUSY_TICK_MS } from '../../time';
import { INITIAL_SYNC_UI, syncReducer, type SyncAction, type SyncPending, type SyncUiState } from '../model/syncSectionState';
import { parseSyncState } from '../model/controlSnapshot';
import { requestSyncFollow } from '../model/syncActions';
import { responseEnvelopeFailure, responseFailure, type ActionInvoke } from '../model/controlActions';

export interface SyncSectionApi {
  ui: SyncUiState;
  sync: SyncState;
  managerStatus: HoyolabMapState;
  profile: ProfileInfo | null;
  linked: boolean;
  connect: () => Promise<void>;
  refresh: () => Promise<void>;
  pull: () => Promise<void>;
  push: () => Promise<void>;
  confirmPending: () => Promise<void>;
  cancelPending: () => void;
  toggleFollow: (enabled: boolean) => Promise<void>;
  focusNow: () => Promise<void>;
  pullFilters: () => Promise<void>;
  pushFilters: () => Promise<void>;
  openManager: () => Promise<void>;
  flush: () => Promise<void>;
}

interface BrowserFollowResponse { browserFollow?: boolean }

const invokeBridge: ActionInvoke = (channel, payload) => bridge.invoke(channel, payload);

async function refreshSyncState(): Promise<void> {
  const state = await bridge.invoke<{ sync?: unknown }>('state:get');
  const failure = responseEnvelopeFailure(state, '응답 오류');
  if (failure) throw new Error(failure);
  const sync = parseSyncState(state?.sync);
  if (sync) useApp.getState().setSync(sync);
}

async function refreshAfterSyncAction(dispatch: Dispatch<SyncAction>): Promise<void> {
  try {
    await refreshSyncState();
  } catch (error) {
    dispatch({ type: 'fail', message: '동기화 상태를 새로 고치지 못했습니다: ' + String(error) });
  }
}

async function runSyncChannel(dispatch: Dispatch<SyncAction>, channel: string, payload?: unknown): Promise<Record<string, unknown> | null> {
  dispatch({ type: 'begin', at: Date.now(), message: 'HoYoLAB에 연결하는 중이에요… 잠시 기다려 주세요.' });
  try {
    const result = await bridge.invoke<Record<string, unknown> | null>(channel, payload);
    const failure = responseEnvelopeFailure(result, '요청 실패');
    if (failure) { dispatch({ type: 'fail', message: failure }); return null; }
    dispatch({ type: 'setBusy', busy: false });
    return result;
  } catch (error) {
    dispatch({ type: 'fail', message: '실패: ' + String(error) });
    return null;
  }
}

async function runToggleFollow(dispatch: Dispatch<SyncAction>, enabled: boolean): Promise<void> {
  dispatch({ type: 'begin' });
  const outcome = await requestSyncFollow(invokeBridge, enabled);
  if (!outcome.ok) {
    dispatch({ type: 'fail', message: outcome.message });
    return;
  }
  if (outcome.enabled !== undefined) dispatch({ type: 'follow', follow: outcome.enabled });
  dispatch({ type: 'success', message: outcome.message });
}

async function runOpenManager(dispatch: Dispatch<SyncAction>): Promise<void> {
  dispatch({ type: 'begin' });
  try {
    const result = await bridge.invoke<{ ok?: boolean; open?: boolean; error?: string; reason?: string }>('hoyolab_manager:open');
    const failure = responseEnvelopeFailure(result, 'HoYoLAB 관리 창을 열지 못했습니다.');
    if (failure) {
      dispatch({ type: 'fail', message: failure });
      return;
    }
    dispatch({ type: 'success', message: 'HoYoLAB 지도 페이지를 일반 관리 창으로 열었어요. 로그인한 뒤 계정 연결이나 기록 동기화를 눌러 주세요.' });
  } catch (error) {
    dispatch({ type: 'fail', message: '실패: ' + String(error) });
  }
}

async function runFlush(dispatch: Dispatch<SyncAction>): Promise<void> {
  dispatch({ type: 'begin', message: '남은 변경을 보내는 중…' });
  try {
    const result = await bridge.invoke<number | { ok?: boolean; error?: string; reason?: string } | null>('sync:flush');
    const failure = responseEnvelopeFailure(result, '대기 변경 전송 실패');
    if (failure) {
      dispatch({ type: 'fail', message: failure });
      return;
    }
    if (typeof result === 'number') {
      dispatch({ type: 'success', message: `남은 변경 ${result}개를 보냈어요.` });
      await refreshAfterSyncAction(dispatch);
    } else {
      dispatch({ type: 'fail', message: '대기 변경 전송 실패' });
    }
  } catch (error) {
    dispatch({ type: 'fail', message: '실패: ' + String(error) });
  }
}

function loadBrowserFollow(dispatch: Dispatch<SyncAction>): void {
  void bridge.invoke<BrowserFollowResponse>('state:get')
    .then((state) => {
      const failure = responseEnvelopeFailure(state, '응답 오류');
      if (failure) {
        dispatch({ type: 'fail', message: 'HoYoLAB 설정을 불러오지 못했습니다: ' + failure });
        return;
      }
      dispatch({ type: 'follow', follow: Boolean(state?.browserFollow) });
    })
    .catch((error) => {
      dispatch({ type: 'fail', message: 'HoYoLAB 설정을 불러오지 못했습니다: ' + String(error) });
    });
}

function updateBusySeconds(dispatch: Dispatch<SyncAction>, busyAt: number): void {
  dispatch({ type: 'seconds', seconds: Math.max(0, Math.round((Date.now() - busyAt) / MS_PER_SECOND)) });
}

function startBusyTicker(dispatch: Dispatch<SyncAction>, busy: boolean, busyAt: number): () => void {
  if (!busy) return () => undefined;
  dispatch({ type: 'seconds', seconds: 0 });
  const timer = setInterval(() => updateBusySeconds(dispatch, busyAt), SYNC_BUSY_TICK_MS);
  return () => { clearInterval(timer); };
}

function expirePendingConfirmation(dispatch: Dispatch<SyncAction>): void {
  dispatch({ type: 'pending', pending: null });
  dispatch({ type: 'setMessage', message: '확인 시간이 지나서 취소했어요. 다시 시도해 주세요.' });
}

function startPendingExpiry(dispatch: Dispatch<SyncAction>, pending: SyncPending | null): () => void {
  if (!pending) return () => undefined;
  const timer = setTimeout(() => expirePendingConfirmation(dispatch), SYNC_BUSY_CONFIRM_MS);
  return () => clearTimeout(timer);
}

async function runSyncConnect(dispatch: Dispatch<SyncAction>): Promise<void> {
  const result = await runSyncChannel(dispatch, 'sync:connect');
  if (result) {
    const name = result.account_name ? `${String(result.account_name)} (${String(result.account)})` : String(result.account);
    dispatch({ type: 'success', message: `HoYoLAB 계정에 연결했어요: ${name}. 원래 기록은 자동으로 바꾸지 않았어요.` });
    await refreshAfterSyncAction(dispatch);
  }
}

async function runSyncRefresh(dispatch: Dispatch<SyncAction>): Promise<void> {
  const result = await runSyncChannel(dispatch, 'sync:refresh');
  if (result) {
    const count = typeof result.collected === 'number' ? ` (${result.collected}개)` : '';
    dispatch({ type: 'success', message: `HoYoLAB 수집 기록을 불러왔어요${count}.` });
    await refreshAfterSyncAction(dispatch);
  }
}

// 확인은 window.confirm(네이티브 모달)을 쓰지 않는다. Windows에서 전체화면 게임 뒤에
// 모달이 가려지면 창 전체가 멈춘 것처럼 보인다. 대신 인라인 확인 상자를 띄운다.
async function prepareSyncPending(dispatch: Dispatch<SyncAction>, direction: SyncPending['direction']): Promise<void> {
  const diff = await runSyncChannel(dispatch, 'sync:diff');
  if (!diff) return;
  const changed = Number(diff.changed ?? 0);
  if (!changed) { dispatch({ type: 'setMessage', message: 'HoYoLAB과 앱의 수집 기록이 이미 같습니다.' }); return; }
  dispatch({ type: 'pending', pending: { direction, diff } });
  dispatch({ type: 'setMessage', message: '바꿀 내용을 확인해 주세요.' });
  await refreshAfterSyncAction(dispatch);
}

async function runSyncConfirmPending(dispatch: Dispatch<SyncAction>, pending: SyncPending | null): Promise<void> {
  if (!pending) return;
  const { direction, diff } = pending;
  dispatch({ type: 'pending', pending: null });
  // diff 스냅샷을 함께 보내 확인 상자에 보여준 상태를 그대로 적용한다(두 번째 원격 읽기 생략).
  const result = direction === 'pull'
    ? await runSyncChannel(dispatch, 'sync:apply_remote', { diff })
    : await runSyncChannel(dispatch, 'sync:push_all', { diff });
  if (!result) return;
  dispatch({ type: 'success', message: direction === 'pull'
    ? `HoYoLAB 기록을 앱에 넣었어요: ${String(result.changed ?? 0)}개를 바꿨어요.`
    : `HoYoLAB에 보내기 시작했어요: ${String(result.queued ?? 0)}개. 연결이 유지되면 자동으로 전송돼요.` });
  await refreshAfterSyncAction(dispatch);
}

function cancelSyncPending(dispatch: Dispatch<SyncAction>): void {
  dispatch({ type: 'pending', pending: null });
  dispatch({ type: 'setMessage', message: '취소했어요.' });
}

async function runSyncFocusNow(dispatch: Dispatch<SyncAction>): Promise<void> {
  const result = await runSyncChannel(dispatch, 'sync:focus_now');
  if (!result) return;
  const failure = responseFailure(result, '지도 이동 실패', true);
  if (failure) {
    dispatch({ type: 'fail', message: failure });
    return;
  }
  dispatch({ type: 'success', message: result.stale
    ? '마지막으로 인식한 게임 위치로 HoYoLAB 지도를 이동했습니다. (게임 지도를 열면 최신 위치로 갱신됩니다)'
    : '현재 게임 위치로 HoYoLAB 지도를 이동했습니다.' });
  await refreshAfterSyncAction(dispatch);
}

// 지도 표시 항목 ↔ 앱 종류 필터. 수동 버튼이며 로그인·프로필 연결이 필요 없다.
// HoYoLAB 지도는 한 번에 한 지역만 보이므로, 관리 창에 열린 지역 기준으로 각각 적용한다.
async function runSyncPullFilters(dispatch: Dispatch<SyncAction>): Promise<void> {
  const result = await runSyncChannel(dispatch, 'sync:filters_pull');
  if (!result) return;
  const mapLabel = typeof result.mapId === 'number' ? `이 지도에서 ` : '';
  dispatch({ type: 'success', message: `${mapLabel}보이던 마커 종류를 앱에도 그대로 적용했어요: 모두 ${String(result.total)}개 (켜짐 ${String(result.on)} · 꺼짐 ${String(result.off)}). 다른 지역도 똑같이 하려면 그 지역을 지도에서 열고 다시 눌러 주세요.` });
  await refreshAfterSyncAction(dispatch);
}

async function runSyncPushFilters(dispatch: Dispatch<SyncAction>): Promise<void> {
  const result = await runSyncChannel(dispatch, 'sync:filters_push');
  if (!result) return;
  const mapLabel = typeof result.mapId === 'number' ? '이 지도에서는 ' : '';
  dispatch({ type: 'success', message: `${mapLabel}앱에서 켜 둔 마커 종류를 HoYoLAB 지도에도 적용했어요: ${String(result.changed ?? 0)}개를 바꿨어요.` });
  await refreshAfterSyncAction(dispatch);
}

export function useSyncSection(): SyncSectionApi {
  const sync = useApp((s) => s.sync);
  const managerStatus = useApp((s) => s.hoyolabMap);
  const profile = useApp((s) => s.profile);
  const [ui, dispatch] = useReducer(syncReducer, INITIAL_SYNC_UI);
  const linked = Boolean(profile?.kind === 'sync' && sync.account_known && sync.account && profile.account_id === sync.account);

  useEffect(() => loadBrowserFollow(dispatch), []);
  // 대기 중에는 경과 시간을 세서 보여준다 — 통신이 진행 중인지 사용자가 알 수 있게.
  useEffect(() => startBusyTicker(dispatch, ui.busy, ui.busyAt), [ui.busy, ui.busyAt]);
  // 확인 상자는 영원히 열어두지 않는다. 60초 안에 누르지 않으면 안전하게 취소한다.
  useEffect(() => startPendingExpiry(dispatch, ui.pending), [ui.pending]);

  return {
    ui, sync, managerStatus, profile, linked,
    connect: () => runSyncConnect(dispatch),
    refresh: () => runSyncRefresh(dispatch),
    pull: () => prepareSyncPending(dispatch, 'pull'),
    push: () => prepareSyncPending(dispatch, 'push'),
    confirmPending: () => runSyncConfirmPending(dispatch, ui.pending),
    cancelPending: () => cancelSyncPending(dispatch),
    toggleFollow: (enabled) => runToggleFollow(dispatch, enabled),
    focusNow: () => runSyncFocusNow(dispatch),
    pullFilters: () => runSyncPullFilters(dispatch),
    pushFilters: () => runSyncPushFilters(dispatch),
    openManager: () => runOpenManager(dispatch),
    flush: () => runFlush(dispatch),
  };
}
