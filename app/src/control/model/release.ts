// release(패키징) 빌드에서는 개발용 엔진 상태 표시를 숨긴다.
// 개발 실행(npm start)과 fixture/selftest에서는 그대로 노출해 진단을 유지한다.
import { useEffect, useState } from 'react';
import { bridge } from '../../bridge';

/** app:info 응답에서 release 플래그를 꺼낸다. boolean이 아니면 null. */
export function parseReleaseFlag(info: unknown): boolean | null {
  if (!info || typeof info !== 'object') return null;
  const release = (info as { release?: unknown }).release;
  return typeof release === 'boolean' ? release : null;
}

interface DisposeToken { disposed: boolean }

function disposeToken(token: DisposeToken): void {
  token.disposed = true;
}

async function detectReleaseMode(applyRelease: (value: boolean) => void, token: DisposeToken): Promise<void> {
  try {
    const info = await bridge.invoke<{ release?: unknown }>('app:info');
    const release = parseReleaseFlag(info);
    if (!token.disposed && release !== null) applyRelease(release);
  } catch {
    // 앱 정보를 읽지 못하면 release 기본값(숨김)을 유지한다.
  }
}

/**
 * electron-builder로 패키징된 release 빌드인지 확인한다.
 * 초기값은 true(숨김) — release에서 개발용 엔진 상태가 잠깐 깜빡이지 않게 한다.
 */
export function useReleaseMode(): boolean {
  const [release, setRelease] = useState(true);
  useEffect(() => {
    const token: DisposeToken = { disposed: false };
    void detectReleaseMode(setRelease, token);
    return disposeToken.bind(null, token);
  }, []);
  return release;
}
