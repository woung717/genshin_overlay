// i18n.ko 직접 테스트: 모든 번역 문자열이 비어 있지 않고 placeholder가 유효한지 검증.
import { describe, expect, it } from 'vitest';
import { ko } from '../../../src/i18n.ko';

function collectStrings(value: unknown, path: string, out: Array<{ path: string; text: string }>): void {
  if (typeof value === 'string') { out.push({ path, text: value }); return; }
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    collectStrings(child, path ? `${path}.${key}` : key, out);
  }
}

describe('ko i18n strings', () => {
  it('has non-empty strings for every key and only known placeholders', () => {
    const entries: Array<{ path: string; text: string }> = [];
    collectStrings(ko, '', entries);
    expect(entries.length).toBeGreaterThan(60);
    const allowed = new Set(['chord', 'collected', 'total']);
    for (const entry of entries) {
      expect(entry.text.trim().length, entry.path).toBeGreaterThan(0);
      for (const match of entry.text.matchAll(/\{(\w+)\}/g)) {
        expect(allowed.has(match[1]), `${entry.path}: ${match[0]}`).toBe(true);
      }
    }
  });

  it('keeps placeholder tokens and key UI wording intact', () => {
    expect(ko.panel.inputHint).toContain('{chord}');
    expect(ko.panel.counts).toContain('{collected}');
    expect(ko.panel.counts).toContain('{total}');
    expect(ko.panel.inputHint.replace('{chord}', 'Shift')).toContain('Shift');
    expect(ko.settings.clickChord).toContain('마커');
    expect(ko.status.accountUnknown).toContain('HoYoLAB');
    expect(ko.errors.unknownProgressSchema).toContain('progress.json');
  });
});
