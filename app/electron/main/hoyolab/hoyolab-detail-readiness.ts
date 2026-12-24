// HoYoLAB 마커 상세 조회 가능 여부와 사용자 안내 문구.
import { isAllowedHoyolabUrl } from '../../hoyolab/hoyolab-map';
import { hoyolabManagerOpen, hoyolabWebContents } from './hoyolab-page-bridge';
import { hoyolabManagerVisible } from './window/hoyolab-map-state';
import { hoyolabPageAlive } from './hoyolab-detail-fetch';
import { S } from '../../main-state';

const DETAIL_WAIT_MESSAGE = 'HoYoLAB 지도 페이지를 준비하는 중입니다. 잠시 후 다시 시도해야 합니다.';

function mapWindowUrlAllowed(wc: Electron.WebContents): boolean {
  try {
    const url = wc.getURL();
    return Boolean(url) && isAllowedHoyolabUrl(url);
  } catch {
    return false;
  }
}

export function hoyolabMapDetailPreparing(): boolean {
  const wc = hoyolabWebContents();
  if (!wc || !mapWindowUrlAllowed(wc)) return false;
  if (wc.isLoading()) return true;
  return !S.hoyolabMapBridgeReady;
}

export function hoyolabDetailSourceReady(): boolean {
  if (hoyolabManagerOpen() && S.hoyolabManagerReady) return true;
  const wc = hoyolabWebContents();
  return Boolean(wc && !wc.isLoading() && S.hoyolabMapBridgeReady);
}

function managerDetailUnavailableMessage(): string | null {
  if (!hoyolabManagerOpen()) return null;
  if (S.hoyolabManagerLoading) return DETAIL_WAIT_MESSAGE;
  if (S.hoyolabManagerLastError) {
    return `HoYoLAB 지도 페이지를 준비하지 못했습니다: ${S.hoyolabManagerLastError.slice(0, 200)}`;
  }
  if (hoyolabManagerVisible() && !S.hoyolabManagerReady) {
    return 'HoYoLAB 창이 인터랙티브 지도 페이지를 보고 있지 않습니다. 지도 페이지를 연 뒤 다시 시도해야 합니다.';
  }
  if (!S.hoyolabManagerReady) return DETAIL_WAIT_MESSAGE;
  return null;
}

function mapWindowDetailUnavailableMessage(mapOpen: boolean, mapPreparing: boolean): string | null {
  if (!mapOpen) return null;
  if (!hoyolabManagerOpen() && mapPreparing) return DETAIL_WAIT_MESSAGE;
  if (S.hoyolabMapLastError) {
    return `HoYoLAB 지도 창을 준비하지 못했습니다: ${S.hoyolabMapLastError.slice(0, 200)}`;
  }
  return mapPreparing ? DETAIL_WAIT_MESSAGE : null;
}

/** 관리 창이 이미 열려 있는데 '열어 달라'고 안내하지 않도록, 숨김 로딩된 지도 창까지 포함해 실제 상태에 맞는 문구를 고른다. */
export function hoyolabManagerDetailUnavailableMessage(): string {
  const mapOpen = hoyolabPageAlive();
  const wc = hoyolabWebContents();
  const mapPreparing = mapOpen && Boolean(wc && (wc.isLoading() || !S.hoyolabMapBridgeReady));
  return managerDetailUnavailableMessage()
    ?? mapWindowDetailUnavailableMessage(mapOpen, mapPreparing)
    ?? 'HoYoLAB 지도 페이지가 준비되지 않았습니다. 잠시 후 다시 시도해야 합니다.';
}
