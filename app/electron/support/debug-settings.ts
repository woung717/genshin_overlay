// 진단용 설정. 기본값은 안전한 쪽(오버레이 캡처 제외)으로 둔다.
// 이 파일은 main 프로세스와 테스트가 함께 쓰는 순수 헬퍼만 둔다.

/** 오버레이 창을 스크린샷/화면 녹화에 포함할지 저장하는 설정 키. */
export const CAPTURE_OVERLAY_SETTING = 'debug.captureOverlay';

/**
 * `debug:capture_overlay` IPC payload를 해석한다.
 * 명시적인 boolean만 설정 변경으로 인정하고, 그 외에는 현재값 조회(null)로 본다.
 */
export function parseCaptureOverlayPayload(payload: unknown): boolean | null {
  if (!payload || typeof payload !== 'object') return null;
  const enabled = (payload as { enabled?: unknown }).enabled;
  return typeof enabled === 'boolean' ? enabled : null;
}


/** 오류 외 진단 로그(info/warn)를 저장할지 결정하는 설정 키. */
export const SAVE_LOGS_SETTING = 'debug.saveLogs';

/** `debug:save_logs` IPC payload 해석. boolean일 때만 설정 변경으로 본다. */
export function parseSaveLogsPayload(payload: unknown): boolean | null {
  if (!payload || typeof payload !== 'object') return null;
  const enabled = (payload as { enabled?: unknown }).enabled;
  return typeof enabled === 'boolean' ? enabled : null;
}
