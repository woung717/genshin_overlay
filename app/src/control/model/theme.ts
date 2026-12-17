// 설정(control) 창 공통 색상·스타일 토큰. 하드코딩된 색을 한 곳에서 관리한다.
import type { CSSProperties } from 'react';

const PALETTE = {
  bg: '#f4f6f5',
  surface: '#ffffff',
  surfaceAlt: '#f1f4f2',
  surfaceSoft: '#eef5f1',
  surfaceLog: '#eef2f0',
  text: '#182420',
  textSecondary: '#33433c',
  textMuted: '#5b6b63',
  textOnBrand: '#ffffff',
  textLight: '#f2f7f4',
  textPale: '#bfe9d7',
  brand: '#0e7a5f',
  brandDark: '#0b7a55',
  brandDeep: '#0b5d43',
  brandSoft: '#e8f3ee',
  brandSoftLine: '#bcd8cb',
  brandLine: 'rgba(14,122,95,0.45)',
  line: '#dde3df',
  lineInput: '#c9d2cc',
  lineControl: '#c4cfc9',
  lineTip: '#b9c6c0',
  danger: '#b42318',
  dangerLine: 'rgba(180,35,24,0.4)',
  warning: '#b54708',
  warningDark: '#92400e',
  warningText: '#92580a',
  warningBg: '#fff6e5',
  warningLine: 'rgba(181,71,8,0.35)',
  warningLineStrong: 'rgba(181,71,8,0.45)',
  debugBg: '#fffaf0',
  debugLine: '#e0b96f',
  debugText: '#7a5b12',
  successLine: 'rgba(125,238,192,0.45)',
  shadow: '0 10px 28px rgba(24,36,32,0.28)',
  helpShadow: 'rgba(24,36,32,.18)',
  closeLine: 'rgba(255,255,255,0.18)',
  previewBg: '#080c11',
} as const;

export const colors = {
  bg: PALETTE.bg,
  surface: PALETTE.surface,
  surfaceAlt: PALETTE.surfaceAlt,
  surfaceSoft: PALETTE.surfaceSoft,
  surfaceLog: PALETTE.surfaceLog,
  text: PALETTE.text,
  textSecondary: PALETTE.textSecondary,
  textMuted: PALETTE.textMuted,
  textOnBrand: PALETTE.textOnBrand,
  textLight: PALETTE.textLight,
  textPale: PALETTE.textPale,
  brand: PALETTE.brand,
  brandDark: PALETTE.brandDark,
  brandDeep: PALETTE.brandDeep,
  brandSoft: PALETTE.brandSoft,
  brandSoftBorder: PALETTE.brandSoftLine,
  brandBorder: PALETTE.brandLine,
  border: PALETTE.line,
  borderInput: PALETTE.lineInput,
  borderControl: PALETTE.lineControl,
  borderTip: PALETTE.lineTip,
  danger: PALETTE.danger,
  dangerBorder: PALETTE.dangerLine,
  warning: PALETTE.warning,
  warningDark: PALETTE.warningDark,
  warningText: PALETTE.warningText,
  warningBg: PALETTE.warningBg,
  warningBorder: PALETTE.warningLine,
  warningBorderStrong: PALETTE.warningLineStrong,
  debugBg: PALETTE.debugBg,
  debugBorder: PALETTE.debugLine,
  debugText: PALETTE.debugText,
  successBorder: PALETTE.successLine,
  shadow: PALETTE.shadow,
  helpShadow: PALETTE.helpShadow,
  closeBorder: PALETTE.closeLine,
  previewBg: PALETTE.previewBg,
} as const;

export const pageTitleStyle: CSSProperties = { fontSize: 20, margin: '0 0 4px' };
export const pageHintStyle: CSSProperties = { fontSize: 12, color: colors.textMuted, margin: '0 0 16px' };
export const actionButtonStyle: CSSProperties = { background: colors.brand, color: colors.textOnBrand, border: `1px solid ${colors.brandDark}`, padding: '6px 12px', borderRadius: 8, cursor: 'pointer', fontSize: 12 };
export const textInputStyle: CSSProperties = { padding: 6, borderRadius: 6, border: `1px solid ${colors.borderInput}`, background: colors.surface, color: colors.text, fontSize: 12 };
export const sectionStyle: CSSProperties = { padding: 18, border: `1px solid ${colors.border}`, borderRadius: 12, background: colors.surface, marginBottom: 20 };
export const compactButtonStyle: CSSProperties = { cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: colors.brand, color: colors.textOnBrand, border: `1px solid ${colors.brandBorder}` };
export const compactDangerButtonStyle: CSSProperties = { cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: colors.danger, color: colors.textOnBrand, border: `1px solid ${colors.dangerBorder}`, fontSize: 12 };
export const compactWarningButtonStyle: CSSProperties = { cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: colors.warningBg, color: colors.warningText, border: `1px solid ${colors.warningBorder}`, fontSize: 12 };
export const compactToggleButtonStyle: CSSProperties = { cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: colors.warningDark, color: colors.textOnBrand, border: `1px solid ${colors.warning}` };
export const checkboxLabelStyle: CSSProperties = { display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 };

export const helpTipCss = `.help-tip{position:relative;display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;margin-left:6px;border-radius:50%;border:1px solid ${colors.borderTip};background:${colors.surfaceSoft};color:${colors.brandDark};font-size:11px;font-weight:700;cursor:help;vertical-align:middle;flex-shrink:0}.help-tip::after{content:attr(data-tip);position:absolute;bottom:calc(100% + 8px);left:50%;transform:translateX(-50%);width:max-content;max-width:280px;padding:8px 10px;border-radius:8px;background:${colors.text};color:${colors.textLight};font-size:12px;font-weight:400;line-height:1.5;white-space:normal;opacity:0;pointer-events:none;transition:opacity .15s ease;z-index:60;box-shadow:0 8px 24px ${colors.helpShadow}}.help-tip:hover::after,.help-tip:focus-visible::after{opacity:1}.help-tip:focus-visible{outline:2px solid ${colors.brandDark};outline-offset:2px}`;
