// 설정 창 섹션들의 상태 문구·값 계산(순수 함수).
import type { HoyolabMapState, MinimapCalibrationState, MinimapState } from '../../store';

export const clampMinimapScale = (value: number): number => Math.min(8, Math.max(.1, value));

export function minimapAutoStatus(calibration: MinimapCalibrationState | null | undefined, auto: boolean): string {
  if (calibration?.state === 'applied') return '자동 맞춤됨';
  if (calibration?.state === 'failed') return `자동 맞춤이 잘 안 됐어요 (${calibration.reason ?? '미니맵 모양이 잘 안 맞아요'})`;
  if (calibration?.state === 'manual') return `직접 맞춘 값을 쓰고 있어요${auto ? ' · 다음 지도부터 자동 맞춤' : ''}`;
  return auto ? '자동 맞춤 대기 중 · 큰 지도를 닫으면 자동으로 맞춰요' : '자동 맞춤 꺼짐';
}

export function minimapTrackingStatus(minimap: MinimapState): string {
  if (minimap.lost) return '위치를 잃었어요 · 큰 지도를 다시 열어 주세요';
  if (minimap.calibrating) return '맞추는 중이에요 · 아래에서 크기를 조절해 보세요';
  if (minimap.tracking) return '정상적으로 따라가고 있어요';
  if (minimap.anchored) return '기준은 잡혔어요 · 미니맵을 기다리는 중';
  return '아직 기준이 없어요 · 큰 지도를 한 번 열어 주세요';
}

export function minimapCacheStatus(placeCache: boolean, stats: MinimapState['place_cache']): string {
  if (!placeCache) return '장소 기억 꺼짐';
  return stats ? `기억해 둔 장소 ${stats.entries}곳` : '장소 기억 준비 중';
}

export function hoyolabMapStateLabel(status: HoyolabMapState, captureStarted: boolean): string {
  if (!status.enabled) return '꺼짐';
  if (!status.open) return '아직 안 열림';
  if (!status.visible) return captureStarted ? '큰 지도 보는 중이라 숨김' : '지도창 열기를 누르거나 캡처를 시작하면 보여요';
  if (status.tracking) return status.page_ready ? '내 위치를 따라가는 중' : '지도 준비 중';
  return '내 위치 찾는 중';
}

export function hoyolabMapLabel(status: HoyolabMapState): string {
  if (!status.map_id) return '지금 지도 확인 중';
  return `지금 지도: ${status.area_name ?? '확인 중'}${status.floor ? ` · ${status.floor}층` : ''}`;
}

export function formatLastCenter(at: number | null | undefined): string {
  return at ? new Date(at).toLocaleTimeString() : '-';
}

export function hoyolabAccountLabel(status: Pick<HoyolabMapState, 'account' | 'account_name' | 'session_source'>): string {
  if (status.account) {
    return status.account_name ? `${status.account_name} (${status.account})` : status.account;
  }
  return status.session_source === 'manager' ? '관리 창 로그인 확인 중' : '로그인 미확인';
}

export function hoyolabManagerLabel(status: Pick<HoyolabMapState, 'manager_ready' | 'manager_visible' | 'manager_open' | 'manager_loading'>): string {
  if (status.manager_ready) return status.manager_visible ? '열림 · 사용 가능' : '숨김 · 사용 가능';
  if (status.manager_open) return status.manager_loading ? '여는 중…' : '준비 중';
  return '닫힘';
}
