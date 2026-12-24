// 설정 창 섹션들의 상태 문구·값 계산(순수 함수).
import type { HoyolabMapState, MinimapState } from '../../store';

export const clampMinimapScale = (value: number): number => Math.min(8, Math.max(.1, value));

/** 마커 표시 스위치에서 실제로 선택된 표시 방식(HoYoLAB 지도 창이 우선). */
export function activeMarkerDisplayMode(minimapEnabled: boolean, hoyolabEnabled: boolean): 'minimap' | 'hoyolab' | null {
  return hoyolabEnabled ? 'hoyolab' : minimapEnabled ? 'minimap' : null;
}

export function minimapTrackingStatus(minimap: MinimapState): string {
  if (minimap.lost) return '위치를 잃었습니다 · 큰 지도를 다시 열어야 합니다';
  if (minimap.calibrating) return '맞추는 중입니다 · 아래에서 크기를 조절해야 합니다';
  if (minimap.tracking) return '정상적으로 따라가고 있습니다';
  if (minimap.anchored) return '기준을 잡았습니다 · 미니맵을 기다리는 중';
  return '아직 기준이 없습니다 · 큰 지도를 한 번 열어야 합니다';
}

export function hoyolabMapStateLabel(status: HoyolabMapState, captureStarted: boolean): string {
  if (!status.enabled) return '꺼짐';
  if (!status.open) return '아직 안 열림';
  if (!status.visible) return captureStarted ? '큰 지도 보는 중이라 숨김' : '지도창 열기를 누르거나 캡처를 시작하면 표시됩니다';
  if (!status.follow) return '플레이어 위치/중심 추적 꺼짐';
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
