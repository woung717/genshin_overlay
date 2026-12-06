// release(패키징) 빌드에서는 개발용 엔진 상태 표시를 숨긴다.
// 개발 실행(npm start)과 fixture/selftest에서는 그대로 노출해 진단을 유지한다.
import { useEffect, useState } from 'react';
import { bridge } from '../bridge';

/**
 * electron-builder로 패키징된 release 빌드인지 확인한다.
 * 초기값은 true(숨김) — release에서 개발용 엔진 상태가 잠깐 깜빡이지 않게 한다.
 */
export function useReleaseMode(): boolean {
  const [release, setRelease] = useState(true);
  useEffect(() => {
    let disposed = false;
    void bridge.invoke<{ release?: unknown }>('app:info')
      .then((info) => {
        if (!disposed && typeof info?.release === 'boolean') setRelease(info.release);
      })
      .catch(() => undefined);
    return () => { disposed = true; };
  }, []);
  return release;
}
