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
    ? '지도 창이 게임 화면 왼쪽에 붙어서 따라다녀요. 큰 지도를 열면 숨겨져요.'
    : '지도 창 따라다니기를 껐어요.');
}

export function interpretHoyolabOpenManager(response: unknown): HoyolabActionResult {
  const failure = responseFailure(response, 'HoYoLAB 관리 창을 열지 못했습니다.');
  if (failure) return failureOutcome(failure);
  return successOutcome('HoYoLAB 지도 페이지를 일반 관리 창으로 열었어요. 같은 페이지라 로그인 상태와 지도가 그대로 이어져요.');
}

export function interpretHoyolabToggle(response: unknown): HoyolabActionResult {
  const failure = responseFailure(response, '지도 창 전환 실패');
  if (failure) return failureOutcome(failure);
  const rec = responseRecord(response);
  return successOutcome(rec && rec.enabled === true
    ? '지도 창을 열었어요. 켜져 있는 동안에는 미니맵 마커 대신 이 지도 창이 보여요.'
    : 'HoYoLAB 지도 창을 껐어요. 미니맵 마커가 다시 보여요.');
}

export function interpretHoyolabInteraction(response: unknown): HoyolabActionResult {
  const failure = responseFailure(response, '조작 모드 전환 실패');
  if (failure) return failureOutcome(failure);
  const rec = responseRecord(response);
  return successOutcome(rec && rec.interaction === true
    ? '이제 지도 창을 직접 만질 수 있어요 (2분 동안). 로그인·검색·이동을 해보세요.'
    : '다시 플레이 모드예요. 지도 창을 눌러도 게임 화면이 벗어나지 않아요.');
}

export function interpretHoyolabFocus(response: unknown): HoyolabActionResult {
  const rec = responseRecord(response);
  if (rec && rec.ok === true) return successOutcome('지도를 내 위치로 옮겼어요.');
  const reason = rec ? rec.reason : undefined;
  const error = rec ? rec.error : undefined;
  const message = typeof reason === 'string' && reason ? reason
    : typeof error === 'string' && error ? error
      : '아직 내 위치를 찾지 못했어요. 게임에서 큰 지도를 한 번 열어 보세요.';
  return failureOutcome(message);
}

export function interpretHoyolabAccount(response: unknown): HoyolabActionResult {
  const rec = responseRecord(response);
  if (rec && rec.ok === true && typeof rec.account === 'string' && rec.account) {
    const name = typeof rec.name === 'string' && rec.name ? `${rec.name} (${rec.account})` : rec.account;
    return successOutcome(`HoYoLAB 로그인됨: ${name}`);
  }
  const error = rec && typeof rec.error === 'string' && rec.error ? rec.error : 'HoYoLAB에 로그인되어 있지 않습니다.';
  return failureOutcome(error);
}

export function interpretHoyolabResetBounds(response: unknown): HoyolabActionResult {
  const rec = responseRecord(response);
  if (rec && rec.ok === true) return successOutcome('지도 창 위치와 크기를 기본값으로 돌렸어요.');
  const error = rec && typeof rec.error === 'string' && rec.error ? rec.error : '창 위치 초기화 실패';
  return failureOutcome(error);
}

export function interpretHoyolabReload(response: unknown): HoyolabActionResult {
  const rec = responseRecord(response);
  if (rec && rec.ok === true) return successOutcome('지도를 새로고침했어요.');
  const error = rec && typeof rec.error === 'string' && rec.error ? rec.error : '새로고침 실패';
  return failureOutcome(error);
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

export const requestHoyolabInteraction = (invoke: ActionInvoke, current: boolean): Promise<HoyolabActionResult> =>
  requestHoyolabAction(invoke, 'hoyolab_map:interaction', { enabled: !current }, interpretHoyolabInteraction, '조작 모드 실패');

export const requestHoyolabFocus = (invoke: ActionInvoke): Promise<HoyolabActionResult> =>
  requestHoyolabAction(invoke, 'hoyolab_map:focus_now', undefined, interpretHoyolabFocus, '지도 이동 실패');

export const requestHoyolabAccount = (invoke: ActionInvoke): Promise<HoyolabActionResult> =>
  requestHoyolabAction(invoke, 'hoyolab_map:account', undefined, interpretHoyolabAccount, '로그인 확인 실패');

export const requestHoyolabResetBounds = (invoke: ActionInvoke): Promise<HoyolabActionResult> =>
  requestHoyolabAction(invoke, 'hoyolab_map:reset_bounds', undefined, interpretHoyolabResetBounds, '창 위치 초기화 실패');

export const requestHoyolabReload = (invoke: ActionInvoke): Promise<HoyolabActionResult> =>
  requestHoyolabAction(invoke, 'hoyolab_map:reload', undefined, interpretHoyolabReload, '새로고침 실패');
