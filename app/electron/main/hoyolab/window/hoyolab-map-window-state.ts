// HoYoLAB 지도 창 공통 휘발 상태 초기화(생성/닫힘/파괴 공용).
import { resetHoyolabMapAreas } from '../hoyolab-manager-state';
import { clearHoyolabMapSizePreview } from './hoyolab-page-view';
import { S } from '../../../main-state';

export function resetHoyolabMapWindowSharedState(): void {
  S.hoyolabMapBridgeReady = false;
  S.hoyolabMapPageReady = false;
  S.hoyolabMapMarkerHidden = false;
  S.hoyolabMapLastSent = null;
  S.hoyolabMapLastError = null;
  S.hoyolabMapLastCenterAt = 0;
  S.hoyolabMapLastTargetAt = 0;
  S.hoyolabMapLastMapId = null;
  S.hoyolabMapLastFloor = null;
  resetHoyolabMapAreas();
  clearHoyolabMapSizePreview();
  S.hoyolabMapRetryAt = 0;
}
