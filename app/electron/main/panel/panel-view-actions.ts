// 패널 표시/탭 액션 핸들러.
import { sanitizePanelActionPayload } from '../../support/panel-schema';
import { panelPreferences } from './panel-preferences';
import { pushMarkers } from '../minimap/minimap-roster-push';
import { broadcast } from '../overlay/broadcast';
import { createMainWindow } from '../runtime/app-windows';
import { S } from '../../main-state';

function handlePanelTree(pay: Record<string, unknown>): unknown {
  const p = sanitizePanelActionPayload('panel:tree', pay);
  if (!p.ok) return { error: p.reason };
  const cur = panelPreferences();
  const next = { ...cur, treeExpanded: { ...cur.treeExpanded, [String(p.value.key)]: p.value.value === true } };
  S.persist.setSetting('panel', next);
  broadcast('panel:settings', next);
  return true;
}

function handlePanelCollapse(pay: Record<string, unknown>): unknown {
  const p = sanitizePanelActionPayload('panel:collapse', pay);
  if (!p.ok) return { error: p.reason };
  S.persist.setSetting('panel.collapsed', p.value.value === true);
  broadcast('panel:collapse', p.value.value === true);
  return { collapsed: p.value.value === true };
}

function handlePanelHideCollected(pay: Record<string, unknown>): unknown {
  const p = sanitizePanelActionPayload('panel:hide_collected', pay);
  if (!p.ok) return { error: p.reason };
  const value = p.value.value === true;
  const cur = S.persist.getSetting<{ opacity: number; markerSize: number; hideCollected?: boolean }>('panel', { opacity: 0.9, markerSize: 1.0 });
  S.persist.setSetting('panel', { ...cur, hideCollected: value });
  broadcast('panel:settings', { ...cur, hideCollected: value });
  pushMarkers();
  return { hideCollected: value };
}

function handleOpenSettings(): unknown {
  createMainWindow();
  if (S.mainWin && !S.mainWin.isDestroyed() && !S.mainWin.isVisible()) S.mainWin.show();
  return { open: true };
}

function handlePanelTab(pay: Record<string, unknown>): unknown {
  const p = sanitizePanelActionPayload('panel:tab', pay);
  if (!p.ok) return { error: p.reason };
  // 활성 탭은 renderer store의 권위값으로 두 창에 반영한다(세션 한정, 저장 안 함).
  const tab = p.value.tab === 'settings' ? 'settings' : 'markers';
  broadcast('panel:tab', tab);
  return { tab };
}

export function buildPanelViewActionHandlers(): Record<string, (payload: Record<string, unknown>) => unknown> {
  return {
    'panel:tree': handlePanelTree,
    'panel:collapse': handlePanelCollapse,
    'panel:hide_collected': handlePanelHideCollected,
    'app:open_settings': handleOpenSettings,
    'panel:tab': handlePanelTab,
  };
}
