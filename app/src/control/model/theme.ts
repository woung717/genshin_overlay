// 설정(control) 창 공통 색상·스타일 토큰. 하드코딩된 색을 한 곳에서 관리한다.
import type { CSSProperties } from 'react';

const PALETTE = {
  bg: '#f4f6f3',
  surface: '#ffffff',
  surfaceAlt: '#f7f9f7',
  surfaceSoft: '#eaf3ee',
  surfaceLog: '#f3f6f3',
  text: '#15211b',
  textSecondary: '#3b4a42',
  textMuted: '#5d6c64',
  textOnBrand: '#ffffff',
  textLight: '#f3f8f5',
  textPale: '#c9ecdd',
  brand: '#0e7a5f',
  brandDark: '#0b654f',
  brandDeep: '#0a5441',
  brandSoft: '#e8f3ed',
  brandSoftLine: '#c5ded2',
  brandLine: 'rgba(14,122,95,0.42)',
  line: '#e1e7e2',
  lineInput: '#d3dcd6',
  lineControl: '#ccd6cf',
  danger: '#b42318',
  info: '#1d5fa8',
  dangerSoft: '#fdf2f0',
  dangerLine: 'rgba(180,35,24,0.32)',
  warning: '#b54708',
  warningDark: '#92400e',
  warningText: '#8a5308',
  warningBg: '#fff8ea',
  warningLine: 'rgba(181,71,8,0.28)',
  warningLineStrong: 'rgba(181,71,8,0.4)',
  debugBg: '#fffaef',
  debugLine: '#ead7ae',
  debugText: '#7a5b12',
  successLine: 'rgba(14,122,95,0.3)',
  shadow: '0 12px 32px rgba(21,33,27,0.14)',
  helpShadow: 'rgba(21,33,27,0.16)',
  closeLine: 'rgba(21,33,27,0.14)',
  previewBg: '#0c1412',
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
  borderTip: PALETTE.lineControl,
  danger: PALETTE.danger,
  info: PALETTE.info,
  dangerSoft: PALETTE.dangerSoft,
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

export const pageTitleStyle: CSSProperties = { fontSize: 22, fontWeight: 700, letterSpacing: '-0.02em', margin: 0 };
export const pageHintStyle: CSSProperties = { fontSize: 12.5, color: colors.textMuted, margin: '4px 0 0' };
export const actionButtonStyle: CSSProperties = { background: colors.brand, color: colors.textOnBrand, border: `1px solid ${colors.brandDark}`, padding: '6px 12px', borderRadius: 8, cursor: 'pointer', fontSize: 12 };
export const textInputStyle: CSSProperties = { padding: '6px 9px', borderRadius: 8, border: `1px solid ${colors.borderInput}`, background: colors.surface, color: colors.text, fontSize: 12.5 };
export const sectionStyle: CSSProperties = { padding: 18, border: `1px solid ${colors.border}`, borderRadius: 14, background: colors.surface, marginBottom: 14 };
export const compactButtonStyle: CSSProperties = { cursor: 'pointer', padding: '5px 10px', borderRadius: 8, background: colors.brand, color: colors.textOnBrand, border: `1px solid ${colors.brandDark}` };
export const compactDangerButtonStyle: CSSProperties = { cursor: 'pointer', padding: '5px 10px', borderRadius: 8, background: colors.surface, color: colors.danger, border: `1px solid ${colors.dangerBorder}`, fontSize: 12 };
export const compactWarningButtonStyle: CSSProperties = { cursor: 'pointer', padding: '5px 10px', borderRadius: 8, background: colors.warningBg, color: colors.warningText, border: `1px solid ${colors.warningBorder}`, fontSize: 12 };
export const compactToggleButtonStyle: CSSProperties = { cursor: 'pointer', padding: '5px 10px', borderRadius: 8, background: colors.warningDark, color: colors.textOnBrand, border: `1px solid ${colors.warning}` };
export const checkboxLabelStyle: CSSProperties = { display: 'flex', gap: 8, alignItems: 'center', fontSize: 12.5 };

export const helpTipCss = `
.help-tip{position:relative;display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;margin-left:6px;border-radius:50%;border:1px solid ${colors.borderTip};background:transparent;color:${colors.textMuted};font-size:10px;font-weight:700;line-height:1;cursor:help;vertical-align:middle;flex-shrink:0;transition:border-color .12s,color .12s,background .12s}
.help-tip:hover,.help-tip:focus-visible{border-color:${colors.brandBorder};background:${colors.brandSoft};color:${colors.brandDeep}}
.help-tip::after{content:attr(data-tip);position:absolute;bottom:calc(100% + 8px);left:50%;transform:translateX(-50%) translateY(2px);width:max-content;max-width:260px;padding:7px 9px;border-radius:8px;background:${colors.text};color:${colors.textLight};font-size:12px;font-weight:400;line-height:1.5;letter-spacing:0;white-space:normal;text-align:left;opacity:0;pointer-events:none;transition:opacity .14s ease,transform .14s ease;z-index:60;box-shadow:0 8px 24px ${colors.helpShadow}}
.help-tip:hover::after,.help-tip:focus-visible::after{opacity:1;transform:translateX(-50%) translateY(0)}
.page-title .help-tip::after,.card-title .help-tip::after{top:calc(100% + 8px);bottom:auto;transform:translateX(-50%) translateY(-2px)}
.page-title .help-tip:hover::after,.page-title .help-tip:focus-visible::after,.card-title .help-tip:hover::after,.card-title .help-tip:focus-visible::after{transform:translateX(-50%) translateY(0)}
.help-tip:focus-visible{outline:2px solid ${colors.brandDark};outline-offset:2px}
`;

export const controlCss = `
html,body{margin:0;background:${colors.bg}}
html{scrollbar-width:thin;scrollbar-color:#c9d4cd transparent}
body::-webkit-scrollbar{width:10px}
body::-webkit-scrollbar-thumb{background:#c9d4cd;border-radius:8px;border:3px solid transparent;background-clip:content-box}
.control-app{--c-bg:${colors.bg};--c-surface:${colors.surface};--c-surface-alt:${colors.surfaceAlt};--c-surface-soft:${colors.surfaceSoft};--c-text:${colors.text};--c-text-2:${colors.textSecondary};--c-muted:${colors.textMuted};--c-brand:${colors.brand};--c-brand-dark:${colors.brandDark};--c-brand-deep:${colors.brandDeep};--c-brand-soft:${colors.brandSoft};--c-border:${colors.border};--c-border-strong:${colors.borderControl};--c-danger:${colors.danger};--c-danger-soft:${colors.dangerSoft};--c-warning:${colors.warning};--c-warning-text:${colors.warningText};display:flex;min-height:100vh;background:var(--c-bg);color:var(--c-text);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Apple SD Gothic Neo","Noto Sans KR",sans-serif;font-size:13px;line-height:1.5;-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility}
.control-app *,.control-app *::before,.control-app *::after{box-sizing:border-box}
.control-app ::selection{background:rgba(14,122,95,.18)}
.control-app button,.control-app input,.control-app select{font:inherit}
.control-app input,.control-app select{color:var(--c-text)}
.control-app button:focus-visible,.control-app input:focus-visible,.control-app select:focus-visible,.control-app summary:focus-visible{outline:2px solid var(--c-brand-dark);outline-offset:2px}
.sidebar{width:188px;flex:0 0 188px;height:100vh;position:sticky;top:0;display:flex;flex-direction:column;padding:20px 12px 14px;background:var(--c-surface);border-right:1px solid var(--c-border)}
.brand{display:flex;align-items:center;gap:10px;padding:0 6px;margin-bottom:22px}
.brand-mark{display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;border-radius:10px;background:var(--c-brand);color:#fff;flex:none}
.brand-copy{min-width:0}
.brand-name{margin:0;font-size:14.5px;font-weight:750;letter-spacing:-.015em;line-height:1.25;white-space:nowrap}
.brand-version{display:block;margin-top:2px;font-size:11px;color:var(--c-muted);font-variant-numeric:tabular-nums}
.nav{flex:1;display:flex;flex-direction:column;gap:2px;min-height:0}
.nav-item{display:flex;align-items:center;gap:8px;width:100%;height:36px;padding:0 10px;border:0;border-radius:9px;background:transparent;color:var(--c-text-2);font-size:13px;font-weight:500;text-align:left;cursor:pointer;transition:background .12s ease,color .12s ease}
.nav-item svg{flex:none;opacity:.85}
.nav-item:hover{background:var(--c-surface-alt);color:var(--c-text)}
.nav-item.is-active{background:var(--c-brand-soft);color:var(--c-brand-deep);font-weight:650}
.nav-spacer{flex:1;min-height:16px}
.nav-divider{height:1px;margin:6px 10px 8px;background:var(--c-border)}
.quit-btn{display:flex;align-items:center;justify-content:center;gap:7px;width:100%;height:34px;margin-top:10px;border:0;border-radius:9px;background:transparent;color:var(--c-muted);font-size:12px;font-weight:500;cursor:pointer;transition:background .12s ease,color .12s ease}
.quit-btn:hover{background:var(--c-danger-soft);color:var(--c-danger)}
.main{position:relative;flex:1;min-width:0;padding:28px 28px 44px}
.top-actions{position:absolute;top:20px;right:24px;z-index:5;display:flex;align-items:center;gap:8px;max-width:calc(100% - 48px)}
.top-action-error{font-size:11.5px;line-height:1.4;color:var(--c-danger);text-align:right;overflow-wrap:anywhere}
.page{max-width:760px}
.page-header{margin-bottom:18px}
.page-title{display:flex;align-items:center;margin:0;font-size:22px;font-weight:700;letter-spacing:-.02em;line-height:1.3}
.card{padding:18px;margin-bottom:14px;border:1px solid var(--c-border);border-radius:14px;background:var(--c-surface)}
.card.is-highlighted{border-color:var(--c-brand);box-shadow:0 0 0 1px var(--c-brand),0 4px 14px rgba(14,122,95,.12)}
.card-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:12px}
.card-heading{flex:1 1 220px;min-width:0}
.card-title{display:flex;align-items:center;margin:0;font-size:14.5px;font-weight:650;letter-spacing:-.01em;line-height:1.4}
.subheading{margin:0;font-size:13px;font-weight:650}
.section-heading{display:flex;align-items:center;margin:22px 0 10px;font-size:13.5px;font-weight:650}
.row{display:flex;align-items:center;gap:8px}
.row-wrap{flex-wrap:wrap}
.row-between{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.grow{flex:1;min-width:0}
.stack-sm{display:flex;flex-direction:column;gap:8px}
.stack-md{display:flex;flex-direction:column;gap:12px}
.divider{height:1px;margin:14px 0;background:var(--c-border)}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:34px;padding:0 12px;border:1px solid transparent;border-radius:8px;background:transparent;color:var(--c-text);font-size:12.5px;font-weight:600;line-height:1;white-space:nowrap;cursor:pointer;transition:background .12s ease,border-color .12s ease,color .12s ease,opacity .12s ease}
.btn:active:not(:disabled){transform:translateY(.5px)}
.btn:disabled{opacity:.42;cursor:default}
.btn-primary{background:var(--c-brand);border-color:var(--c-brand-dark);color:#fff}
.btn-primary:hover:not(:disabled){background:var(--c-brand-dark)}
.btn-secondary{background:var(--c-surface);border-color:var(--c-border-strong);color:var(--c-text)}
.btn-secondary:hover:not(:disabled){background:var(--c-surface-alt);border-color:#b9c6be}
.btn-ghost{background:transparent;border-color:transparent;color:var(--c-text-2)}
.btn-ghost:hover:not(:disabled){background:var(--c-surface-alt);color:var(--c-text)}
.btn-danger{background:transparent;border-color:var(--c-danger-soft);color:var(--c-danger)}
.btn-danger:hover:not(:disabled){background:var(--c-danger-soft);border-color:${colors.dangerBorder}}
.btn-sm{height:30px;padding:0 10px;font-size:12px;border-radius:7px}
.btn-block{width:100%}
.input,.select{height:34px;min-width:0;padding:0 10px;border:1px solid var(--c-border-strong);border-radius:8px;background:var(--c-surface);font-size:12.5px;transition:border-color .12s ease,box-shadow .12s ease}
.input::placeholder{color:#8a9890}
.input:hover,.select:hover{border-color:#b7c4bc}
.input:focus,.select:focus{outline:none;border-color:var(--c-brand);box-shadow:0 0 0 3px rgba(14,122,95,.12)}
.select{padding-right:26px}
.field{display:flex;flex-direction:column;gap:5px;min-width:0}
.field-label{font-size:12px;font-weight:600;color:var(--c-text-2)}
.field-row{display:grid;grid-template-columns:122px minmax(0,1fr);align-items:center;gap:10px}
.field-row > span{font-size:12px;font-weight:600;color:var(--c-text-2)}
.check{display:inline-flex;align-items:center;gap:8px;min-height:24px;font-size:12.5px;color:var(--c-text-2);cursor:pointer}
.check input,.label-check input,.tree-check{width:15px;height:15px;margin:0;flex:none;accent-color:var(--c-brand);cursor:pointer}
.check-main{font-size:13px;font-weight:600;color:var(--c-text)}
.option-group{display:flex;flex-direction:column;gap:10px;margin-top:12px;padding:14px;border-radius:10px;background:var(--c-surface-alt)}
.option-group .check{min-height:22px}
.option-row{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.status-line{margin-top:10px;font-size:12px;line-height:1.5;color:var(--c-brand-dark)}
.status-line:empty{display:none}
.status-ok{color:var(--c-brand-dark)}
.status-error{color:var(--c-danger)}
.status-warn{color:var(--c-warning-text)}
.status-muted{color:var(--c-muted)}
.status-strip{display:flex;flex-wrap:wrap;align-items:center;gap:5px 14px;margin-top:12px;font-size:12px;line-height:1.5;color:var(--c-muted)}
.status-item{display:inline-flex;align-items:center;gap:6px}
.status-dot{display:inline-block;width:6px;height:6px;border-radius:50%;background:var(--c-brand);flex:none}
.status-dot.is-danger{background:var(--c-danger)}
.status-dot.is-warn{background:${colors.warning}}
.micro{font-size:11.5px;line-height:1.5;color:var(--c-muted)}
.muted{color:var(--c-muted)}
.pill{display:inline-flex;align-items:center;gap:4px;height:22px;padding:0 8px;border-radius:999px;font-size:11px;font-weight:600;white-space:nowrap}
.pill-ok{background:var(--c-brand-soft);color:var(--c-brand-deep)}
.pill-warn{background:${colors.warningBg};color:var(--c-warning-text)}
.pill-muted{background:var(--c-surface-alt);color:var(--c-muted)}
.pill-danger{background:var(--c-danger-soft);color:var(--c-danger)}
.notice{padding:9px 11px;border-radius:8px;font-size:12px;line-height:1.5}
.notice + .notice{margin-top:6px}
.notice-warn{background:${colors.warningBg};color:var(--c-warning-text)}
.notice-danger{background:var(--c-danger-soft);color:var(--c-danger)}
.notice-info{background:var(--c-surface-alt);color:var(--c-text-2)}
.details{margin-top:14px;font-size:12px;color:var(--c-muted)}
.details > summary{display:inline-flex;align-items:center;gap:5px;list-style:none;cursor:pointer;font-size:11.5px;font-weight:600;color:var(--c-muted);user-select:none}
.details > summary::-webkit-details-marker{display:none}
.details > summary::before{content:"";width:5px;height:5px;border-right:1.5px solid currentColor;border-bottom:1.5px solid currentColor;transform:rotate(-45deg);transition:transform .12s ease;margin-right:2px}
.details[open] > summary::before{transform:rotate(45deg)}
.details > summary:hover{color:var(--c-text-2)}
.details-body{margin-top:10px;padding-top:10px;border-top:1px solid var(--c-border);font-size:12px;color:var(--c-text-2)}
.empty{margin:8px 0 0;padding:14px;border-radius:10px;background:var(--c-surface-alt);font-size:12px;color:var(--c-muted)}
.empty-warn{background:${colors.warningBg};color:var(--c-warning-text)}
.value-badge{display:inline-flex;align-items:center;height:22px;padding:0 7px;border-radius:6px;background:var(--c-surface-soft);color:var(--c-brand-deep);font-size:11.5px;font-weight:650;font-variant-numeric:tabular-nums;white-space:nowrap}
.range{flex:1;min-width:0;height:18px;accent-color:var(--c-brand);cursor:pointer}
.range:disabled{opacity:.45;cursor:default}
.slider-block{display:flex;flex-direction:column;gap:7px}
.slider-head{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;font-weight:600;color:var(--c-text-2)}
.range-row{display:flex;align-items:center;gap:10px}
.number-input{width:74px;text-align:right;font-variant-numeric:tabular-nums}
.action-bar{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}
.kv-list{display:grid;grid-template-columns:1fr;gap:0;margin:0}
.kv-row{display:flex;gap:10px;padding:6px 0;border-top:1px solid var(--c-border);font-size:12px}
.kv-row:first-child{border-top:0}
.kv-row dt{flex:0 0 96px;color:var(--c-muted)}
.kv-row dd{margin:0;min-width:0;color:var(--c-text-2);overflow-wrap:anywhere}
.code-block{margin:8px 0 0;padding:10px 11px;border-radius:8px;background:var(--c-surface-alt);font-size:11px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--c-text-2);max-height:240px;overflow:auto}
.capture-top{margin-bottom:0}
.display-mode-bar{display:flex;align-items:center;justify-content:space-between;gap:10px 14px;flex-wrap:wrap;margin-bottom:14px;padding:10px 14px;border:1px solid var(--c-border);border-radius:12px;background:var(--c-surface)}
.mode-switch{display:inline-flex;gap:2px;padding:3px;border:1px solid var(--c-border);border-radius:999px;background:var(--c-surface-alt)}
.mode-switch-option{height:28px;padding:0 13px;border:0;border-radius:999px;background:transparent;color:var(--c-muted);font-size:12px;font-weight:600;white-space:nowrap;cursor:pointer;transition:background .12s ease,color .12s ease}
.mode-switch-option:hover:not(:disabled):not(.is-active){color:var(--c-text)}
.mode-switch-option.is-active{background:var(--c-brand);color:#fff;cursor:default}
.mode-switch-option:disabled{opacity:.55}
.mode-switch-option.is-active:disabled{opacity:1}
.display-mode-error{flex:1 1 100%;font-size:11.5px;line-height:1.4;color:var(--c-danger);text-align:right}
.capture-summary{display:block;margin-top:8px;font-size:19px;font-weight:700;letter-spacing:-.02em;line-height:1.3}
.capture-actions{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-top:14px}
.capture-primary,.capture-secondary{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.capture-secondary{margin-left:auto}
.window-list-head{margin-bottom:8px;align-items:flex-end}
.window-list{display:flex;flex-direction:column;gap:8px;margin-top:10px}
.window-row{display:flex;align-items:center;gap:12px;width:100%;padding:9px;border:1px solid var(--c-border);border-radius:11px;background:var(--c-surface);text-align:left;cursor:pointer;transition:border-color .12s ease,background .12s ease}
.window-row:hover:not(:disabled){border-color:#b9c6be;background:var(--c-surface-alt)}
.window-row.is-selected{border-color:var(--c-brand);background:var(--c-brand-soft)}
.window-row:disabled{opacity:.6;cursor:default}
.window-preview{display:flex;flex-direction:column;flex:0 0 128px;width:128px;min-width:0}
.window-thumb{display:block;width:128px;height:72px;object-fit:cover;border-radius:7px;background:${colors.previewBg}}
.window-thumb-empty{display:flex;align-items:center;justify-content:center;box-sizing:border-box;padding:6px;background:var(--c-surface-alt);color:var(--c-muted);font-size:10.5px;text-align:center;overflow-wrap:anywhere;border:1px dashed var(--c-border)}
.window-thumb-meta{display:block;margin-top:4px;font-size:10px;line-height:1.3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.window-copy{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}
.window-name{font-size:13px;font-weight:650;color:var(--c-text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.window-meta{font-size:11.5px;color:var(--c-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.window-tags{display:flex;gap:4px;flex-wrap:wrap;margin-top:3px}
.window-tags .pill{height:19px;padding:0 6px;font-size:10.5px}
.window-selected{flex:none;align-self:flex-start}
.profile-list{display:flex;flex-direction:column;gap:8px;margin-top:12px}
.profile-row{display:flex;align-items:center;gap:10px;padding:10px 12px;border:1px solid var(--c-border);border-radius:11px;background:var(--c-surface)}
.profile-row.is-active{border-color:var(--c-brand);background:var(--c-brand-soft)}
.profile-copy{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}
.profile-name-row{display:flex;align-items:center;gap:5px;min-width:0}
.profile-name{font-size:13px;font-weight:650;color:var(--c-text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.profile-rename-btn{display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto;width:22px;height:22px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--c-muted);cursor:pointer}
.profile-rename-btn:hover{background:var(--c-surface-alt);color:var(--c-text)}
.profile-meta{font-size:11.5px;color:var(--c-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.profile-row .pill,.profile-row .btn{flex:none}
.modal-backdrop{position:fixed;inset:0;z-index:120;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(21,33,27,.36)}
.modal{width:min(360px,100%);padding:18px;border:1px solid var(--c-border);border-radius:14px;background:var(--c-surface);box-shadow:${colors.shadow}}
.modal-title{margin:0 0 12px;font-size:15px;font-weight:700;color:var(--c-text)}
.modal-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:14px}
.update-card .card-head{flex-wrap:nowrap;align-items:center}
.update-card .card-heading{flex:1 1 auto}
.update-actions{flex:0 0 auto;margin-left:auto;flex-wrap:nowrap}
.update-meta{display:block;margin-top:2px;font-size:11.5px;color:var(--c-muted);font-variant-numeric:tabular-nums}
.update-message{margin:8px 0 0;font-size:12.5px;line-height:1.5}
.update-available{margin-top:4px;padding:12px;border-radius:10px;background:var(--c-surface-alt)}
.update-available-title{font-size:12.5px;font-weight:650;color:var(--c-text)}
.update-available-meta{font-weight:400;color:var(--c-muted)}
.update-progress{margin-top:10px}
.progress-track{height:6px;border-radius:999px;background:var(--c-border);overflow:hidden}
.progress-fill{height:100%;border-radius:inherit;background:var(--c-brand);transition:width .25s ease}
.update-progress .micro{margin-top:5px}
.filter-card{padding-top:16px}
.search-box{position:relative;display:flex;align-items:center}
.search-box-icon{position:absolute;left:11px;color:var(--c-muted);pointer-events:none}
.search-input{width:100%;height:36px;padding-left:33px}
.label-regions{margin-top:10px;max-height:440px;overflow-y:auto;scrollbar-width:thin;scrollbar-color:#c9d4cd transparent}
.label-regions::-webkit-scrollbar{width:8px}
.label-regions::-webkit-scrollbar-thumb{background:#cfd9d3;border-radius:8px;border:2px solid transparent;background-clip:content-box}
.region-block{padding:3px 0 6px;border-bottom:1px solid var(--c-border)}
.region-block:last-child{border-bottom:0}
.region-head,.category-head{display:flex;align-items:center;gap:8px;min-height:32px;padding:2px 6px}
.tree-toggle{display:inline-flex;align-items:center;gap:5px;flex:1;min-width:0;height:28px;padding:0;border:0;background:transparent;color:var(--c-text-2);text-align:left;cursor:pointer}
.tree-toggle svg{flex:none;color:var(--c-muted)}
.tree-toggle:hover{color:var(--c-text)}
.tree-toggle-region{font-size:13px;font-weight:650;color:var(--c-text)}
.tree-toggle-category{font-size:12.5px;font-weight:550}
.tree-count{margin-left:auto;padding-right:2px;font-size:11px;font-variant-numeric:tabular-nums;color:var(--c-muted);flex:none}
.category-block{margin-left:20px}
.label-list{list-style:none;margin:0;padding:0}
.label-row{margin:1px 0}
.label-check{display:flex;align-items:center;gap:9px;min-height:30px;padding:3px 8px 3px 32px;border-radius:7px;cursor:pointer;color:var(--c-text-2);font-size:12.5px}
.label-check:hover{background:var(--c-surface-alt)}
.label-name{min-width:0;overflow-wrap:anywhere}
.label-icon{display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;flex:none}
.label-icon img{display:block;width:20px;height:20px;object-fit:contain}
.label-initial{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;border:1px solid var(--c-border-strong);border-radius:50%;font-size:10px;font-weight:700;color:var(--c-muted)}
.form-grid{display:grid;grid-template-columns:1fr;gap:10px}
.shortcut-input{width:100%;font-variant-numeric:tabular-nums;cursor:pointer}
.shortcut-capture-input{width:100%;font-variant-numeric:tabular-nums;text-align:center;font-weight:600;caret-color:transparent;cursor:default}
.chip-check{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 10px;border:1px solid var(--c-border-strong);border-radius:8px;background:var(--c-surface);font-size:12px;font-weight:550;color:var(--c-text-2);cursor:pointer;user-select:none;transition:background .12s ease,border-color .12s ease,color .12s ease}
.chip-check input{width:14px;height:14px;margin:0;accent-color:var(--c-brand)}
.chip-check.is-checked{background:var(--c-brand-soft);border-color:${colors.brandSoftBorder};color:var(--c-brand-deep)}
.clickmode-row{margin-top:0}
.switch{display:inline-flex;align-items:center;flex:none;padding:0;border:0;background:transparent;cursor:pointer}
.switch:disabled{opacity:.55;cursor:default}
.switch-track{position:relative;display:block;width:40px;height:22px;border-radius:999px;background:var(--c-border-strong);transition:background .15s ease}
.switch-thumb{position:absolute;top:2px;left:2px;width:18px;height:18px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(21,33,27,.25);transition:transform .15s ease}
.switch[aria-checked="true"] .switch-track{background:var(--c-brand)}
.switch[aria-checked="true"] .switch-thumb{transform:translateX(18px)}
.shortcut-status{display:flex;flex-direction:column;gap:6px;margin-top:2px}
.shortcut-status .details{margin-top:0}
.recognition-grid{display:flex;flex-wrap:wrap;align-items:flex-end;gap:10px}
.recognition-grid .field{flex:1 1 130px}
.recognition-grid .select{width:100%}
.recognition-apply{flex:0 0 auto}
.fact-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:1px;border:1px solid var(--c-border);border-radius:10px;overflow:hidden;background:var(--c-border)}
.fact{display:flex;flex-direction:column;gap:2px;min-width:0;padding:10px 12px;background:var(--c-surface)}
.fact-label{font-size:11px;color:var(--c-muted)}
.fact b{font-size:12.5px;font-weight:650;color:var(--c-text);overflow-wrap:anywhere}
.pending-box{margin-top:12px;padding:12px;border:1px solid ${colors.warningBorder};border-radius:10px;background:${colors.warningBg}}
.pending-title{font-size:12.5px;font-weight:650;color:var(--c-warning-text)}
.pending-meta{margin-top:4px;font-size:12px;color:var(--c-text)}
.card-debug{background:${colors.debugBg};border-color:${colors.debugBorder}}
.diagnostics{display:flex;flex-direction:column}
.log-view{margin:8px 0 0;max-height:190px;overflow:auto;padding:10px 11px;border-radius:8px;background:var(--c-surface-alt);font-size:11px;line-height:1.55;white-space:pre-wrap;word-break:break-all;color:var(--c-text-2)}
.toast-stack{position:fixed;z-index:100;display:flex;flex-direction:column;align-items:flex-end;gap:10px;max-width:480px}
.toast{display:flex;align-items:center;flex-wrap:wrap;gap:10px;max-width:480px;padding:12px 12px 12px 14px;border:1px solid var(--c-border);border-radius:12px;background:var(--c-surface);color:var(--c-text);box-shadow:0 14px 36px rgba(21,33,27,.18);font-size:12.5px;line-height:1.45}
.toast-copy{display:flex;flex-direction:column;gap:3px;min-width:0;flex:1}
.toast-title{font-weight:600}
.toast-desc{color:var(--c-text-2)}
.toast-error{color:var(--c-danger)}
.toast-close{display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto;width:26px;height:26px;border:0;border-radius:7px;background:transparent;color:var(--c-muted);cursor:pointer}
.toast-close:hover{background:var(--c-surface-alt);color:var(--c-text)}
@media (max-width:680px){.sidebar{width:164px;flex-basis:164px}.main{padding:22px 20px 36px}.field-row{grid-template-columns:1fr}}
`;
