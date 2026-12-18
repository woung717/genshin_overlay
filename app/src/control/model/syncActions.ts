// HoYoLAB 연동 액션의 응답 해석과 예외 변환(순수 함수).
import { exceptionOutcome, responseFailure, responseRecord, type ActionInvoke } from './controlActions';

export interface SyncFollowOutcome {
  ok: boolean;
  enabled?: boolean;
  message: string;
}

export function interpretSyncFollowResponse(response: unknown): SyncFollowOutcome {
  const failure = responseFailure(response, '자동 따라가기 설정 실패', true);
  if (failure) return { ok: false, message: failure };
  const rec = responseRecord(response);
  const enabled = rec?.enabled === true;
  return {
    ok: true,
    enabled,
    message: enabled
      ? '게임 위치를 HoYoLAB 지도에 자동으로 따라가게 했어요.'
      : '자동 따라가기를 껐어요.',
  };
}

export async function requestSyncFollow(invoke: ActionInvoke, enabled: boolean): Promise<SyncFollowOutcome> {
  try {
    return interpretSyncFollowResponse(await invoke('sync:follow', { enabled }));
  } catch (error) {
    const outcome = exceptionOutcome('설정 실패', error);
    return { ok: false, message: outcome.message };
  }
}
