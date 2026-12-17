// HoYoLAB 동기화 트랜스포트 호출 타임아웃/오류 기록 헬퍼.
export type TimeoutResult<T> =
  | { timeout: true }
  | { timeout: false; value: T | null; error?: unknown };

export function callTransportWithTimeout<T>(
  call: () => Promise<T | null>,
  timeoutMs: number,
  onFailure: (error: unknown) => void,
): Promise<TimeoutResult<T>> {
  let pending: Promise<T | null>;
  try {
    pending = Promise.resolve(call());
  } catch (error) {
    onFailure(error);
    return Promise.resolve({ timeout: false, value: null, error });
  }
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve({ timeout: true });
    }, timeoutMs);
    pending.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ timeout: false, value });
      },
      (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        onFailure(error);
        resolve({ timeout: false, value: null, error });
      },
    );
  });
}

export function positivePageMapId(value: unknown): number | null {
  return Number.isSafeInteger(value) && Number(value) > 0 ? Number(value) : null;
}
