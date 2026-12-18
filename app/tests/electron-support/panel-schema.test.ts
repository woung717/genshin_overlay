// panel payload/sanitizer 순수 검증(전체 거부 원칙, 부분 patch 지원).
import { describe, expect, it } from 'vitest';
import { sanitizePanelActionPayload, sanitizePanelSettings } from '../../electron/support/panel-schema';

describe('sanitizePanelSettings', () => {
  it('유효 부분 patch → 클램프된 값 반환', () => {
    expect(sanitizePanelSettings({ opacity: 0.7 })).toEqual({ ok: true, patch: { opacity: 0.7 } });
    expect(sanitizePanelSettings({ markerSize: 1.4, hideCollected: true })).toEqual({ ok: true, patch: { markerSize: 1.4, hideCollected: true } });
    expect(sanitizePanelSettings({ opacity: 1 })).toEqual({ ok: true, patch: { opacity: 1 } });
    expect(sanitizePanelSettings({ opacity: 0.3 })).toEqual({ ok: true, patch: { opacity: 0.3 } });
  });

  it('NaN/문자열/음수/범위 위반은 전체 거부(부분 적용 없음)', () => {
    expect(sanitizePanelSettings({ opacity: NaN }).ok).toBe(false);
    expect(sanitizePanelSettings({ markerSize: -1 }).ok).toBe(false);
    expect(sanitizePanelSettings({ opacity: '0.7' }).ok).toBe(false);
    expect(sanitizePanelSettings({ markerSize: 5 }).ok).toBe(false);
    expect(sanitizePanelSettings({ opacity: 1.2 }).ok).toBe(false);
    expect(sanitizePanelSettings({ hideCollected: 1 }).ok).toBe(false);
    expect(sanitizePanelSettings({}).ok).toBe(false);
    expect(sanitizePanelSettings(null).ok).toBe(false);
  });
});

describe('sanitizePanelActionPayload', () => {
  it('filters:set — 정수 label_id/boolean required', () => {
    expect(sanitizePanelActionPayload('filters:set', { label_id: 1, enabled: true, with_children: true })).toEqual({ ok: true, action: 'filters:set', value: { label_id: 1, enabled: true, with_children: true } });
    expect(sanitizePanelActionPayload('filters:set', { label_id: NaN, enabled: true }).ok).toBe(false);
    expect(sanitizePanelActionPayload('filters:set', { label_id: 1.5, enabled: true }).ok).toBe(false);
    expect(sanitizePanelActionPayload('filters:set', { label_id: 1, enabled: 'yes' }).ok).toBe(false);
    expect(sanitizePanelActionPayload('filters:set', { label_id: 1, enabled: true, with_children: 'yes' }).ok).toBe(false);
  });

  it('filters:set_all_on/off — payload 없이 값 고정, filters:set_all은 boolean', () => {
    expect(sanitizePanelActionPayload('filters:set_all_on', {})).toEqual({ ok: true, action: 'filters:set_all_on', value: { value: true } });
    expect(sanitizePanelActionPayload('filters:set_all', { value: false })).toEqual({ ok: true, action: 'filters:set_all', value: { value: false } });
    expect(sanitizePanelActionPayload('filters:set_all', { value: 'x' }).ok).toBe(false);
  });

  it('panel:collapse/hide_collected — boolean value 필수(토글 무주입 금지)', () => {
    expect(sanitizePanelActionPayload('panel:collapse', { value: true })).toEqual({ ok: true, action: 'panel:collapse', value: { value: true } });
    expect(sanitizePanelActionPayload('panel:hide_collected', {}).ok).toBe(false);
  });

  it('panel:tab — markers|settings만', () => {
    expect(sanitizePanelActionPayload('panel:tab', { tab: 'settings' })).toEqual({ ok: true, action: 'panel:tab', value: { tab: 'settings' } });
    expect(sanitizePanelActionPayload('panel:tab', { tab: 'other' }).ok).toBe(false);
    expect(sanitizePanelActionPayload('panel:tab', {}).ok).toBe(false);
  });

  it('app:open_settings — payload 자유, 등록되지 않은 액션은 거부', () => {
    expect(sanitizePanelActionPayload('app:open_settings', {}).ok).toBe(true);
    expect(sanitizePanelActionPayload('nonsense', {}).ok).toBe(false);
  });
});
