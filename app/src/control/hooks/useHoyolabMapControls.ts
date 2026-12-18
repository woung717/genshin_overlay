// HoYoLAB 지도 창 섹션의 상태·IPC 동작을 모은 훅.
import { useEffect, useRef, useState, type Dispatch, type MutableRefObject } from 'react';
import { bridge } from '../../bridge';
import type { HoyolabMapState } from '../../store';
import {
  HOYOLAB_MAP_DEFAULT_HEIGHT, HOYOLAB_MAP_DEFAULT_WIDTH,
  HOYOLAB_MAP_MAX_WIDTH, HOYOLAB_MAP_MIN_WIDTH,
} from '../../../electron/hoyolab/map/window';
import { useSectionStatus, type SectionStatusAction, type SectionStatusState } from './useSectionStatus';
import {
  requestHoyolabAccount, requestHoyolabFocus, requestHoyolabFollow, requestHoyolabInteraction,
  requestHoyolabOpenManager, requestHoyolabReload, requestHoyolabResetBounds, requestHoyolabToggle,
  type HoyolabActionResult,
} from '../model/hoyolabMapActions';
import { responseEnvelopeFailure, type ActionInvoke } from '../model/controlActions';

export type { HoyolabActionResult } from '../model/hoyolabMapActions';

const invokeBridge: ActionInvoke = (channel, payload) => bridge.invoke(channel, payload);

function finishAction(dispatch: Dispatch<SectionStatusAction>, result: HoyolabActionResult): void {
  if (result.failed) dispatch({ type: 'fail', message: result.message });
  else dispatch({ type: 'success', message: result.message });
}

function initialSizeWidth(status: HoyolabMapState): number {
  const width = Number(status.bounds?.width);
  return Number.isFinite(width) && width > 0 ? Math.round(width) : HOYOLAB_MAP_DEFAULT_WIDTH;
}

function requestHoyolabMapStatus(dispatch: Dispatch<SectionStatusAction>): void {
  void bridge.invoke('hoyolab_map:status').catch((error) => {
    dispatch({ type: 'fail', message: '지도 창 상태를 확인하지 못했습니다: ' + String(error) });
  });
}

function syncSizeFromStatus(status: HoyolabMapState, setSizeWidth: Dispatch<React.SetStateAction<number>>): void {
  const width = Number(status.bounds?.width);
  if (Number.isFinite(width) && width > 0) setSizeWidth(Math.round(width));
}

function changeHoyolabSize(
  value: number,
  dispatch: Dispatch<SectionStatusAction>,
  sizeRequest: MutableRefObject<number>,
  setSizeWidth: Dispatch<React.SetStateAction<number>>,
): void {
  const next = Math.round(value);
  const seq = ++sizeRequest.current;
  setSizeWidth(next);
  dispatch({ type: 'setFailed', failed: false });
  void bridge.invoke<{ ok?: boolean; width?: number; height?: number; error?: string; reason?: string }>('hoyolab_map:size', { width: next })
    .then((r) => {
      const failure = responseEnvelopeFailure(r, '지도 창 크기 설정 실패');
      if (failure) {
        dispatch({ type: 'fail', message: failure });
        return;
      }
      if (seq === sizeRequest.current && typeof r?.width === 'number') {
        setSizeWidth(Math.round(r.width));
      }
    })
    .catch((error) => {
      if (seq === sizeRequest.current) dispatch({ type: 'fail', message: '지도 창 크기 설정 실패: ' + String(error) });
    });
}

function previewHoyolabSize(dispatch: Dispatch<SectionStatusAction>): void {
  void bridge.invoke('hoyolab_map:size_preview', { show: true }).catch((error) => {
    dispatch({ type: 'fail', message: '지도 창 크기 미리보기 실패: ' + String(error) });
  });
}

function changeHoyolabOpacity(value: number, dispatch: Dispatch<SectionStatusAction>): void {
  const next = Math.round(Math.min(1, Math.max(0.3, value)) * 100) / 100;
  dispatch({ type: 'setFailed', failed: false });
  void bridge.invoke<{ ok?: boolean; opacity?: number; error?: string; reason?: string }>('hoyolab_map:opacity', { opacity: next })
    .then((r) => {
      const failure = responseEnvelopeFailure(r, '지도 창 투명도 설정 실패');
      if (failure) dispatch({ type: 'fail', message: failure });
    })
    .catch((error) => { dispatch({ type: 'fail', message: '지도 창 투명도 설정 실패: ' + String(error) }); });
}

async function runBusyAction(
  dispatch: Dispatch<SectionStatusAction>,
  action: () => Promise<HoyolabActionResult>,
): Promise<void> {
  dispatch({ type: 'begin' });
  finishAction(dispatch, await action());
}

export interface HoyolabMapControls {
  sectionStatus: SectionStatusState;
  opacity: number;
  sizeWidth: number;
  sizeMax: number;
  sizeValue: number;
  sizeHeight: number;
  changeSize: (value: number) => void;
  previewSize: () => void;
  changeOpacity: (value: number) => void;
  toggleFollow: (enabled: boolean) => Promise<void>;
  openManager: () => Promise<void>;
  toggle: (enabled: boolean) => Promise<void>;
  interaction: () => Promise<void>;
  focusNow: () => Promise<void>;
  account: () => Promise<void>;
  resetBounds: () => Promise<void>;
  reload: () => Promise<void>;
}

export function useHoyolabMapControls(status: HoyolabMapState): HoyolabMapControls {
  const [sectionStatus, dispatch] = useSectionStatus();
  const [sizeWidth, setSizeWidth] = useState(() => initialSizeWidth(status));
  const sizeRequest = useRef(0);

  useEffect(() => requestHoyolabMapStatus(dispatch), []);
  useEffect(() => syncSizeFromStatus(status, setSizeWidth), [status.bounds?.width]);

  const sizeMax = Math.max(HOYOLAB_MAP_MIN_WIDTH, Math.min(HOYOLAB_MAP_MAX_WIDTH, status.size_max_width || HOYOLAB_MAP_MAX_WIDTH));
  const sizeValue = Math.max(HOYOLAB_MAP_MIN_WIDTH, Math.min(sizeMax, sizeWidth));
  const sizeHeight = Math.round(sizeValue * HOYOLAB_MAP_DEFAULT_HEIGHT / HOYOLAB_MAP_DEFAULT_WIDTH);

  return {
    sectionStatus,
    opacity: status.opacity,
    sizeWidth,
    sizeMax,
    sizeValue,
    sizeHeight,
    changeSize: (value) => changeHoyolabSize(value, dispatch, sizeRequest, setSizeWidth),
    previewSize: () => previewHoyolabSize(dispatch),
    changeOpacity: (value) => changeHoyolabOpacity(value, dispatch),
    toggleFollow: (enabled) => runBusyAction(dispatch, () => requestHoyolabFollow(invokeBridge, enabled)),
    openManager: () => runBusyAction(dispatch, () => requestHoyolabOpenManager(invokeBridge)),
    toggle: (enabled) => runBusyAction(dispatch, () => requestHoyolabToggle(invokeBridge, enabled)),
    interaction: () => runBusyAction(dispatch, () => requestHoyolabInteraction(invokeBridge, status.interaction)),
    focusNow: () => runBusyAction(dispatch, () => requestHoyolabFocus(invokeBridge)),
    account: () => runBusyAction(dispatch, () => requestHoyolabAccount(invokeBridge)),
    resetBounds: () => runBusyAction(dispatch, () => requestHoyolabResetBounds(invokeBridge)),
    reload: () => runBusyAction(dispatch, () => requestHoyolabReload(invokeBridge)),
  };
}
