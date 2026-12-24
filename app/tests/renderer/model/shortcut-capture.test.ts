// 단축키 설정 모달의 키 입력 → accelerator 변환 테스트.
import { describe, expect, it } from 'vitest';
import { acceleratorFromKeyInput, shortcutModifierLabel } from '../../../src/control/model/shortcutCapture';

const input = (key: string, patch: Partial<{ code: string; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }> = {}) => ({
  key, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...patch,
});

describe('acceleratorFromKeyInput', () => {
  it('builds platform-appropriate accelerator strings', () => {
    expect(acceleratorFromKeyInput(input('o', { metaKey: true, altKey: true }), 'darwin')).toEqual({ ok: true, accelerator: 'Command+Alt+O' });
    expect(acceleratorFromKeyInput(input('o', { metaKey: true, altKey: true }), 'win32')).toEqual({ ok: true, accelerator: 'Super+Alt+O' });
    expect(acceleratorFromKeyInput(input('o', { ctrlKey: true, altKey: true }), 'win32')).toEqual({ ok: true, accelerator: 'Ctrl+Alt+O' });
    expect(acceleratorFromKeyInput(input('ArrowUp', { ctrlKey: true, shiftKey: true }), 'darwin')).toEqual({ ok: true, accelerator: 'Ctrl+Shift+Up' });
    expect(acceleratorFromKeyInput(input(' ', { altKey: true }), 'win32')).toEqual({ ok: true, accelerator: 'Alt+Space' });
    expect(acceleratorFromKeyInput(input('F5', { ctrlKey: true }), 'darwin')).toEqual({ ok: true, accelerator: 'Ctrl+F5' });
    expect(acceleratorFromKeyInput(input('ø', { code: 'KeyO', metaKey: true, altKey: true }), 'darwin')).toEqual({ ok: true, accelerator: 'Command+Alt+O' });
    expect(shortcutModifierLabel(input('', { metaKey: true, altKey: true }), 'darwin')).toBe('Command+Alt');
    expect(shortcutModifierLabel(input('', { ctrlKey: true, shiftKey: true }), 'win32')).toBe('Ctrl+Shift');
  });

  it('ignores modifier-only keys and rejects missing modifiers or unsupported keys', () => {
    expect(acceleratorFromKeyInput(input('Control', { ctrlKey: true }), 'win32')).toEqual({ ok: false, reason: null });
    const missing = acceleratorFromKeyInput(input('o'), 'win32');
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.reason).toContain('함께 눌러');
    const unsupported = acceleratorFromKeyInput(input('Escape', { ctrlKey: true }), 'win32');
    expect(unsupported.ok).toBe(false);
    if (!unsupported.ok) expect(unsupported.reason).toContain('사용할 수 없습니다');
  });
});
