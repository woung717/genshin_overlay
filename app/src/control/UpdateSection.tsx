// 앱 업데이트: GitHub Release의 최신 버전을 확인하고, 있으면 다운로드·적용한다.
// 브라우저 확장은 자동 업데이트가 안 되므로(Sync 섹션에서 버전 일치만 표시) 여기서는
// 앱 본체만 다룬다. 다운로드 진행 상태는 메인(update:status)을 폴링한다.
import React, { useEffect, useRef, useState } from 'react';
import { bridge } from '../bridge';

interface UpdateAssetView { name: string; size: number; hasDigest: boolean }
interface UpdateLatestView {
  tag: string; version: string; name: string; notes: string; url: string;
  publishedAt: string | null; asset: UpdateAssetView | null;
}
interface UpdateCheckView {
  ok: boolean; current: string; latest: UpdateLatestView | null;
  updateAvailable: boolean; downloaded?: boolean; error?: string;
}
interface UpdateStatusView {
  current: string; phase: 'idle' | 'downloading' | 'downloaded' | 'error';
  receivedBytes: number; totalBytes: number; path: string; error: string;
  downloadedTag: string | null; updateAvailable: boolean;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '-';
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

const buttonStyle: React.CSSProperties = {
  cursor: 'pointer', padding: '6px 12px', borderRadius: 8, background: '#0e7a5f',
  color: '#ffffff', border: '1px solid rgba(14,122,95,0.45)', fontSize: 12,
};
const ghostButtonStyle: React.CSSProperties = {
  cursor: 'pointer', padding: '6px 12px', borderRadius: 8, background: '#ffffff',
  color: '#33433c', border: '1px solid #dde3df', fontSize: 12,
};
const dangerButtonStyle: React.CSSProperties = {
  cursor: 'pointer', padding: '6px 12px', borderRadius: 8, background: '#b42318',
  color: '#ffffff', border: '1px solid rgba(180,35,24,0.4)', fontSize: 12,
};

export default function UpdateSection(): React.ReactElement {
  const [current, setCurrent] = useState<string | null>(null);
  const [latest, setLatest] = useState<UpdateLatestView | null>(null);
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState('');
  const [checkedAt, setCheckedAt] = useState('');
  const [dl, setDl] = useState<UpdateStatusView | null>(null);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const pollRef = useRef<ReturnType<typeof setInterval> | undefined>(undefined);

  const applyCheck = (r: UpdateCheckView | null): void => {
    if (!r) return;
    if (typeof r.current === 'string') setCurrent(r.current);
    setLatest(r.latest ?? null);
    setUpdateAvailable(r.updateAvailable === true);
    setCheckError(r.ok ? '' : (r.error ?? '확인에 실패했어요.'));
    setCheckedAt(new Date().toLocaleTimeString());
  };

  const check = async (force: boolean): Promise<void> => {
    setChecking(true);
    setFailed(false);
    try {
      applyCheck(await bridge.invoke<UpdateCheckView>('update:check', { force }));
    } catch (e) {
      setFailed(true);
      setCheckError('확인 실패: ' + String(e));
    } finally {
      setChecking(false);
    }
  };

  const stopPolling = (): void => {
    if (pollRef.current !== undefined) { clearInterval(pollRef.current); pollRef.current = undefined; }
  };

  const pollStatus = async (): Promise<void> => {
    try {
      const s = await bridge.invoke<UpdateStatusView>('update:status');
      setDl(s);
      if (s.phase !== 'downloading') stopPolling();
      if (s.phase === 'downloaded') {
        setFailed(false);
        setMessage('다운로드와 검증을 마쳤어요. 아래에서 지금 적용할 수 있어요.');
      } else if (s.phase === 'error') {
        stopPolling();
        setFailed(true);
        setMessage(s.error || '다운로드에 실패했어요. 다시 시도해 주세요.');
      }
    } catch {
      stopPolling();
    }
  };

  const startPolling = (): void => {
    stopPolling();
    void pollStatus();
    pollRef.current = setInterval(() => { void pollStatus(); }, 700);
  };

  useEffect(() => {
    void check(false);
    return () => stopPolling();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const download = async (): Promise<void> => {
    setFailed(false);
    setMessage('다운로드를 시작했어요…');
    try {
      const r = await bridge.invoke<{ ok?: boolean; error?: string }>('update:download');
      if (r?.error || r?.ok === false) {
        setFailed(true);
        setMessage(r?.error ?? '다운로드를 시작하지 못했어요.');
        return;
      }
      startPolling();
    } catch (e) {
      setFailed(true);
      setMessage('다운로드 실패: ' + String(e));
    }
  };

  const cancel = async (): Promise<void> => {
    try { await bridge.invoke('update:cancel'); } catch { /* 폴링이 상태를 맞춘다 */ }
    stopPolling();
    setDl(null);
    setMessage('다운로드를 취소했어요.');
  };

  const apply = async (): Promise<void> => {
    if (!window.confirm('앱을 종료하고 새 버전을 적용한 뒤 다시 실행할게요.\n계속할까요?')) return;
    setFailed(false);
    try {
      const r = await bridge.invoke<{ ok?: boolean; error?: string }>('update:apply');
      if (r?.error || r?.ok === false) {
        setFailed(true);
        setMessage(r?.error ?? '적용을 시작하지 못했어요.');
        return;
      }
      setMessage('앱을 종료하고 업데이트를 적용한 뒤 다시 실행할게요. 잠시 기다려 주세요.');
    } catch (e) {
      setFailed(true);
      setMessage('적용 실패: ' + String(e));
    }
  };

  const openRelease = async (): Promise<void> => {
    try { await bridge.invoke('update:open_release'); }
    catch (e) { setFailed(true); setMessage('릴리즈 페이지를 열지 못했어요: ' + String(e)); }
  };

  const downloading = dl?.phase === 'downloading';
  const downloaded = dl?.phase === 'downloaded';
  const progress = dl && dl.totalBytes > 0 ? Math.min(100, Math.round((dl.receivedBytes / dl.totalBytes) * 100)) : 0;
  const published = latest?.publishedAt ? new Date(latest.publishedAt).toLocaleDateString() : '';

  return (
    <section style={{ padding: 18, border: '1px solid #dde3df', borderRadius: 12, background: '#ffffff', marginBottom: 20, fontSize: 12 }}>
      <h2 style={{ fontSize: 15, margin: '0 0 4px' }}>앱 업데이트</h2>
      <p style={{ color: '#5b6b63', margin: '0 0 8px' }}>
        GitHub 릴리즈에서 최신 버전을 확인해요. 새 버전이 있으면 여기서 바로 받고 적용할 수 있어요.
        {current ? ` 지금 버전은 v${current}예요.` : ''}
        {checkedAt ? ` 마지막 확인: ${checkedAt}` : ''}
      </p>

      {checking && <p style={{ color: '#5b6b63', margin: '0 0 8px' }}>최신 버전을 확인하는 중이에요…</p>}
      {!checking && checkError && (
        <p role="alert" style={{ color: failed ? '#b42318' : '#92580a', margin: '0 0 8px' }}>
          버전 정보를 가져오지 못했어요{checkError ? ` (${checkError})` : ''}. 인터넷 연결을 확인한 뒤 다시 눌러 주세요.
        </p>
      )}
      {!checking && !checkError && latest && !updateAvailable && (
        <p style={{ color: '#0b7a55', margin: '0 0 8px' }}>최신 버전입니다 (v{latest.version}).</p>
      )}

      {latest && updateAvailable && (
        <div style={{ marginBottom: 8 }}>
          <div style={{ fontWeight: 700, color: '#92580a' }}>
            새 버전 v{latest.version}이 있어요{published ? ` · ${published} 게시` : ''}
            {latest.asset ? ` · ${formatBytes(latest.asset.size)}` : ''}
          </div>
          {latest.notes && (
            <pre style={{
              margin: '6px 0 0', maxHeight: 140, overflow: 'auto', whiteSpace: 'pre-wrap',
              wordBreak: 'break-word', background: '#f4f6f5', border: '1px solid #dde3df',
              borderRadius: 8, padding: 10, fontSize: 11, lineHeight: 1.5, color: '#33433c',
            }}>{latest.notes}</pre>
          )}
          {!latest.asset && (
            <p style={{ color: '#5b6b63', margin: '6px 0 0' }}>
              이 플랫폼용 다운로드 파일이 릴리즈에 없어요. 릴리즈 페이지를 열어 안내에 따라 받아 주세요.
            </p>
          )}
        </div>
      )}

      {downloading && dl && (
        <div style={{ marginBottom: 8 }}>
          <div style={{ height: 8, borderRadius: 4, background: '#dde3df', overflow: 'hidden' }}>
            <div style={{ height: '100%', width: `${progress}%`, background: '#0e7a5f', transition: 'width .3s' }} />
          </div>
          <div style={{ color: '#5b6b63', marginTop: 4 }}>
            받는 중… {formatBytes(dl.receivedBytes)}{dl.totalBytes > 0 ? ` / ${formatBytes(dl.totalBytes)} (${progress}%)` : ''}
          </div>
        </div>
      )}
      {downloaded && dl && (
        <p style={{ color: '#0b7a55', margin: '0 0 8px' }}>
          다운로드 완료{dl.path ? `: ${dl.path}` : ''}. 지금 적용하면 앱이 종료됐다가 새 버전으로 다시 실행돼요.
        </p>
      )}

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button type="button" disabled={checking || downloading} onClick={() => void check(true)} style={ghostButtonStyle}>
          {checking ? '확인 중…' : '최신 버전 확인'}
        </button>
        {updateAvailable && latest?.asset && !downloading && !downloaded && (
          <button type="button" onClick={() => void download()} style={buttonStyle}>다운로드 및 업데이트</button>
        )}
        {downloading && (
          <button type="button" onClick={() => void cancel()} style={dangerButtonStyle}>다운로드 취소</button>
        )}
        {downloaded && (
          <button type="button" onClick={() => void apply()} style={buttonStyle}>지금 적용하고 재시작</button>
        )}
        {latest && (
          <button type="button" onClick={() => void openRelease()} style={ghostButtonStyle}>릴리즈 페이지 열기</button>
        )}
      </div>
      {(message || failed) && (
        <div role="status" style={{ marginTop: 6, color: failed ? '#b42318' : '#0b7a55' }}>{message}</div>
      )}
    </section>
  );
}
