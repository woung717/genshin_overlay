import React from 'react';
import {
  formatBytes, formatPublishedDate, updateProgress,
  type UpdateLatestView, type UpdateStatusView,
} from './model/updateSectionState';
import { useUpdateSection, type UpdateSectionApi } from './hooks/useUpdateSection';
import HelpTip from './HelpTip';

function isDownloadPhase(dl: UpdateStatusView | null, phase: UpdateStatusView['phase']): boolean {
  if (!dl) return false;
  return dl.phase === phase;
}

function formatUpdateMeta(current: string | null, checkedAt: string): string {
  const parts: string[] = [];
  if (current) parts.push(`v${current}`);
  if (checkedAt) parts.push(`마지막 확인 ${checkedAt}`);
  return parts.join(' · ');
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
    <div className="row row-wrap update-actions">
      <button type="button" className="btn btn-secondary btn-sm" disabled={checking || downloading} onClick={() => void checkNow()}>
        {checkLabel}
      </button>
      {showDownload && (
        <button type="button" className="btn btn-primary btn-sm" onClick={() => void startDownload()}>다운로드 및 업데이트</button>
      )}
      {downloading && (
        <button type="button" className="btn btn-danger btn-sm" onClick={() => void cancelDownload()}>다운로드 취소</button>
      )}
      {downloaded && (
        <button type="button" className="btn btn-primary btn-sm" onClick={() => void applyDownload()}>지금 적용하고 재시작</button>
      )}
      {latest && (
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void openRelease()}>릴리즈 페이지 열기</button>
      )}
    </div>
  );
}

function UpdateStatusMessage({ message, failed }: { message: string; failed: boolean }): React.ReactElement | null {
  if (!message && !failed) return null;
  return <div role="status" className={`status-line${failed ? ' status-error' : ' status-ok'}`}>{message}</div>;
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
  if (checking) return <p className="update-message muted">최신 버전을 확인하는 중…</p>;
  if (checkError) {
    return (
      <p role="alert" className={`update-message${failed ? ' status-error' : ' status-warn'}`}>
        버전 정보를 가져오지 못했습니다{checkError ? ` (${checkError})` : ''}. 인터넷 연결을 확인한 뒤 다시 시도해야 합니다.
      </p>
    );
  }
  if (!latest) return <></>;
  if (!updateAvailable) {
    return <p className="update-message status-ok">최신 버전입니다 (v{latest.version}).</p>;
  }
  return (
    <div className="update-available">
      <div className="update-available-title">
        새 버전 v{latest.version}이 있습니다
        <span className="update-available-meta">
          {published ? ` · ${published} 게시` : ''}{latest.asset ? ` · ${formatBytes(latest.asset.size)}` : ''}
        </span>
      </div>
      {latest.notes && <pre className="code-block">{latest.notes}</pre>}
      {!latest.asset && (
        <p className="micro" style={{ margin: '6px 0 0' }}>
          이 플랫폼용 다운로드 파일이 없습니다. 릴리즈 페이지에서 받아야 합니다.
        </p>
      )}
    </div>
  );
}

function UpdateDownloadStatus({ dl, progress }: { dl: UpdateStatusView | null; progress: number }): React.ReactElement | null {
  const downloading = dl?.phase === 'downloading';
  const downloaded = dl?.phase === 'downloaded';
  if (downloading && dl) {
    return (
      <div className="update-progress">
        <div className="progress-track"><div className="progress-fill" style={{ width: `${progress}%` }} /></div>
        <div className="micro">
          받는 중… {formatBytes(dl.receivedBytes)}{dl.totalBytes > 0 ? ` / ${formatBytes(dl.totalBytes)} (${progress}%)` : ''}
        </div>
      </div>
    );
  }
  if (downloaded && dl) {
    return (
      <p className="update-message status-ok">
        다운로드 완료{dl.path ? ` · ${dl.path}` : ''}. 지금 적용하면 앱이 다시 실행됩니다.
      </p>
    );
  }
  return null;
}

export function UpdateSectionView({ api }: { api: UpdateSectionApi }): React.ReactElement {
  const { ui, checkNow, startDownload, cancelDownload, applyDownload, openRelease } = api;
  const { current, latest, updateAvailable, checking, checkError, checkedAt, dl, message, failed } = ui;

  const downloading = isDownloadPhase(dl, 'downloading');
  const downloaded = isDownloadPhase(dl, 'downloaded');
  const progress = updateProgress(dl);
  const published = formatPublishedDate(latest);
  const meta = formatUpdateMeta(current, checkedAt);

  return (
    <section className="card update-card">
      <div className="card-head">
        <div className="card-heading">
          <h2 className="card-title">앱 업데이트<HelpTip text="GitHub 릴리즈에서 최신 버전을 확인하고 설치합니다." /></h2>
          {meta && <span className="update-meta">{meta}</span>}
        </div>
        <UpdateActionButtons checking={checking} updateAvailable={updateAvailable} latest={latest} downloading={downloading} downloaded={downloaded} checkNow={checkNow} startDownload={startDownload} cancelDownload={cancelDownload} applyDownload={applyDownload} openRelease={openRelease} />
      </div>
      <UpdateCheckSummary checking={checking} checkError={checkError} failed={failed} latest={latest} updateAvailable={updateAvailable} published={published} />
      <UpdateDownloadStatus dl={dl} progress={progress} />
      <UpdateStatusMessage message={message} failed={failed} />
    </section>
  );
}


export default function UpdateSection(): React.ReactElement {
  const api = useUpdateSection();
  return <UpdateSectionView api={api} />;
}
