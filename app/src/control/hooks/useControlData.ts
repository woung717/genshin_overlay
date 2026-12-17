// 설정 창의 초기 정보(버전)·2초 상태 폴링·store 동기화를 담당한다.
import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { bridge } from '../../bridge';
import { useApp } from '../../store';
import { CONTROL_STATE_POLL_MS } from '../../time';
import { parseEngineState, parseSyncState } from '../model/controlSnapshot';

export interface ControlData {
  state: Record<string, unknown> | null;
  appVersion: string | null;
  refreshState: () => Promise<void>;
}

interface ControlDataState {
  state: Record<string, unknown> | null;
  appVersion: string | null;
}

interface PollToken { disposed: boolean }

type SetControlData = Dispatch<SetStateAction<ControlDataState>>;

function setStateValue(setData: SetControlData, s: unknown): void {
  setData((prev) => ({ ...prev, state: s as Record<string, unknown> }));
}

function setAppVersionValue(setData: SetControlData, appVersion: string): void {
  setData((prev) => ({ ...prev, appVersion }));
}

function loadAppVersion(token: PollToken, setData: SetControlData): void {
  void bridge.invoke<{ version?: unknown }>('app:info')
    .then((info) => {
      if (!token.disposed && typeof info?.version === 'string') setAppVersionValue(setData, info.version);
    })
    .catch(() => undefined);
}

function loadControlState(token: PollToken, setData: SetControlData): void {
  void bridge.invoke('state:get')
    .then((s) => { if (!token.disposed) setStateValue(setData, s); })
    .catch(() => undefined);
}

function cleanupControlData(token: PollToken, timer: ReturnType<typeof setInterval>): void {
  token.disposed = true;
  clearInterval(timer);
}

function startControlData(setData: SetControlData): () => void {
  const token: PollToken = { disposed: false };
  loadAppVersion(token, setData);
  void bridge.invoke('game:window_list');
  loadControlState(token, setData);
  const timer = setInterval(() => loadControlState(token, setData), CONTROL_STATE_POLL_MS);
  return cleanupControlData.bind(null, token, timer);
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
  const s = await bridge.invoke('state:get');
  setStateValue(setData, s);
}

export function useControlData(): ControlData {
  const [data, setData] = useState<ControlDataState>({ state: null, appVersion: null });

  useEffect(() => startControlData(setData), []);

  useEffect(
    () => syncControlStore(data.state),
    [data.state?.engine, data.state?.sync, data.state?.profileEpoch],
  );

  return { state: data.state, appVersion: data.appVersion, refreshState: refreshControlState.bind(null, setData) };
}
