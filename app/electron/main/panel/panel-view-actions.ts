// 패널 표시/탭 액션 핸들러.
import { sanitizePanelActionPayload } from '../../support/panel-schema';
import { panelPreferences } from './panel-preferences';
import { pushMarkers } from '../minimap/minimap-roster-push';
import { broadcast } from '../overlay/broadcast';
import { createMainWindow } from '../runtime/app-windows';
import { S } from '../../main-state';

function handlePanelTree(payload: unknown): unknown {
  const parsed = sanitizePanelActionPayload('panel:tree', payload);
  if (!parsed.ok) return { error: parsed.reason };
  const cur = panelPreferences();
  const next = { ...cur, treeExpanded: { ...cur.treeExpanded, [parsed.value.key]: parsed.value.value } };
  S.persist.setSetting('panel', next);
  broadcast('panel:settings', next);
  return true;
}

function handlePanelCollapse(payload: unknown): unknown {
  const parsed = sanitizePanelActionPayload('panel:collapse', payload);
  if (!parsed.ok) return { error: parsed.reason };
  S.persist.setSetting('panel.collapsed', parsed.value.value);
  broadcast('panel:collapse', parsed.value.value);
  return { collapsed: parsed.value.value };
}

function handlePanelHideCollected(payload: unknown): unknown {
  const parsed = sanitizePanelActionPayload('panel:hide_collected', payload);
  if (!parsed.ok) return { error: parsed.reason };
  const value = parsed.value.value;
  const cur = panelPreferences();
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

function handlePanelTab(payload: unknown): unknown {
  const parsed = sanitizePanelActionPayload('panel:tab', payload);
  if (!parsed.ok) return { error: parsed.reason };
  // 활성 탭은 renderer store의 권위값으로 두 창에 반영한다(세션 한정, 저장 안 함).
  const tab = parsed.value.tab;
  broadcast('panel:tab', tab);
  return { tab };
}

export function buildPanelViewActionHandlers(): Record<string, (payload: unknown) => unknown> {
  return {
    'panel:tree': handlePanelTree,
    'panel:collapse': handlePanelCollapse,
    'panel:hide_collected': handlePanelHideCollected,
    'app:open_settings': handleOpenSettings,
    'panel:tab': handlePanelTab,
  };
}
