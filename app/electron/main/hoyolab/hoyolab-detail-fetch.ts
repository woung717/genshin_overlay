// 숨김 로딩된 HoYoLAB 지도 페이지에서 마커 상세를 조회한다.
import type { HoyolabDetailResponse } from '../../hoyolab/hoyolab';
import { hoyolabPageBridge, hoyolabWebContents } from './hoyolab-page-bridge';

export function hoyolabPageAlive(): boolean {
  return Boolean(hoyolabWebContents());
}

/** 숨김 로딩된 지도 페이지에서 마커 상세를 읽는다. 로딩 중이면 null(잠시 후 재시도). */
export function fetchHoyolabDetailFromMapWindow(pointId: number): Promise<HoyolabDetailResponse | null> {
  return hoyolabPageBridge.detail(pointId);
}
