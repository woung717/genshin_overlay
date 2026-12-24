// HoYoLAB 지도 창 섹션의 IPC 액션: 응답 해석과 예외 변환을 순수 함수로 분리.
import {
  exceptionOutcome, failureOutcome, responseFailure, responseRecord, successOutcome,
  type ActionInvoke, type ActionOutcome,
} from './controlActions';

export type HoyolabActionResult = ActionOutcome;

export function interpretHoyolabFollow(response: unknown): HoyolabActionResult {
  const failure = responseFailure(response, '위치 추적 설정 실패', true);
  if (failure) return failureOutcome(failure);
  const rec = responseRecord(response);
  const follow = rec ? rec.follow === true : false;
  return successOutcome(follow
    ? '지도 안의 플레이어 위치와 중심을 자동으로 추적합니다.'
    : '지도 안의 플레이어 위치/중심 추적을 껐습니다.');
}

export function interpretHoyolabOpenManager(response: unknown): HoyolabActionResult {
  const failure = responseFailure(response, 'HoYoLAB 관리 창을 열지 못했습니다.', true);
  if (failure) return failureOutcome(failure);
  return successOutcome('HoYoLAB 지도 페이지를 일반 관리 창으로 열었습니다. 같은 페이지라 로그인 상태와 지도가 그대로 이어집니다.');
}

export function interpretHoyolabToggle(response: unknown): HoyolabActionResult {
  const failure = responseFailure(response, '지도 창 전환 실패', true);
  if (failure) return failureOutcome(failure);
  const rec = responseRecord(response);
  return successOutcome(rec && rec.enabled === true
    ? '지도 창을 열었습니다. 켜져 있는 동안에는 미니맵 마커 대신 이 지도 창이 표시됩니다.'
    : 'HoYoLAB 지도 창을 껐습니다. 미니맵 마커가 다시 표시됩니다.');
}

export function interpretHoyolabFocus(response: unknown): HoyolabActionResult {
  const failure = responseFailure(response, '아직 내 위치를 찾지 못했습니다. 게임에서 큰 지도를 한 번 열어야 합니다.', true);
  if (failure) return failureOutcome(failure);
  return successOutcome('지도를 내 위치로 옮겼습니다.');
}

export function interpretHoyolabAccount(response: unknown): HoyolabActionResult {
  const failure = responseFailure(response, 'HoYoLAB에 로그인되어 있지 않습니다.', true);
  if (failure) return failureOutcome(failure);
  const rec = responseRecord(response);
  if (rec && typeof rec.account === 'string' && rec.account) {
    const name = typeof rec.name === 'string' && rec.name ? `${rec.name} (${rec.account})` : rec.account;
    return successOutcome(`HoYoLAB 로그인됨: ${name}`);
  }
  return failureOutcome('HoYoLAB에 로그인되어 있지 않습니다.');
}

export function interpretHoyolabResetBounds(response: unknown): HoyolabActionResult {
  const failure = responseFailure(response, '창 위치 초기화 실패', true);
  if (failure) return failureOutcome(failure);
  return successOutcome('지도 창 위치와 크기를 기본값으로 초기화했습니다.');
}

export function interpretHoyolabReload(response: unknown): HoyolabActionResult {
  const failure = responseFailure(response, '새로고침 실패', true);
  if (failure) return failureOutcome(failure);
  return successOutcome('지도를 새로고침했습니다.');
}

export async function requestHoyolabAction(
  invoke: ActionInvoke,
  channel: string,
  payload: unknown,
  interpret: (response: unknown) => HoyolabActionResult,
  catchPrefix: string,
): Promise<HoyolabActionResult> {
  try {
    return interpret(await invoke(channel, payload));
  } catch (error) {
    return exceptionOutcome(catchPrefix, error);
  }
}

export const requestHoyolabFollow = (invoke: ActionInvoke, enabled: boolean): Promise<HoyolabActionResult> =>
  requestHoyolabAction(invoke, 'hoyolab_map:follow', { enabled }, interpretHoyolabFollow, '위치 추적 설정 실패');

export const requestHoyolabOpenManager = (invoke: ActionInvoke): Promise<HoyolabActionResult> =>
  requestHoyolabAction(invoke, 'hoyolab_manager:open', undefined, interpretHoyolabOpenManager, 'HoYoLAB 관리 창 열기 실패');

export const requestHoyolabToggle = (invoke: ActionInvoke, enabled: boolean): Promise<HoyolabActionResult> =>
  requestHoyolabAction(invoke, 'hoyolab_map:toggle', { enabled }, interpretHoyolabToggle, '설정 실패');

export const requestHoyolabFocus = (invoke: ActionInvoke): Promise<HoyolabActionResult> =>
  requestHoyolabAction(invoke, 'hoyolab_map:focus_now', undefined, interpretHoyolabFocus, '지도 이동 실패');

export const requestHoyolabAccount = (invoke: ActionInvoke): Promise<HoyolabActionResult> =>
  requestHoyolabAction(invoke, 'hoyolab_map:account', undefined, interpretHoyolabAccount, '로그인 확인 실패');

export const requestHoyolabResetBounds = (invoke: ActionInvoke): Promise<HoyolabActionResult> =>
  requestHoyolabAction(invoke, 'hoyolab_map:reset_bounds', undefined, interpretHoyolabResetBounds, '창 위치 초기화 실패');

export const requestHoyolabReload = (invoke: ActionInvoke): Promise<HoyolabActionResult> =>
  requestHoyolabAction(invoke, 'hoyolab_map:reload', undefined, interpretHoyolabReload, '새로고침 실패');
