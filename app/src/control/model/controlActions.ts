// control 훅들의 IPC 응답 해석에 공통으로 쓰는 순수 헬퍼.
export type ActionInvoke = (channel: string, payload?: unknown) => Promise<unknown>;

export interface ActionOutcome {
  failed: boolean;
  message: string;
}

export function successOutcome(message: string): ActionOutcome {
  return { failed: false, message };
}

export function failureOutcome(message: string): ActionOutcome {
  return { failed: true, message };
}

export function exceptionOutcome(prefix: string, error: unknown): ActionOutcome {
  return failureOutcome(`${prefix}: ${String(error)}`);
}

export function responseRecord(response: unknown): Record<string, unknown> | null {
  if (!response || typeof response !== 'object' || Array.isArray(response)) return null;
  return response as Record<string, unknown>;
}

function textField(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === 'string' && value ? value : null;
}

function errorOrReason(record: Record<string, unknown>, fallback: string): string {
  const error = textField(record, 'error');
  if (error) return error;
  const reason = textField(record, 'reason');
  if (reason) return reason;
  return fallback;
}

/** 응답이 없거나 실패/오류 봉투면 오류 문구를 돌려준다. requireOk면 ok===true도 요구한다. */
export function responseFailure(response: unknown, fallback: string, requireOk = false): string | null {
  const rec = responseRecord(response);
  if (!rec) return fallback;
  if (rec.ok === false) return errorOrReason(rec, fallback);
  if (requireOk && rec.ok !== true) return errorOrReason(rec, fallback);
  if ('error' in rec) return textField(rec, 'error') ?? fallback;
  if (typeof rec.reason === 'string' && rec.reason && rec.ok !== true) return rec.reason;
  return null;
}

/** 실패/오류 봉투일 때만 오류 문구를 돌려준다. boolean/원시값 같은 비-봉투 성공 응답은 null. */
export function responseEnvelopeFailure(response: unknown, fallback: string): string | null {
  if (!responseRecord(response)) return null;
  return responseFailure(response, fallback);
}

/** fire-and-forget IPC 호출의 실패(거부/오류 봉투)를 공통 형식의 문구로 변환한다. */
export async function invokeFailureMessage(
  invoke: ActionInvoke,
  channel: string,
  payload: unknown,
  fallback: string,
): Promise<string | null> {
  try {
    return responseEnvelopeFailure(await invoke(channel, payload), fallback);
  } catch (error) {
    return `${fallback}: ${String(error)}`;
  }
}
