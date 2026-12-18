// 설정 창의 초기 정보(버전)·2초 상태 폴링·store 동기화를 담당한다.
import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { bridge } from '../../bridge';
import { useApp } from '../../store';
import { CONTROL_STATE_POLL_MS } from '../../time';
import { parseEngineState, parseSyncState } from '../model/controlSnapshot';
import { responseEnvelopeFailure, responseRecord } from '../model/controlActions';

export interface ControlData {
  state: Record<string, unknown> | null;
  appVersion: string | null;
  error: string | null;
  refreshState: () => Promise<void>;
}

interface ControlDataState {
  state: Record<string, unknown> | null;
  appVersion: string | null;
  error: string | null;
}

interface PollToken { disposed: boolean }

type SetControlData = Dispatch<SetStateAction<ControlDataState>>;

function setStateValue(setData: SetControlData, s: unknown): void {
  const state = responseRecord(s);
  setData((prev) => ({ ...prev, state }));
}

function setAppVersionValue(setData: SetControlData, appVersion: string): void {
  setData((prev) => ({ ...prev, appVersion }));
}

function setLoadError(setData: SetControlData, error: string | null): void {
  setData((prev) => (prev.error === error ? prev : { ...prev, error }));
}

function loadAppVersion(token: PollToken, setData: SetControlData): void {
  void bridge.invoke<{ version?: unknown }>('app:info')
    .then((info) => {
      if (!token.disposed && typeof info?.version === 'string') setAppVersionValue(setData, info.version);
    })
    .catch((error) => {
      if (!token.disposed) setLoadError(setData, '앱 정보를 불러오지 못했습니다: ' + String(error));
    });
}

function loadControlState(token: PollToken, setData: SetControlData): void {
  void bridge.invoke('state:get')
    .then((s) => {
      if (token.disposed) return;
      const failure = responseEnvelopeFailure(s, '응답 오류');
      if (failure) {
        setLoadError(setData, '앱 상태를 불러오지 못했습니다: ' + failure);
        return;
      }
      setStateValue(setData, s);
      setLoadError(setData, null);
    })
    .catch((error) => {
      if (!token.disposed) setLoadError(setData, '앱 상태를 불러오지 못했습니다: ' + String(error));
    });
}

function cleanupControlData(token: PollToken, timer: ReturnType<typeof setInterval>): void {
  token.disposed = true;
  clearInterval(timer);
}

function startControlData(setData: SetControlData): () => void {
  const token: PollToken = { disposed: false };
  loadAppVersion(token, setData);
  void bridge.invoke('game:window_list').catch((error) => {
    if (!token.disposed) setLoadError(setData, '게임 창 목록을 불러오지 못했습니다: ' + String(error));
  });
  loadControlState(token, setData);
  const timer = setInterval(() => loadControlState(token, setData), CONTROL_STATE_POLL_MS);
  return () => cleanupControlData(token, timer);
}

function syncControlStore(state: Record<string, unknown> | null): void {
  if (!state) return;
  const profileEpoch = state.profileEpoch;
  if (typeof profileEpoch !== 'number' || profileEpoch !== useApp.getState().profileEpoch) return;
  const store = useApp.getState();
  const engine = parseEngineState(state.engine);
  if (engine) store.setEngine(engine);
  const sync = parseSyncState(state.sync);
  if (sync) store.setSync(sync);
}

async function refreshControlState(setData: SetControlData): Promise<void> {
  try {
    const s = await bridge.invoke('state:get');
    const failure = responseEnvelopeFailure(s, '응답 오류');
    if (failure) {
      setLoadError(setData, '앱 상태를 다시 불러오지 못했습니다: ' + failure);
      return;
    }
    setStateValue(setData, s);
    setLoadError(setData, null);
  } catch (error) {
    setLoadError(setData, '앱 상태를 다시 불러오지 못했습니다: ' + String(error));
  }
}

export function useControlData(): ControlData {
  const [data, setData] = useState<ControlDataState>({ state: null, appVersion: null, error: null });

  useEffect(() => startControlData(setData), []);

  useEffect(
    () => syncControlStore(data.state),
    [data.state?.engine, data.state?.sync, data.state?.profileEpoch],
  );

  return {
    state: data.state,
    appVersion: data.appVersion,
    error: data.error,
    refreshState: () => refreshControlState(setData),
  };
}
