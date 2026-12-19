// 오버레이 패널·마커 말풍선·상태 배지의 공통 색상 토큰.
const RAW = {
  ink: '#0f151b',
  imageBg: '#0a0f13',
  panelBg: '#12161c',
  tabInactiveBg: '#1a1f27',
  tabActiveBg: '#1d3b31',
  panelText: '#e7f2ee',
  strongText: '#f4fff9',
  bodyText: '#cfded7',
  mutedText: '#93a89e',
  panelMutedText: '#93a49d',
  footerMuted: '#6f877d',
  paleMint: '#bfe9d7',
  mint: '#7deec0',
  testBannerBg: '#122a25',
  white: '#fff',
  warningText: '#ffcf9a',
  tabInactiveText: '#b9c8c1',
  collapseText: '#8fa39b',
  mint25: 'rgba(125,238,192,0.25)',
  mint20: 'rgba(125,238,192,0.2)',
  mint08: 'rgba(125,238,192,0.08)',
  mint35: 'rgba(125,238,192,0.35)',
  mint40: 'rgba(125,238,192,0.4)',
  mint55: 'rgba(125,238,192,0.55)',
  hairline: 'rgba(255,255,255,0.08)',
  hairline12: 'rgba(255,255,255,0.12)',
  hairlineHex: '#ffffff18',
  shadow55: 'rgba(0,0,0,0.55)',
  shadow70: 'rgba(0,0,0,0.7)',
  shadow82: 'rgba(0,0,0,0.82)',
  badge82: 'rgba(15,21,27,0.82)',
  badge90: 'rgba(15,21,27,0.9)',
  collapsedBg: 'rgba(16,20,26,1)',
  engineFailBg: 'rgba(30,16,16,0.92)',
  clickModeBg: 'rgba(29,59,49,0.85)',
  hitBackdrop: 'rgba(0,0,0,0.004)',
} as const;

export const overlayColors = {
  tooltipBg: RAW.ink,
  tooltipBorder: RAW.mint55,
  tooltipShadow: `0 10px 28px ${RAW.shadow55}`,
  tooltipText: RAW.panelText,
  tooltipTitle: RAW.strongText,
  tooltipImageBg: RAW.imageBg,
  tooltipBadgeBg: RAW.badge82,
  tooltipBadgeBorder: RAW.mint35,
  tooltipBadgeText: RAW.paleMint,
  tooltipBodyText: RAW.bodyText,
  tooltipMutedText: RAW.mutedText,
  tooltipErrorText: RAW.warningText,
  tooltipFooterText: RAW.footerMuted,
  tooltipDivider: RAW.hairline,
  largeImageBackdrop: RAW.shadow82,
  largeImageBg: RAW.imageBg,
  largeImageShadow: `0 18px 70px ${RAW.shadow70}`,
  largeImageCaptionBg: RAW.badge90,
  largeImageCaptionBorder: RAW.hairline12,
  panelBg: RAW.panelBg,
  panelBorderLeft: RAW.mint25,
  panelTabDivider: RAW.hairline,
  panelTabInactiveBg: RAW.tabInactiveBg,
  panelTabActiveBg: RAW.tabActiveBg,
  panelTabActiveBorder: RAW.mint,
  panelTabActiveText: RAW.strongText,
  panelTabInactiveText: RAW.tabInactiveText,
  panelCollapseText: RAW.collapseText,
  panelText: RAW.panelText,
  panelAccent: RAW.mint,
  panelMutedText: RAW.panelMutedText,
  panelFooterDivider: RAW.hairline,
  panelSectionDividerLine: RAW.mint20,
  panelRegionDivider: RAW.hairlineHex,
  panelRowHighlight: RAW.mint08,
  panelButtonBg: RAW.tabActiveBg,
  panelButtonText: RAW.panelText,
  panelButtonBorder: RAW.mint40,
  panelCollapsedBg: RAW.collapsedBg,
  panelCollapsedBorder: RAW.mint35,
  panelErrorText: RAW.warningText,
  testBannerBg: RAW.testBannerBg,
  testBannerBorder: RAW.mint,
  testBannerText: RAW.white,
  engineFailBg: RAW.engineFailBg,
  engineFailText: RAW.warningText,
  clickModeBg: RAW.clickModeBg,
  clickModeBorder: RAW.mint55,
  clickModeText: RAW.mint,
  hitBackdrop: RAW.hitBackdrop,
  panelStrongText: RAW.strongText,
  panelBodyText: RAW.bodyText,
  panelHairline: RAW.hairline,
  panelHairlineStrong: RAW.hairline12,
  panelAccentSoft: RAW.mint08,
  panelAccentLine: RAW.mint20,
  panelAccentLineStrong: RAW.mint35,
  panelAccentDim: RAW.mint40,
} as const;

export const overlayCss = `
html,body{margin:0}
.ov-panel{position:absolute;right:0;top:0;bottom:0;width:340px;display:flex;flex-direction:column;background:${overlayColors.panelBg};border-left:1px solid ${overlayColors.panelBorderLeft};color:${overlayColors.panelText};font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Apple SD Gothic Neo","Noto Sans KR",sans-serif;font-size:12px;line-height:1.45;-webkit-font-smoothing:antialiased}
.ov-panel *,.ov-collapsed{box-sizing:border-box}
.ov-panel button,.ov-panel input{font:inherit}
.ov-panel button:focus-visible,.ov-panel input:focus-visible,.ov-collapsed:focus-visible{outline:2px solid ${overlayColors.panelAccent};outline-offset:2px}
.ov-head{display:flex;align-items:center;gap:8px;padding:10px 10px 9px;border-bottom:1px solid ${overlayColors.panelTabDivider}}
.ov-tabs{flex:1;display:flex;gap:2px;padding:3px;border-radius:10px;background:rgba(0,0,0,.26);border:1px solid ${overlayColors.panelHairline}}
.ov-tab{flex:1;height:28px;border:1px solid transparent;border-radius:7px;background:transparent;color:${overlayColors.panelTabInactiveText};font-size:12px;font-weight:600;cursor:pointer;transition:background .12s ease,color .12s ease,border-color .12s ease}
.ov-tab:hover{color:${overlayColors.panelStrongText}}
.ov-tab.is-active{background:${overlayColors.panelTabActiveBg};border-color:${overlayColors.panelTabActiveBorder};color:${overlayColors.panelTabActiveText}}
.ov-collapse-btn{display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;flex:none;border:1px solid ${overlayColors.panelHairline};border-radius:9px;background:transparent;color:${overlayColors.panelCollapseText};cursor:pointer;transition:background .12s ease,color .12s ease}
.ov-collapse-btn:hover{background:${overlayColors.panelAccentSoft};color:${overlayColors.panelStrongText}}
.ov-markers-body{flex:1;display:flex;flex-direction:column;min-height:0}
.ov-toolbar{display:flex;gap:6px;padding:10px 12px 8px}
.ov-btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;height:30px;padding:0 10px;border-radius:8px;border:1px solid transparent;background:transparent;font-size:12px;font-weight:600;white-space:nowrap;cursor:pointer;transition:background .12s ease,border-color .12s ease,color .12s ease}
.ov-btn:disabled{opacity:.42;cursor:default}
.ov-btn-toolbar{flex:1;border-color:${overlayColors.panelHairlineStrong};color:${overlayColors.panelBodyText}}
.ov-btn-toolbar:hover{background:${overlayColors.panelAccentSoft};border-color:${overlayColors.panelAccentLine};color:${overlayColors.panelStrongText}}
.ov-btn-outline{border-color:${overlayColors.panelAccentLine};background:${overlayColors.panelAccentSoft};color:${overlayColors.panelStrongText}}
.ov-btn-outline:hover{background:${overlayColors.panelAccentLine};border-color:${overlayColors.panelAccentLineStrong}}
.ov-btn-block{width:100%}
.ov-toggle{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:0 12px 6px;padding:7px 10px;border-radius:9px;border:1px solid ${overlayColors.panelHairline};background:rgba(255,255,255,.03);color:${overlayColors.panelBodyText};font-size:12px;cursor:pointer;user-select:none}
.ov-toggle:hover{background:rgba(255,255,255,.05)}
.ov-check{width:15px;height:15px;margin:0;flex:none;accent-color:${overlayColors.panelAccent};cursor:pointer}
.ov-tree{flex:1;min-height:0;overflow-y:auto;padding:2px 8px 10px 10px;scrollbar-width:thin;scrollbar-color:${overlayColors.panelAccentLine} transparent}
.ov-tree::-webkit-scrollbar{width:8px}
.ov-tree::-webkit-scrollbar-track{background:transparent}
.ov-tree::-webkit-scrollbar-thumb{background:${overlayColors.panelAccentLine};border-radius:8px;border:2px solid transparent;background-clip:content-box}
.ov-tree::-webkit-scrollbar-thumb:hover{background:${overlayColors.panelAccentLineStrong};background-clip:content-box}
.ov-region{padding:2px 0 4px;border-bottom:1px solid ${overlayColors.panelRegionDivider}}
.ov-region:last-child{border-bottom:0}
.ov-row{display:flex;align-items:center;gap:6px;border-radius:7px}
.ov-row:hover{background:rgba(255,255,255,.035)}
.ov-region-row{padding:4px 4px 4px 7px}
.ov-cat{margin-left:14px}
.ov-cat-row{padding:3px 4px 3px 7px}
.ov-disclosure{display:inline-flex;align-items:center;gap:5px;flex:1;min-width:0;height:26px;padding:0;border:0;background:transparent;color:${overlayColors.panelBodyText};text-align:left;cursor:pointer}
.ov-disclosure svg{flex:none;color:${overlayColors.panelMutedText}}
.ov-region-row .ov-disclosure{font-size:12.5px;font-weight:650;color:${overlayColors.panelStrongText}}
.ov-cat-row .ov-disclosure{font-size:12px;font-weight:500;color:${overlayColors.panelBodyText}}
.ov-disclosure:hover{color:${overlayColors.panelStrongText}}
.ov-count{margin-left:auto;padding-right:3px;font-size:11px;font-variant-numeric:tabular-nums;color:${overlayColors.panelMutedText};flex:none}
.ov-leaves{display:flex;flex-direction:column;gap:1px;margin:1px 0 3px 27px}
.ov-leaf{display:flex;align-items:center;gap:7px;padding:5px 7px;border-radius:7px;font-size:12px;color:${overlayColors.panelBodyText};cursor:pointer}
.ov-leaf:hover{background:rgba(255,255,255,.045);color:${overlayColors.panelStrongText}}
.ov-leaf.is-on{background:${overlayColors.panelRowHighlight}}
.ov-leaf-icon{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;flex:none}
.ov-leaf-icon img{display:block;width:18px;height:18px;object-fit:contain}
.ov-leaf-initial{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;border:1px solid ${overlayColors.panelHairlineStrong};border-radius:50%;font-size:10px;font-weight:700;color:${overlayColors.panelMutedText}}
.ov-leaf-name{min-width:0;overflow-wrap:anywhere}
.ov-tree-empty{padding:18px 10px;text-align:center;font-size:12px;color:${overlayColors.panelMutedText}}
.ov-foot{display:flex;flex-direction:column;gap:2px;padding:9px 12px 11px;border-top:1px solid ${overlayColors.panelFooterDivider}}
.ov-foot-row{display:flex;align-items:center;justify-content:space-between;gap:8px}
.ov-counts{font-size:12px;font-weight:650;color:${overlayColors.panelStrongText};font-variant-numeric:tabular-nums}
.ov-foot-hint{font-size:11px;line-height:1.45;color:${overlayColors.panelMutedText}}
.ov-pill{display:inline-flex;align-items:center;height:20px;padding:0 7px;border-radius:999px;font-size:10.5px;font-weight:650;white-space:nowrap}
.ov-pill.is-ok{background:${overlayColors.panelTabActiveBg};color:${overlayColors.panelAccent}}
.ov-pill.is-warn{background:${overlayColors.panelRowHighlight};color:${overlayColors.panelErrorText}}
.ov-error-banner{padding:7px 12px;font-size:11.5px;color:${overlayColors.panelErrorText};background:rgba(255,207,154,.06);border-bottom:1px solid ${overlayColors.panelTabDivider}}
.ov-settings{flex:1;min-height:0;overflow-y:auto;padding:14px 12px 16px;scrollbar-width:thin;scrollbar-color:${overlayColors.panelAccentLine} transparent}
.ov-settings::-webkit-scrollbar{width:8px}
.ov-settings::-webkit-scrollbar-thumb{background:${overlayColors.panelAccentLine};border-radius:8px;border:2px solid transparent;background-clip:content-box}
.ov-section-label{margin:0 0 8px;font-size:11px;font-weight:650;letter-spacing:.02em;color:${overlayColors.panelMutedText}}
.ov-slider{display:flex;flex-direction:column;gap:7px;margin-bottom:14px;cursor:pointer}
.ov-slider-head{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;font-weight:600;color:${overlayColors.panelStrongText}}
.ov-value{display:inline-flex;align-items:center;height:20px;padding:0 7px;border-radius:6px;background:${overlayColors.panelAccentSoft};color:${overlayColors.panelAccent};font-size:11px;font-weight:650;font-variant-numeric:tabular-nums}
.ov-range{width:100%;height:18px;margin:0;accent-color:${overlayColors.panelAccent};cursor:pointer}
.ov-divider{height:1px;margin:14px 0;background:${overlayColors.panelHairline}}
.ov-status-row{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;color:${overlayColors.panelBodyText}}
.ov-sync-meta{margin-top:5px;font-size:11px;color:${overlayColors.panelMutedText}}
.ov-error{margin-top:5px;font-size:11.5px;line-height:1.45;color:${overlayColors.panelErrorText}}
.ov-collapsed{position:absolute;right:0;top:50%;transform:translateY(-50%);display:flex;align-items:center;gap:4px;width:26px;padding:14px 3px;border:1px solid ${overlayColors.panelCollapsedBorder};border-right:none;border-radius:9px 0 0 9px;background:${overlayColors.panelCollapsedBg};color:${overlayColors.panelAccent};font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Apple SD Gothic Neo","Noto Sans KR",sans-serif;font-size:11.5px;font-weight:600;line-height:1;writing-mode:vertical-rl;text-align:center;cursor:pointer;transition:background .12s ease}
.ov-collapsed:hover{background:${overlayColors.panelTabActiveBg}}
.ov-collapsed svg{flex:none}
`;
