import React from 'react';
import { colors } from './model/theme';
import {
  formatBytes, formatPublishedDate, updateProgress,
  type UpdateLatestView, type UpdateStatusView,
} from './model/updateSectionState';
import { useUpdateSection } from './hooks/useUpdateSection';

const buttonStyle: React.CSSProperties = {
  cursor: 'pointer', padding: '6px 12px', borderRadius: 8, background: colors.brand,
  color: colors.textOnBrand, border: `1px solid ${colors.brandBorder}`, fontSize: 12,
};
const ghostButtonStyle: React.CSSProperties = {
  cursor: 'pointer', padding: '6px 12px', borderRadius: 8, background: colors.surface,
  color: colors.textSecondary, border: `1px solid ${colors.border}`, fontSize: 12,
};
const dangerButtonStyle: React.CSSProperties = {
  cursor: 'pointer', padding: '6px 12px', borderRadius: 8, background: colors.danger,
  color: colors.textOnBrand, border: `1px solid ${colors.dangerBorder}`, fontSize: 12,
};

function isDownloadPhase(dl: UpdateStatusView | null, phase: UpdateStatusView['phase']): boolean {
  if (!dl) return false;
  return dl.phase === phase;
}

function formatUpdateMeta(current: string | null, checkedAt: string): string {
  let meta = '';
  if (current) meta += ` 지금 버전은 v${current}예요.`;
  if (checkedAt) meta += ` 마지막 확인: ${checkedAt}`;
  return meta;
}

function UpdateActionButtons(props: {
  checking: boolean;
  updateAvailable: boolean;
  latest: UpdateLatestView | null;
  downloading: boolean;
  downloaded: boolean;
  checkNow: () => Promise<void>;
  startDownload: () => Promise<void>;
  cancelDownload: () => Promise<void>;
  applyDownload: () => Promise<void>;
  openRelease: () => Promise<void>;
}): React.ReactElement {
  const {
    checking, updateAvailable, latest, downloading, downloaded,
    checkNow, startDownload, cancelDownload, applyDownload, openRelease,
  } = props;
  const showDownload = Boolean(updateAvailable && latest && latest.asset && !downloading && !downloaded);
  const checkLabel = checking ? '확인 중…' : '최신 버전 확인';
  return (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
      <button type="button" disabled={checking || downloading} onClick={() => void checkNow()} style={ghostButtonStyle}>
        {checkLabel}
      </button>
      {showDownload && (
        <button type="button" onClick={() => void startDownload()} style={buttonStyle}>다운로드 및 업데이트</button>
      )}
      {downloading && (
        <button type="button" onClick={() => void cancelDownload()} style={dangerButtonStyle}>다운로드 취소</button>
      )}
      {downloaded && (
        <button type="button" onClick={() => void applyDownload()} style={buttonStyle}>지금 적용하고 재시작</button>
      )}
      {latest && (
        <button type="button" onClick={() => void openRelease()} style={ghostButtonStyle}>릴리즈 페이지 열기</button>
      )}
    </div>
  );
}

function UpdateStatusMessage({ message, failed }: { message: string; failed: boolean }): React.ReactElement | null {
  if (!message && !failed) return null;
  return <div role="status" style={{ marginTop: 6, color: failed ? colors.danger : colors.brandDark }}>{message}</div>;
}

function UpdateCheckSummary(props: {
  checking: boolean;
  checkError: string;
  failed: boolean;
  latest: UpdateLatestView | null;
  updateAvailable: boolean;
  published: string;
}): React.ReactElement {
  const { checking, checkError, failed, latest, updateAvailable, published } = props;
  return (
    <>
      {checking && <p style={{ color: colors.textMuted, margin: '0 0 8px' }}>최신 버전을 확인하는 중이에요…</p>}
      {!checking && checkError && (
        <p role="alert" style={{ color: failed ? colors.danger : colors.warningText, margin: '0 0 8px' }}>
          버전 정보를 가져오지 못했어요{checkError ? ` (${checkError})` : ''}. 인터넷 연결을 확인한 뒤 다시 눌러 주세요.
        </p>
      )}
      {!checking && !checkError && latest && !updateAvailable && (
        <p style={{ color: colors.brandDark, margin: '0 0 8px' }}>최신 버전입니다 (v{latest.version}).</p>
      )}
      {latest && updateAvailable && (
        <div style={{ marginBottom: 8 }}>
          <div style={{ fontWeight: 700, color: colors.warningText }}>
            새 버전 v{latest.version}이 있어요{published ? ` · ${published} 게시` : ''}
            {latest.asset ? ` · ${formatBytes(latest.asset.size)}` : ''}
          </div>
          {latest.notes && (
            <pre style={{
              margin: '6px 0 0', maxHeight: 140, overflow: 'auto', whiteSpace: 'pre-wrap',
              wordBreak: 'break-word', background: colors.bg, border: `1px solid ${colors.border}`,
              borderRadius: 8, padding: 10, fontSize: 11, lineHeight: 1.5, color: colors.textSecondary,
            }}>{latest.notes}</pre>
          )}
          {!latest.asset && (
            <p style={{ color: colors.textMuted, margin: '6px 0 0' }}>
              이 플랫폼용 다운로드 파일이 릴리즈에 없어요. 릴리즈 페이지를 열어 안내에 따라 받아 주세요.
            </p>
          )}
        </div>
      )}
    </>
  );
}

function UpdateDownloadStatus({ dl, progress }: { dl: UpdateStatusView | null; progress: number }): React.ReactElement | null {
  const downloading = dl?.phase === 'downloading';
  const downloaded = dl?.phase === 'downloaded';
  if (downloading && dl) {
    return (
      <div style={{ marginBottom: 8 }}>
        <div style={{ height: 8, borderRadius: 4, background: colors.border, overflow: 'hidden' }}>
          <div style={{ height: '100%', width: `${progress}%`, background: colors.brand, transition: 'width .3s' }} />
        </div>
        <div style={{ color: colors.textMuted, marginTop: 4 }}>
          받는 중… {formatBytes(dl.receivedBytes)}{dl.totalBytes > 0 ? ` / ${formatBytes(dl.totalBytes)} (${progress}%)` : ''}
        </div>
      </div>
    );
  }
  if (downloaded && dl) {
    return (
      <p style={{ color: colors.brandDark, margin: '0 0 8px' }}>
        다운로드 완료{dl.path ? `: ${dl.path}` : ''}. 지금 적용하면 앱이 종료됐다가 새 버전으로 다시 실행돼요.
      </p>
    );
  }
  return null;
}

export default function UpdateSection(): React.ReactElement {
  const { ui, checkNow, startDownload, cancelDownload, applyDownload, openRelease } = useUpdateSection();
  const { current, latest, updateAvailable, checking, checkError, checkedAt, dl, message, failed } = ui;

  const downloading = isDownloadPhase(dl, 'downloading');
  const downloaded = isDownloadPhase(dl, 'downloaded');
  const progress = updateProgress(dl);
  const published = formatPublishedDate(latest);
  const meta = formatUpdateMeta(current, checkedAt);

  return (
    <section style={{ padding: 18, border: `1px solid ${colors.border}`, borderRadius: 12, background: colors.surface, marginBottom: 20, fontSize: 12 }}>
      <h2 style={{ fontSize: 15, margin: '0 0 4px' }}>앱 업데이트</h2>
      <p style={{ color: colors.textMuted, margin: '0 0 8px' }}>
        GitHub 릴리즈에서 최신 버전을 확인해요. 새 버전이 있으면 여기서 바로 받고 적용할 수 있어요.{meta}
      </p>
      <UpdateCheckSummary checking={checking} checkError={checkError} failed={failed} latest={latest} updateAvailable={updateAvailable} published={published} />
      <UpdateDownloadStatus dl={dl} progress={progress} />
      <UpdateActionButtons checking={checking} updateAvailable={updateAvailable} latest={latest} downloading={downloading} downloaded={downloaded} checkNow={checkNow} startDownload={startDownload} cancelDownload={cancelDownload} applyDownload={applyDownload} openRelease={openRelease} />
      <UpdateStatusMessage message={message} failed={failed} />
    </section>
  );
}
