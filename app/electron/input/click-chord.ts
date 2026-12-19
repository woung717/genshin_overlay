// 오버레이 클릭 조합키(수식 키) 순수 로직.
//
// 네이티브 수식 키 모니터의 상태 비트와 같은 인코딩을 쓴다:
//   1=Control, 2=Shift, 4=Alt, 8=Meta(Windows 키/Command).
// 클릭 수신 정책은 설정 조합키와 일치할 때만 켠다. Alt 단독은 게임 마우스
// 포인터와 충돌해 설정 조합키로 거부되지만 Meta(Windows/Command) 단독은 유효하다.
// 조합키에 Alt가 없으면 여분의 Alt는 허용하지만, 그 외 여분의 수식 키 혼입은 금지한다.
// 미니맵에서는 Alt 단독과 Meta 단독(Alt 동반 가능)을 추가로 허용한다.

export const CHORD_CTRL = 1;
export const CHORD_SHIFT = 2;
export const CHORD_ALT = 4;
export const CHORD_META = 8;

export const DEFAULT_CLICK_CHORD = CHORD_SHIFT;
export const DEFAULT_CLICK_CHORD_TEXT = 'Shift';

/** 저장/표시에 쓰는 고정 순서 토큰. */
const TOKENS = [
  { bit: CHORD_CTRL, token: 'Ctrl', aliases: ['ctrl', 'control'] },
  { bit: CHORD_SHIFT, token: 'Shift', aliases: ['shift'] },
  { bit: CHORD_ALT, token: 'Alt', aliases: ['alt', 'option'] },
  { bit: CHORD_META, token: 'Meta', aliases: ['meta', 'win', 'windows', 'super', 'cmd', 'command'] },
] as const;

export interface ParsedClickChord {
  ok: true;
  mask: number;
  /** 예: ['Ctrl', 'Shift'] */
  tokens: string[];
}

export interface InvalidClickChord {
  ok: false;
  reason: string;
}

/** 사용자가 입력/선택한 조합키 문자열을 상태 비트로 변환한다. */
export function parseClickChord(value: unknown): ParsedClickChord | InvalidClickChord {
  if (typeof value !== 'string' || !value.trim()) {
    return { ok: false, reason: '클릭 조합키가 비어 있습니다.' };
  }
  const parts = value.split('+').map((part) => part.trim().toLowerCase()).filter(Boolean);
  if (parts.length === 0) return { ok: false, reason: '클릭 조합키가 비어 있습니다.' };

  let mask = 0;
  for (const part of parts) {
    const entry = TOKENS.find((item) => (item.aliases as readonly string[]).includes(part));
    if (!entry) return { ok: false, reason: `알 수 없는 조합키: ${part}` };
    mask |= entry.bit;
  }
  if (mask === 0) return { ok: false, reason: '클릭 조합키가 비어 있습니다.' };
  if (mask === CHORD_ALT) {
    return { ok: false, reason: 'Alt 단독은 게임 마우스 포인터와 충돌하므로 Ctrl/Shift/Windows 중 하나를 포함해야 합니다.' };
  }
  return { ok: true, mask, tokens: clickChordTokens(mask) };
}

/** 저장용 정규 문자열(플랫폼 독립). */
export function clickChordTokens(mask: number): string[] {
  return TOKENS.filter((entry) => (mask & entry.bit) !== 0).map((entry) => entry.token);
}

/** 설정 창/오버레이에 보여 줄 이름. Windows 키는 Win, macOS Command는 Cmd로 표시한다. */
export function clickChordLabel(mask: number, platform: NodeJS.Platform = process.platform): string {
  return TOKENS
    .filter((entry) => (mask & entry.bit) !== 0)
    .map((entry) => {
      if (entry.bit === CHORD_META) return platform === 'darwin' ? 'Cmd' : 'Win';
      if (entry.bit === CHORD_CTRL) return 'Ctrl';
      return entry.token;
    })
    .join('+');
}

/** 전역 단축키 표시용: CommandOrControl/CmdOrCtrl은 macOS에서 Command, 그 외에는 Control로 보여 준다. */
export function shortcutDisplayLabel(value: string, platform: NodeJS.Platform = process.platform): string {
  return value.replace(/CommandOrControl|CmdOrCtrl/gi, platform === 'darwin' ? 'Command' : 'Control');
}

/** 미니맵 전용 단축 상태: Alt 단독.
 *  미니맵은 게임 마우스 커서를 띄우는 Alt를 눌러야 클릭 위치를 볼 수 있고, 월드 뷰의
 *  미니맵 영역은 Alt+클릭에 게임 반응이 없어 조합키 없이 Alt만으로 토글하게 한다. */
export function isAltOnlyChord(state: number): boolean {
  return (state & 15) === CHORD_ALT;
}

/** 미니맵 전용 단축 상태: Command/Windows 키 단독(게임 커서용 Alt는 함께 허용).
 *  macOS/Wine 환경의 기존 미니맵 조작(⌘+클릭) 호환용으로 큰 지도·패널에는 쓰지 않는다. */
export function isMetaMinimapChord(state: number): boolean {
  return (state & (CHORD_CTRL | CHORD_SHIFT)) === 0 && (state & CHORD_META) !== 0;
}

/** 미니맵 입력 모드의 조합키 판정: 설정 조합키 또는 Alt/Command(Win) 단독. */
export function isMinimapClickChord(state: number, chordMask: number): boolean {
  return matchesClickChord(state, chordMask) || isAltOnlyChord(state) || isMetaMinimapChord(state);
}

/** 다른 수식 키가 섞이지 않은 조합인지(모니터 상태 비트 기준).
 *
 *  Alt는 게임 내 마우스 커서를 띄우는 키라 미니맵 마커를 클릭할 때 필수로 함께
 *  눌리는 경우가 있다. 그래서 조합키 자체에 Alt가 없다면 Alt는 '여분 키'로 허용하고,
 *  Alt를 조합키로 직접 선택한 경우에는 정확히 일치해야 한다(우발적 Alt 클릭 방지).
 *  Alt 단독은 어떤 조합키와도 일치하지 않는다(게임 UI 클릭 보호). */
export function matchesClickChord(state: number, mask: number): boolean {
  if (mask <= 0) return false;
  if ((mask & CHORD_ALT) !== 0) return (state & 15) === mask;
  return (state & ~CHORD_ALT & 15) === mask;
}

/** 설정/저장값을 안전하게 해석한다. 잘못된 값은 기본값으로 복구한다. */
export function clickChordFromSetting(value: unknown): { mask: number; repaired: boolean } {
  const parsed = parseClickChord(value);
  if (parsed.ok) return { mask: parsed.mask, repaired: false };
  return { mask: DEFAULT_CLICK_CHORD, repaired: true };
}
