/**
 * IPC 핸들러용 경성 마감. 내부 promise가 어떤 이유로든(타임아웃 콜백 오류,
 * 예측 못한 대기) 제한 시간 안에 settle하지 않으면 마감에 오류를 돌려준다.
 * 렌더러가 "HoYoLAB 관리 창 응답 대기 중…"을 영원히 세지 않게 하는 마지막 안전장치다.
 *
 * run()의 결과가 마감 뒤에 도착하면 그대로 버린다 — 적용(덮어쓰기) 계열은
 * 결과 도착 후의 남은 단계가 모두 동기적이므로 도중에 잘리는 부분 업데이트가 없다.
 */
import { log } from '../data/db';
import { S } from '../main-state';

export function withDeadline<T>(
  ms: number,
  label: string,
  run: () => Promise<T>,
  onDeadline?: (ms: number) => void,
): Promise<T | { error: string }> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      onDeadline?.(ms);
      resolve({
        error: `${label}이(가) ${Math.round(ms / 1000)}초 안에 끝나지 않아 중단했습니다. `
          + 'HoYoLAB 관리 창 상태를 확인한 뒤 다시 시도해야 합니다. '
          + '반복되면 설정 창 아래의 진단 로그를 복사해 알려 주시기 바랍니다.',
      });
    }, ms);
    const finish = (result: T | { error: string }): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    void run().then((result) => finish(result), (error) => {
      const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
      if (S.db) {
        try { log(S.db, 'warn', 'ipc', `${label} 실패: ${detail}`); } catch { console.warn(`ipc: ${label} 실패: ${detail}`); }
      }
      finish({ error: String(error) });
    });
  });
}

/** withDeadline 마감 초과를 앱 로그에 남긴다. log() 자체가 실패해도 콘솔로 떨어진다. */
export function deadlineLogged(label: string): (ms: number) => void {
  return (ms) => {
    const message = `${label} 마감 초과(${Math.round(ms / S.MS_PER_SECOND)}초) — 내부 대기가 끝나지 않아 중단했다`;
    try { log(S.db, 'warn', 'sync', message); } catch { console.warn(`sync: ${message}`); }
  };
}

