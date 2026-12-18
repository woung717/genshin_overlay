// main 프로세스의 오류 로깅을 한 곳으로 모은다. selftest/픽스처 경로에서도 동일한 형식으로 남긴다.
import { log, type Db } from '../data/db';

export function formatErrorDetail(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const lines = [error.stack ?? error.message];
  if (error.cause !== undefined) lines.push(`Caused by: ${formatErrorDetail(error.cause)}`);
  return lines.join('\n');
}

export function reportError(context: string, ...details: unknown[]): void {
  console.error(context, ...details);
}

/** main 경계의 catch에서 전체 스택·cause를 app_log에 한 번만 남긴다. */
export function logFailure(db: Db, level: 'info' | 'warn' | 'error', scope: string, context: string, error: unknown): void {
  log(db, level, scope, context, formatErrorDetail(error));
}

/** IPC/핸들러 catch에서 사용자용 짧은 메시지는 유지하고 전체 스택·cause는 app_log에 한 번만 남긴다. */
export function logIpcFailure(db: Db, scope: string, channel: string, error: unknown): void {
  logFailure(db, 'error', scope, `${channel} 실패`, error);
}
