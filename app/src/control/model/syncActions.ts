// HoYoLAB 연동 액션의 응답 해석과 예외 변환(순수 함수).
import { exceptionOutcome, responseRecord, type ActionInvoke } from './controlActions';

export interface SyncFollowOutcome {
  ok: boolean;
  enabled?: boolean;
  message: string;
}

export function interpretSyncFollowResponse(response: unknown): SyncFollowOutcome {
  const rec = responseRecord(response);
  if (!rec || rec.ok !== true || 'error' in rec) {
    const error = rec && typeof rec.error === 'string' && rec.error ? rec.error : null;
    const reason = rec && typeof rec.reason === 'string' && rec.reason ? rec.reason : null;
    return { ok: false, message: error ?? reason ?? '자동 따라가기 설정 실패' };
  }
  const enabled = rec.enabled === true;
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
