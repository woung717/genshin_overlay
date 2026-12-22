// 단축키 섹션의 초기 상태 조회·폴링·저장·클릭 모드 전환 IPC 동작.
import { useEffect, useReducer, type Dispatch } from 'react';
import { bridge } from '../../bridge';
import { ko } from '../../i18n.ko';
import { INPUT_STATUS_POLL_MS } from '../../time';
import { responseEnvelopeFailure, responseFailure } from '../model/controlActions';
import { clickChordLabel, parseClickChord } from '../../../electron/input/click-chord';
import {
  INITIAL_SHORTCUTS_UI, shortcutsReducer,
  type ShortcutsAction, type ShortcutsUiState,
} from '../model/shortcutsSectionState';
import {
  parseInputStatusResponse, resolveInitialShortcut, type InputStateResponse,
} from '../model/shortcutsInputParsing';

interface PollToken { cancelled: boolean; pollFailed: boolean }

function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Mac/i.test(navigator.platform);
}

function refreshShortcutInputStatus(dispatch: Dispatch<ShortcutsAction>, token: PollToken): void {
  void bridge.invoke('state:get').then((s) => {
    if (token.cancelled) return;
    const failure = responseEnvelopeFailure(s, '응답 오류');
    if (failure) {
      if (!token.pollFailed) {
        token.pollFailed = true;
        dispatch({ type: 'failed', message: '입력 상태를 갱신하지 못했습니다: ' + failure });
      }
      return;
    }
    token.pollFailed = false;
    dispatch({ type: 'input', input: parseInputStatusResponse(s) });
  }).catch((error) => {
    if (token.cancelled || token.pollFailed) return;
    token.pollFailed = true;
    dispatch({ type: 'failed', message: '입력 상태를 갱신하지 못했습니다: ' + String(error) });
  });
}

function initializeShortcuts(dispatch: Dispatch<ShortcutsAction>, token: PollToken): void {
  void bridge.invoke<InputStateResponse>('state:get')
    .then((s) => {
      if (token.cancelled) return;
      const failure = responseEnvelopeFailure(s, '응답 오류');
      if (failure) {
        dispatch({ type: 'failed', message: '단축키 설정을 불러오지 못했습니다: ' + failure });
        return;
      }
      const resolved = resolveInitialShortcut(s);
      dispatch({ type: 'initial', input: resolved.input, shortcut: resolved.shortcut });
    })
    .catch((error) => {
      if (!token.cancelled) dispatch({ type: 'failed', message: '단축키 설정을 불러오지 못했습니다: ' + String(error) });
    });
}

async function applyShortcutSettings(
  platform: NodeJS.Platform,
  toggle: string,
  quit: string,
  mask: number,
  dispatch: Dispatch<ShortcutsAction>,
): Promise<boolean> {
  const chord = clickChordLabel(mask, platform);
  const parsed = parseClickChord(chord);
  if (!parsed.ok) { dispatch({ type: 'failed', message: parsed.reason }); return false; }
  try {
    const res = await bridge.invoke<{ ok?: boolean; shortcuts?: { toggle: string; quit: string }; clickChord?: string; error?: string; reason?: string }>(
      'shortcuts:set',
      { toggle: toggle.trim(), quit: quit.trim(), clickChord: chord },
    );
    const failure = responseFailure(res, '적용 실패', true);
    if (failure) {
      // 원자적 교체 실패: 이전 키/조합키가 유지된다. 실패 사유를 표시한다.
      dispatch({ type: 'failed', message: failure });
      return false;
    }
    if (!res) return false;
    // 성공 리턴값이 곧 권위값 — 등록에 성공해 확정된 키만 표시(가짜 active 기록 금지).
    const appliedChord = res.clickChord ?? chord;
    const applied = parseClickChord(appliedChord);
    dispatch({
      type: 'success',
      message: ko.settings.shortcutApplyDone,
      saved: res.shortcuts ? { ...res.shortcuts, clickChord: appliedChord } : undefined,
      mask: applied.ok ? applied.mask : undefined,
    });
    return true;
  } catch (error) {
    dispatch({ type: 'failed', message: '단축키 적용 실패: ' + String(error) });
    return false;
  }
}

async function toggleShortcutClickMode(dispatch: Dispatch<ShortcutsAction>): Promise<void> {
  try {
    const res = await bridge.invoke<{ ok?: boolean; clickMode?: boolean; error?: string; reason?: string }>('input:set_click_mode', {});
    const failure = responseFailure(res, '클릭 모드 전환 실패', true);
    if (failure) { dispatch({ type: 'failed', message: failure }); return; }
    if (!res) return;
    dispatch({ type: 'success', message: '' });
  } catch (error) {
    dispatch({ type: 'failed', message: '클릭 모드 전환 실패: ' + String(error) });
  }
}

async function setShortcutCaptureMode(active: boolean): Promise<void> {
  try {
    await bridge.invoke('shortcuts:capture_mode', { active });
  } catch { /* 캡처 모드 전환 실패는 단축키 입력 자체를 막지 않는다. */ }
}

export interface ShortcutsSectionApi {
  ui: ShortcutsUiState;
  mac: boolean;
  platform: NodeJS.Platform;
  setToggle: (value: string) => void;
  setQuit: (value: string) => void;
  toggleBit: (bit: number, on: boolean) => void;
  apply: (toggle: string, quit: string, mask: number) => Promise<boolean>;
  toggleClickMode: () => Promise<void>;
  setCaptureMode: (active: boolean) => Promise<void>;
}

export function useShortcutsSection(): ShortcutsSectionApi {
  const mac = isMacPlatform();
  const platform: NodeJS.Platform = mac ? 'darwin' : 'win32';
  const [ui, dispatch] = useReducer(shortcutsReducer, INITIAL_SHORTCUTS_UI);

  useEffect(() => {
    const token: PollToken = { cancelled: false, pollFailed: false };
    initializeShortcuts(dispatch, token);
    const timer = setInterval(() => refreshShortcutInputStatus(dispatch, token), INPUT_STATUS_POLL_MS);
    return () => {
      token.cancelled = true;
      clearInterval(timer);
    };
  }, []);

  return {
    ui, mac, platform,
    setToggle: (value) => dispatch({ type: 'setToggle', value }),
    setQuit: (value) => dispatch({ type: 'setQuit', value }),
    toggleBit: (bit, on) => dispatch({ type: 'toggleBit', bit, on }),
    apply: (toggle, quit, mask) => applyShortcutSettings(platform, toggle, quit, mask, dispatch),
    toggleClickMode: () => toggleShortcutClickMode(dispatch),
    setCaptureMode: (active) => setShortcutCaptureMode(active),
  };
}
