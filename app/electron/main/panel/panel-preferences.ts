// 패널 환경설정 읽기/지역 예외 정리와 설정 창 sender 판별.
import { isFiniteNumber } from '../../data/number-guards';
import { broadcast } from '../overlay/broadcast';
import { S } from '../../main-state';

interface PanelPreferences {
  opacity: number;
  markerSize: number;
  hideCollected: boolean;
  regionFilters?: Record<string, boolean>;
  treeExpanded?: Record<string, boolean>;
}

function isBooleanRecord(value: unknown): value is Record<string, boolean> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
    && Object.values(value as Record<string, unknown>).every((entry) => typeof entry === 'boolean');
}

function isPanelPreferences(value: unknown): value is Partial<PanelPreferences> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const p = value as Record<string, unknown>;
  if (p.opacity !== undefined && !isFiniteNumber(p.opacity)) return false;
  if (p.markerSize !== undefined && !isFiniteNumber(p.markerSize)) return false;
  if (p.hideCollected !== undefined && typeof p.hideCollected !== 'boolean') return false;
  if (p.regionFilters !== undefined && !isBooleanRecord(p.regionFilters)) return false;
  if (p.treeExpanded !== undefined && !isBooleanRecord(p.treeExpanded)) return false;
  return true;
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
    ...S.persist.getSettingValidated<Partial<PanelPreferences>>('panel', {}, isPanelPreferences),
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
