// 패널 환경설정 읽기/지역 예외 정리와 설정 창 sender 판별.
import { isPanelSettingsPartial, type PartialPanelSettings } from '../../data/persist/persist-base';
import { broadcast } from '../overlay/broadcast';
import { S } from '../../main-state';

interface PanelPreferences {
  opacity: number;
  markerSize: number;
  hideCollected: boolean;
  regionFilters?: Record<string, boolean>;
  treeExpanded?: Record<string, boolean>;
}

/** 설정 창(또는 내부 호출)만 허용한다. 오버레이/외부 렌더러의 조작을 막는다. */
export function isControlSender(sender?: Electron.WebContents): boolean {
  if (!sender) return true;
  return Boolean(S.mainWin && !S.mainWin.isDestroyed() && sender === S.mainWin.webContents);
}

export function panelPreferences(): PanelPreferences {
  return {
    opacity: .9,
    markerSize: 1,
    hideCollected: false,
    ...S.persist.getSettingValidated<PartialPanelSettings>('panel', {}, isPanelSettingsPartial),
  };
}

export function clearRegionOverrides(labelIds?: number[]): void {
  const cur = panelPreferences();
  const regionFilters = labelIds
    ? Object.fromEntries(Object.entries(cur.regionFilters ?? {}).filter(([key]) => !labelIds.includes(Number(key.split(':')[2]))))
    : {};
  const next = { ...cur, regionFilters };
  S.persist.setSetting('panel', next);
  broadcast('panel:settings', next);
}
