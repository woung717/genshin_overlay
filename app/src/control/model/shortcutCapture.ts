// 단축키 설정 모달에서 키 입력을 Electron accelerator 문자열로 변환한다.
export interface ShortcutKeyInput {
  key: string;
  code?: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

export type ShortcutCaptureResult =
  | { ok: true; accelerator: string }
  | { ok: false; reason: string | null };

const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'OS']);
const KEY_ALIASES: Record<string, string> = {
  ' ': 'Space',
  Spacebar: 'Space',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Enter: 'Enter',
  Tab: 'Tab',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
};

const CODE_ALIASES: Record<string, string> = {
  Space: 'Space',
  Enter: 'Enter',
  NumpadEnter: 'Enter',
  Tab: 'Tab',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
};

function normalizeShortcutKey(key: string, code?: string): string | null {
  // macOS Option 조합처럼 event.key가 다른 문자로 바뀌어도 물리 키(code)를 우선 사용한다.
  if (code) {
    const letter = /^Key([A-Z])$/.exec(code);
    if (letter) return letter[1];
    const digit = /^Digit([0-9])$/.exec(code);
    if (digit) return digit[1];
    if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
    if (CODE_ALIASES[code]) return CODE_ALIASES[code];
  }
  if (KEY_ALIASES[key]) return KEY_ALIASES[key];
  if (key.length === 1) {
    if (/^[a-z]$/i.test(key)) return key.toUpperCase();
    if (/^[0-9]$/.test(key)) return key;
    return null;
  }
  if (/^F([1-9]|1[0-9]|2[0-4])$/i.test(key)) return key.toUpperCase();
  return null;
}

/** 현재 눌린 수식 키를 표시/저장용 순서로 만든다. */
export function shortcutModifierLabel(input: Pick<ShortcutKeyInput, 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>, platform: NodeJS.Platform): string {
  const modifiers: string[] = [];
  if (input.metaKey) modifiers.push(platform === 'darwin' ? 'Command' : 'Super');
  if (input.ctrlKey) modifiers.push('Ctrl');
  if (input.altKey) modifiers.push('Alt');
  if (input.shiftKey) modifiers.push('Shift');
  return modifiers.join('+');
}

/** 키 입력에서 modifier+key 조합을 만든다. modifier만 누른 상태는 null reason으로 무시한다. */
export function acceleratorFromKeyInput(input: ShortcutKeyInput, platform: NodeJS.Platform): ShortcutCaptureResult {
  if (MODIFIER_KEYS.has(input.key)) return { ok: false, reason: null };
  const modifiers = shortcutModifierLabel(input, platform);
  if (!modifiers) {
    return { ok: false, reason: 'Ctrl/Alt/Shift/Command 중 하나를 함께 눌러야 합니다.' };
  }
  const key = normalizeShortcutKey(input.key, input.code);
  if (!key) return { ok: false, reason: '이 키는 단축키로 사용할 수 없습니다.' };
  return { ok: true, accelerator: `${modifiers}+${key}` };
}
