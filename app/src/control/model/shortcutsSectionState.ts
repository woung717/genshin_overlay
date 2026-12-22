// 단축키 섹션의 UI 상태·리듀서. 입력 페이로드 파싱은 shortcutsInputParsing이 담당한다.
import { DEFAULT_CLICK_CHORD, parseClickChord } from '../../../electron/input/click-chord';
import type { InputStatus } from './shortcutsInputParsing';

export interface SavedShortcuts {
  toggle: string;
  quit: string;
  clickChord: string;
}

export interface ShortcutsUiState {
  saved: SavedShortcuts | null;
  toggle: string;
  quit: string;
  mask: number;
  message: string;
  failed: boolean;
  inputStatus: InputStatus | null;
}

export type ShortcutsAction =
  | { type: 'initial'; input: InputStatus | null; shortcut: { toggle: string; quit: string; chord: string } | null }
  | { type: 'input'; input: InputStatus | null }
  | { type: 'setToggle'; value: string }
  | { type: 'setQuit'; value: string }
  | { type: 'toggleBit'; bit: number; on: boolean }
  | { type: 'failed'; message: string }
  | { type: 'success'; message: string; saved?: SavedShortcuts; mask?: number };

export const INITIAL_SHORTCUTS_UI: ShortcutsUiState = {
  saved: null, toggle: '', quit: '', mask: DEFAULT_CLICK_CHORD,
  message: '', failed: false, inputStatus: null,
};

export function shortcutsReducer(state: ShortcutsUiState, action: ShortcutsAction): ShortcutsUiState {
  switch (action.type) {
    case 'initial': {
      if (!action.shortcut) return { ...state, inputStatus: action.input };
      const parsed = parseClickChord(action.shortcut.chord);
      return {
        ...state,
        inputStatus: action.input,
        saved: { toggle: action.shortcut.toggle, quit: action.shortcut.quit, clickChord: action.shortcut.chord },
        toggle: action.shortcut.toggle,
        quit: action.shortcut.quit,
        mask: parsed.ok ? parsed.mask : DEFAULT_CLICK_CHORD,
      };
    }
    case 'input':
      return { ...state, inputStatus: action.input };
    case 'setToggle':
      return { ...state, toggle: action.value };
    case 'setQuit':
      return { ...state, quit: action.value };
    case 'toggleBit':
      return { ...state, mask: action.on ? state.mask | action.bit : state.mask & ~action.bit };
    case 'failed':
      return { ...state, failed: true, message: action.message };
    case 'success':
      return {
        ...state,
        failed: false,
        message: action.message,
        saved: action.saved ?? state.saved,
        toggle: action.saved?.toggle ?? state.toggle,
        quit: action.saved?.quit ?? state.quit,
        mask: action.mask ?? state.mask,
      };
    default:
      return state;
  }
}
