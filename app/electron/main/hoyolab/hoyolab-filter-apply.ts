// HoYoLAB 공유 페이지에 마커 표시 선택을 적용한다.
import type { HoyolabLabelVisibility } from '../../hoyolab/hoyolab-filter-sync';
import type { HoyolabLabelsWriteResponse } from '../../hoyolab/hoyolab-types';
import { hoyolabPageBridge } from './hoyolab-page-bridge';

/** 공유 페이지에 필터를 쓰고 검증된 응답을 돌려준다(자동/수동 적용 공용 경로). */
export function writeHoyolabMapWindowLabelFilters(rows: HoyolabLabelVisibility[]): Promise<HoyolabLabelsWriteResponse | null> {
  if (!rows.length) return Promise.resolve({ ok: true, considered: 0, changed: 0, page_map_id: null });
  return hoyolabPageBridge.setLabels(rows);
}

/** 공유 페이지에 마커 표시 선택을 적용한다. */
export async function applyHoyolabMapWindowLabelFilters(rows: HoyolabLabelVisibility[]): Promise<boolean> {
  if (!rows.length) return true;
  const response = await writeHoyolabMapWindowLabelFilters(rows);
  return response?.ok === true;
}
