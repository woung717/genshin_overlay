// 앱 업데이트 섹션의 순수 상태 전이·표시 계산.
export interface UpdateAssetView { name: string; size: number; hasDigest: boolean }
export interface UpdateLatestView {
  tag: string; version: string; name: string; notes: string; url: string;
  publishedAt: string | null; asset: UpdateAssetView | null;
}
export interface UpdateCheckView {
  ok: boolean; current: string; latest: UpdateLatestView | null;
  updateAvailable: boolean; downloaded?: boolean; error?: string;
}
export interface UpdateStatusView {
  current: string; phase: 'idle' | 'downloading' | 'downloaded' | 'error';
  receivedBytes: number; totalBytes: number; path: string; error: string;
  downloadedTag: string | null; updateAvailable: boolean;
}

export interface UpdateUiState {
  current: string | null;
  latest: UpdateLatestView | null;
  updateAvailable: boolean;
  checking: boolean;
  checkError: string;
  checkedAt: string;
  dl: UpdateStatusView | null;
  message: string;
  failed: boolean;
}

export const INITIAL_UPDATE_UI: UpdateUiState = {
  current: null, latest: null, updateAvailable: false, checking: false,
  checkError: '', checkedAt: '', dl: null, message: '', failed: false,
};

export type UpdateAction =
  | { type: 'checkStart' }
  | { type: 'checkResult'; result: UpdateCheckView; checkedAt: string }
  | { type: 'checkFail'; message: string }
  | { type: 'status'; status: UpdateStatusView }
  | { type: 'downloadBegin' }
  | { type: 'message'; message: string; failed: boolean }
  | { type: 'setFailed'; failed: boolean }
  | { type: 'cancel' };

function applyCheckResult(state: UpdateUiState, result: UpdateCheckView, checkedAt: string): UpdateUiState {
  const current = typeof result.current === 'string' ? result.current : state.current;
  const checkError = result.ok ? '' : (result.error ?? '확인에 실패했습니다.');
  return {
    ...state,
    current,
    latest: result.latest ?? null,
    updateAvailable: result.updateAvailable === true,
    checkError,
    checkedAt,
    checking: false,
  };
}

function applyDownloadStatus(state: UpdateUiState, s: UpdateStatusView): UpdateUiState {
  if (s.phase === 'downloaded') {
    return { ...state, dl: s, failed: false, message: '다운로드와 검증을 마쳤습니다. 아래에서 지금 적용할 수 있습니다.' };
  }
  if (s.phase === 'error') {
    return { ...state, dl: s, failed: true, message: s.error || '다운로드에 실패했습니다. 다시 시도해야 합니다.' };
  }
  return { ...state, dl: s };
}

export function updateReducer(state: UpdateUiState, action: UpdateAction): UpdateUiState {
  switch (action.type) {
    case 'checkStart':
      return { ...state, checking: true, failed: false };
    case 'checkResult':
      return applyCheckResult(state, action.result, action.checkedAt);
    case 'checkFail':
      return { ...state, checking: false, failed: true, checkError: action.message };
    case 'status':
      return applyDownloadStatus(state, action.status);
    case 'downloadBegin':
      return { ...state, failed: false, message: '다운로드를 시작했습니다…' };
    case 'message':
      return { ...state, failed: action.failed, message: action.message };
    case 'setFailed':
      return { ...state, failed: action.failed };
    case 'cancel':
      return { ...state, dl: null, message: '다운로드를 취소했습니다.' };
    default:
      return state;
  }
}

const BYTES_PER_KB = 1024;
const BYTES_PER_MB = BYTES_PER_KB * BYTES_PER_KB;

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '-';
  if (bytes < BYTES_PER_MB) return `${Math.round(bytes / BYTES_PER_KB)}KB`;
  return `${(bytes / BYTES_PER_MB).toFixed(1)}MB`;
}

export function updateProgress(dl: UpdateStatusView | null): number {
  return dl && dl.totalBytes > 0 ? Math.min(100, Math.round((dl.receivedBytes / dl.totalBytes) * 100)) : 0;
}

export function formatPublishedDate(latest: UpdateLatestView | null): string {
  return latest?.publishedAt ? new Date(latest.publishedAt).toLocaleDateString() : '';
}
