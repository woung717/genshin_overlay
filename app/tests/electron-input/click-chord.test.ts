import {describe, expect, it} from 'vitest';
import {
  CHORD_ALT,
  CHORD_CTRL,
  CHORD_META,
  CHORD_SHIFT,
  DEFAULT_CLICK_CHORD,
  clickChordFromSetting,
  clickChordLabel,
  clickChordTokens,
  shortcutDisplayLabel,
  isAltOnlyChord,
  isMetaMinimapChord,
  isMinimapClickChord,
  matchesClickChord,
  parseClickChord,
} from '../../electron/input/click-chord';

describe('click chord', () => {
  it('parses the default Shift and aliases in any order', () => {
    expect(parseClickChord('Shift')).toEqual({ok: true, mask: DEFAULT_CLICK_CHORD, tokens: ['Shift']});
    expect(parseClickChord('Ctrl+Shift')).toEqual({ok: true, mask: 3, tokens: ['Ctrl', 'Shift']});
    expect(parseClickChord('shift+control')).toEqual({ok: true, mask: 3, tokens: ['Ctrl', 'Shift']});
    expect(parseClickChord('Control + Shift')).toEqual({ok: true, mask: 3, tokens: ['Ctrl', 'Shift']});
  });

  it('accepts Ctrl, Shift, Meta, and compound combinations', () => {
    expect(parseClickChord('Ctrl')).toMatchObject({ok: true, mask: CHORD_CTRL});
    expect(parseClickChord('Shift')).toMatchObject({ok: true, mask: CHORD_SHIFT});
    expect(parseClickChord('Win')).toMatchObject({ok: true, mask: CHORD_META});
    expect(parseClickChord('Cmd+Alt')).toMatchObject({ok: true, mask: CHORD_META | CHORD_ALT});
    expect(parseClickChord('Ctrl+Alt+Shift')).toMatchObject({ok: true, mask: CHORD_CTRL | CHORD_ALT | CHORD_SHIFT});
  });

  it('rejects empty, unknown, and Alt-only chords', () => {
    expect(parseClickChord('')).toMatchObject({ok: false});
    expect(parseClickChord('Ctrl+Hyper')).toMatchObject({ok: false});
    expect(parseClickChord('Alt')).toMatchObject({ok: false});
    expect(parseClickChord('Alt+Alt')).toMatchObject({ok: false});
  });

  it('matches only the configured modifiers, tolerating the game-cursor Alt extra', () => {
    const mask = CHORD_CTRL | CHORD_SHIFT;
    expect(matchesClickChord(CHORD_CTRL | CHORD_SHIFT, mask)).toBe(true);
    expect(matchesClickChord(CHORD_CTRL | CHORD_SHIFT | 16, mask)).toBe(true); // 물리 버튼 비트는 무시
    // 게임 내 마우스 커서를 띄우는 Alt는 여분으로 눌러도 일치한다.
    expect(matchesClickChord(CHORD_CTRL | CHORD_SHIFT | CHORD_ALT, mask)).toBe(true);
    expect(matchesClickChord(CHORD_CTRL | CHORD_SHIFT | CHORD_META, mask)).toBe(false);
    expect(matchesClickChord(CHORD_CTRL, mask)).toBe(false);
    expect(matchesClickChord(CHORD_ALT, mask)).toBe(false); // Alt 단독은 불일치
    expect(matchesClickChord(CHORD_ALT | CHORD_SHIFT, mask)).toBe(false);
    expect(matchesClickChord(0, mask)).toBe(false);
  });

  it('requires an exact match when the chord itself includes Alt', () => {
    const mask = CHORD_CTRL | CHORD_ALT;
    expect(matchesClickChord(CHORD_CTRL | CHORD_ALT, mask)).toBe(true);
    expect(matchesClickChord(CHORD_CTRL, mask)).toBe(false);
    expect(matchesClickChord(CHORD_CTRL | CHORD_ALT | CHORD_SHIFT, mask)).toBe(false);
  });

  it('formats platform labels and canonical storage tokens', () => {
    const mask = CHORD_CTRL | CHORD_META;
    expect(clickChordLabel(mask, 'win32')).toBe('Ctrl+Win');
    expect(clickChordLabel(mask, 'darwin')).toBe('Ctrl+Cmd');
    expect(clickChordTokens(mask)).toEqual(['Ctrl', 'Meta']);
  });

  it('formats CommandOrControl for the current platform without changing other tokens', () => {
    expect(shortcutDisplayLabel('CommandOrControl+Alt+O', 'darwin')).toBe('Command+Alt+O');
    expect(shortcutDisplayLabel('CommandOrControl+Alt+Shift+O', 'win32')).toBe('Control+Alt+Shift+O');
    expect(shortcutDisplayLabel('CmdOrCtrl+Shift+Q', 'darwin')).toBe('Command+Shift+Q');
    expect(shortcutDisplayLabel('Ctrl+Alt+O', 'darwin')).toBe('Ctrl+Alt+O');
  });

  it('repairs an invalid stored setting to the default', () => {
    expect(clickChordFromSetting('Alt')).toEqual({mask: DEFAULT_CLICK_CHORD, repaired: true});
    expect(clickChordFromSetting('Ctrl')).toEqual({mask: CHORD_CTRL, repaired: false});
  });

  it('detects the Alt-only state used for the minimap game cursor', () => {
    expect(isAltOnlyChord(CHORD_ALT)).toBe(true);
    expect(isAltOnlyChord(CHORD_ALT | 16)).toBe(true); // 물리 버튼 비트는 무시
    expect(isAltOnlyChord(CHORD_ALT | CHORD_CTRL)).toBe(false);
    expect(isAltOnlyChord(CHORD_ALT | CHORD_SHIFT)).toBe(false);
    expect(isAltOnlyChord(CHORD_ALT | CHORD_META)).toBe(false);
    expect(isAltOnlyChord(0)).toBe(false);
  });

  it('accepts Command/Windows-only for the minimap (macOS/Wine 기존 조작 호환)', () => {
    expect(isMetaMinimapChord(CHORD_META)).toBe(true);
    expect(isMetaMinimapChord(CHORD_META | CHORD_ALT)).toBe(true); // 게임 커서용 Alt 함께 허용
    expect(isMetaMinimapChord(CHORD_META | 16)).toBe(true); // 물리 버튼 비트는 무시
    expect(isMetaMinimapChord(CHORD_META | CHORD_CTRL)).toBe(false); // Ctrl/Shift 섞이면 불일치
    expect(isMetaMinimapChord(CHORD_META | CHORD_SHIFT)).toBe(false);
    expect(isMetaMinimapChord(0)).toBe(false);
  });

  it('minimap chord accepts the configured chord, Alt-only and Meta-only', () => {
    expect(isMinimapClickChord(3, 3)).toBe(true); // Ctrl+Shift
    expect(isMinimapClickChord(7, 3)).toBe(true); // Ctrl+Shift + 게임 커서용 Alt
    expect(isMinimapClickChord(CHORD_ALT, 3)).toBe(true);
    expect(isMinimapClickChord(CHORD_META, 3)).toBe(true);
    expect(isMinimapClickChord(CHORD_META | CHORD_ALT, 3)).toBe(true);
    expect(isMinimapClickChord(0, 3)).toBe(false);
    expect(isMinimapClickChord(1, 3)).toBe(false); // Ctrl 단독
    expect(isMinimapClickChord(2, 3)).toBe(false); // Shift 단독
    expect(isMinimapClickChord(CHORD_ALT | CHORD_CTRL, 3)).toBe(false); // Alt+Ctrl 불일치
    expect(isMinimapClickChord(3 | 8, 3)).toBe(false); // Meta 여분 불일치
  });
});
