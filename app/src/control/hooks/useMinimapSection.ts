// 미니맵 섹션의 IPC 저장·초기화·슬라이더 디바운스와 상태 리듀서를 관리한다.
import { useEffect, useReducer, useRef, type Dispatch, type MutableRefObject } from 'react';
import { bridge } from '../../bridge';
import { useApp, type MinimapState } from '../../store';
import { responseEnvelopeFailure, responseFailure } from '../model/controlActions';
import { clampMinimapScale } from '../model/controlLabels';
import {
  initialMinimapUi, minimapReducer,
  type MinimapAction, type MinimapPatch, type MinimapSaveResult, type MinimapUiState,
} from '../model/minimapSectionState';

async function requestMinimapSettings(patch: MinimapPatch): Promise<MinimapSaveResult> {
  try {
    const r = await bridge.invoke<{ ok?: boolean; error?: string; reason?: string }>('minimap:settings', patch);
    const failure = responseEnvelopeFailure(r, '설정 실패');
    if (failure) return { message: failure, failed: true };
    return { message: '설정을 저장했어요.', failed: false };
  } catch (e) {
    return { message: '설정 실패: ' + String(e), failed: true };
  }
}

async function saveMinimapSetting(dispatch: Dispatch<MinimapAction>, patch: MinimapPatch, label: string): Promise<void> {
  dispatch({ type: 'setFailed', failed: false });
  const result = await requestMinimapSettings(patch);
  dispatch({ type: 'result', message: result.failed ? result.message : label, failed: result.failed });
}

function toggleMinimapSetting(field: 'enabled' | 'auto' | 'placeCache', value: boolean, dispatch: Dispatch<MinimapAction>): void {
  if (field === 'enabled') {
    dispatch({ type: 'setEnabled', enabled: value });
    void saveMinimapSetting(dispatch, { enabled: value }, value ? '미니맵 마커를 켰어요.' : '미니맵 마커를 껐어요.');
    return;
  }
  if (field === 'auto') {
    dispatch({ type: 'setAuto', auto: value });
    void saveMinimapSetting(dispatch, { auto: value }, value ? '자동 맞춤을 켰어요. (권장)' : '자동 맞춤을 껐어요.');
    return;
  }
  dispatch({ type: 'setPlaceCache', placeCache: value });
  void saveMinimapSetting(dispatch, { placeCache: value }, value ? '장소 기억으로 다시 찾기를 켰어요.' : '장소 기억으로 다시 찾기를 껐어요.');
}

function changeMinimapScale(
  value: number,
  timer: MutableRefObject<ReturnType<typeof setTimeout> | undefined>,
  dispatch: Dispatch<MinimapAction>,
): void {
  if (!Number.isFinite(value)) return;
  const next = clampMinimapScale(value);
  dispatch({ type: 'setScale', scale: next });
  if (timer.current) clearTimeout(timer.current);
  timer.current = setTimeout(() => {
    void saveMinimapSetting(dispatch, { scale: Number(next.toFixed(3)) }, '미니맵 맞춤을 저장했어요.');
  }, 180);
}

async function anchorMinimapNow(dispatch: Dispatch<MinimapAction>): Promise<void> {
  dispatch({ type: 'setFailed', failed: false });
  try {
    const r = await bridge.invoke<{ ok?: boolean; error?: string; reason?: string }>('minimap:anchor_now');
    const failure = responseFailure(r, '기준을 잡지 못했어요. 큰 지도를 연 뒤 다시 해보세요.', true);
    if (failure) dispatch({ type: 'result', message: failure, failed: true });
    else dispatch({ type: 'result', message: '큰 지도 중심을 미니맵 기준으로 저장했어요.', failed: false });
  } catch (e) {
    dispatch({ type: 'result', message: '기준 설정 실패: ' + String(e), failed: true });
  }
}

async function clearMinimapPlaceCache(dispatch: Dispatch<MinimapAction>): Promise<void> {
  if (!window.confirm('저장해 둔 미니맵 장소를 모두 지울까요?\n지운 뒤에는 큰 지도를 다시 열어야 그 장소를 기억해요.')) return;
  dispatch({ type: 'setFailed', failed: false });
  try {
    const r = await bridge.invoke<{ ok?: boolean; error?: string; reason?: string }>('minimap:place_cache_clear');
    const failure = responseEnvelopeFailure(r, '장소를 지우지 못했어요.');
    if (failure) dispatch({ type: 'result', message: failure, failed: true });
    else dispatch({ type: 'result', message: '저장해 둔 장소를 지웠어요.', failed: false });
  } catch (e) {
    dispatch({ type: 'result', message: '삭제 실패: ' + String(e), failed: true });
  }
}

export interface MinimapSectionApi {
  minimap: MinimapState;
  mapOpen: boolean;
  ui: MinimapUiState;
  toggle: (field: 'enabled' | 'auto' | 'placeCache', value: boolean) => void;
  changeScale: (value: number) => void;
  anchorNow: () => Promise<void>;
  clearPlaceCache: () => Promise<void>;
}

export function useMinimapSection(): MinimapSectionApi {
  const minimap = useApp((s) => s.minimap);
  const map = useApp((s) => s.map);
  const [ui, dispatch] = useReducer(minimapReducer, minimap, initialMinimapUi);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    dispatch({ type: 'sync', minimap });
  }, [minimap.enabled, minimap.auto, minimap.placeCache, minimap.scale, minimap.anchor_map_id, minimap.anchor_floor]);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  return {
    minimap,
    mapOpen: map.open,
    ui,
    toggle: (field, value) => toggleMinimapSetting(field, value, dispatch),
    changeScale: (value) => changeMinimapScale(value, timer, dispatch),
    anchorNow: () => anchorMinimapNow(dispatch),
    clearPlaceCache: () => clearMinimapPlaceCache(dispatch),
  };
}
