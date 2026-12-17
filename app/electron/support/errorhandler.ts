// main 프로세스의 오류 로깅을 한 곳으로 모은다. selftest/픽스처 경로에서도 동일한 형식으로 남긴다.
export function reportError(context: string, ...details: unknown[]): void {
  console.error(context, ...details);
}
