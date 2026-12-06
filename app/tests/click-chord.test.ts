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
  isAltOnlyChord,
  matchesClickChord,
  parseClickChord,
} from '../electron/click-chord';

describe('click chord', () => {
  it('parses the default Ctrl+Shift and aliases in any order', () => {
    expect(parseClickChord('Ctrl+Shift')).toEqual({ok: true, mask: DEFAULT_CLICK_CHORD, tokens: ['Ctrl', 'Shift']});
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
});
