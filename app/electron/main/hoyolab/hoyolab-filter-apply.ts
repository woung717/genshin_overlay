// HoYoLAB 페이지(지도/관리 창)에 마커 표시 선택을 적용한다.
import type { HoyolabLabelVisibility } from '../../hoyolab/hoyolab-filter-sync';
import { ensureHoyolabPageBridge, hoyolabManagerOpen, hoyolabWebContents } from './hoyolab-page-bridge';
import { S } from '../../main-state';

/** 앱 지도 창에 마커 표시 선택을 적용한다. */
export async function applyHoyolabMapWindowLabelFilters(rows: HoyolabLabelVisibility[]): Promise<boolean> {
  if (!rows.length) return true;
  const wc = hoyolabWebContents();
  if (!wc || wc.isLoading()) return false;
  try {
    if (!(await ensureHoyolabPageBridge())) return false;
    const result = await wc.executeJavaScript(
      `window.__genshinOverlayHoyolab.setLabels(${JSON.stringify(rows)})`,
      true,
    ) as { ok?: unknown } | null;
    return result?.ok === true;
  } catch {
    S.hoyolabMapBridgeReady = false;
    return false;
  }
}

/** HoYoLAB 관리 창 페이지에 마커 표시 선택을 적용한다. */
export async function applyHoyolabManagerLabelFilters(rows: HoyolabLabelVisibility[]): Promise<boolean> {
  if (!rows.length) return true;
  if (!hoyolabManagerOpen() || !S.hoyolabManagerReady) return false;
  const writeResponse = await S.sync.writeLabelFilters(rows, 20000).catch(() => null);
  return writeResponse?.ok === true;
}

export function applyHoyolabFilterRows(source: 'mapWindow' | 'manager', rows: HoyolabLabelVisibility[]): Promise<boolean> {
  return source === 'mapWindow'
    ? applyHoyolabMapWindowLabelFilters(rows)
    : applyHoyolabManagerLabelFilters(rows);
}
