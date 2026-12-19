import React, { useEffect, useState } from 'react';
import { bridge } from '../bridge';
import WindowPreview from './WindowPreview';
import { useWindowThumbnails, thumbnailKey } from './hooks/useWindowThumbnails';
import { useApp } from '../store';
import { captureFeedback, type CaptureDiagnostics } from '../../electron/capture/capture-status';
import { colors } from './model/theme';
import { CAPTURE_REFRESH_MS, MS_PER_SECOND } from '../time';
import { responseEnvelopeFailure } from './model/controlActions';
import { Icon } from '../ui/Icon';
import HelpTip from './HelpTip';

export function acceptCapture(d: CaptureDiagnostics): void {
  if (d && typeof d.engineReady === 'boolean' && (d.revision ?? 0) >= (useApp.getState().capture.revision ?? 0)) {
    useApp.setState({ capture: d });
  }
}

function windowStateTags(w: { minimized: boolean; visible: boolean; active?: boolean }): string[] {
  const tags: string[] = [];
  if (w.minimized) tags.push('최소화');
  else if (!w.visible) tags.push('화면 밖');
  if (w.active === false) tags.push('비활성');
  return tags;
}

export default function CaptureControls({ release = true }: { release?: boolean }): React.ReactElement {
  const d = useApp((s) => s.capture);
  const windows = useApp((s) => s.gameWindows);
  const [now, setNow] = useState(Date.now());
  const [previewsEnabled, setPreviewsEnabled] = useState(true);
  const previews = useWindowThumbnails(windows, previewsEnabled);
  const [pending, setPending] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState(false);

  useEffect(() => {
    let disposed = false;
    let busy = false;
    const refresh = async (): Promise<void> => {
      setNow(Date.now());
      if (busy) return;
      busy = true;
      try {
        const next = await bridge.invoke<CaptureDiagnostics>('capture:status');
        if (!disposed) acceptCapture(next);
      } catch {
        if (!disposed) {
          setMessage('앱 상태를 읽지 못했습니다. 설정 창을 다시 열어 주세요.');
          setError(true);
        }
      } finally {
        busy = false;
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), CAPTURE_REFRESH_MS);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, []);

  const act = async (channel: string, label: string, payload?: unknown): Promise<void> => {
    setPending(label);
    setMessage(label + ' 요청 중…');
    setError(false);
    try {
      const r = await bridge.invoke<{ ok?: boolean; error?: string; reason?: string; capture?: CaptureDiagnostics } | boolean | unknown[]>(channel, payload);
      const failure = responseEnvelopeFailure(r, '요청 실패');
      if (failure) throw new Error(failure);
      if (r && typeof r === 'object' && 'capture' in r && r.capture) acceptCapture(r.capture);
      setMessage(
        channel === 'game:window_select'
          ? '창 선택 요청 접수 · 엔진 확인을 기다리는 중입니다.'
          : channel === 'capture:start'
            ? '캡처 시작 요청 접수 · 게임으로 돌아가세요.'
            : channel === 'game:window_list'
              ? '창 목록 새로 고침 요청을 보냈습니다.'
              : label + ' 완료',
      );
    } catch (e) {
      setError(true);
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setPending('');
    }
  };

  useEffect(() => {
    if (d.selection === 'confirmed') {
      setMessage('창 선택 완료 · 캡처 시작을 누른 뒤 게임으로 돌아가세요.');
      setError(false);
    }
    if (d.selection === 'failed') {
      setMessage(d.detail || '창 선택 실패');
      setError(true);
    }
  }, [d.selection]);

  const feedback = captureFeedback(d, now);
  const color = feedback.tone === 'ok' ? colors.brandDark : feedback.tone === 'error' ? colors.danger : colors.warning;
  const primaryBtn: React.CSSProperties = {
    background: colors.brand,
    color: colors.textOnBrand,
    borderColor: colors.brandDark,
  };
  const age = d.lastFrameAt ? Math.max(0, Math.floor((now - d.lastFrameAt) / MS_PER_SECOND)) : null;

  return (
    <section aria-label="캡처 상태" data-capture-status="1" className="card" style={{ borderColor: colors.border }}>
      <div className="capture-top">
        <div>
          <h2 className="card-title">캡처 상태</h2>
          <strong data-capture-summary="1" className="capture-summary" style={{ color }}>{feedback.title}</strong>
          <p data-capture-hint="1" className="capture-hint">{feedback.hint}</p>
        </div>
      </div>

      <div className="capture-actions">
        <div className="capture-primary">
          <button
            type="button"
            data-capture-action="start"
            className="btn btn-primary"
            style={primaryBtn}
            disabled={!!pending || !d.engineReady || d.selection !== 'confirmed' || d.requested}
            onClick={() => void act('capture:start', '캡처 시작')}
          >
            <Icon name="play" size={13} />
            캡처 시작
          </button>
          <button
            type="button"
            data-capture-action="stop"
            className="btn btn-secondary"
            disabled={!!pending || !d.requested}
            onClick={() => void act('capture:stop', '캡처 중지')}
          >
            <Icon name="stop" size={12} />
            캡처 중지
          </button>
        </div>
        <div className="capture-secondary">
          <button type="button" data-capture-action="refresh" className="btn btn-ghost btn-sm" disabled={!!pending || !d.engineReady} onClick={() => void act('game:window_list', '창 목록 새로 고침')}>
            <Icon name="refresh" size={13} />
            창 목록 새로 고침
          </button>
        </div>
      </div>

      <div role={error ? 'alert' : 'status'} aria-live="polite" data-capture-action-result="1" className={`status-line${error ? ' status-error' : ' status-ok'}`}>{message}</div>

      <div className="divider" />

      <div className="row-between window-list-head">
        <div>
          <h3 className="subheading">캡처할 게임 창 선택</h3>
          <div data-thumbnail-notice="1" className="micro" style={{ marginTop: 2 }}>{previews.notice}</div>
        </div>
        <label className="check">
          <input type="checkbox" checked={previewsEnabled} onChange={(e) => setPreviewsEnabled(e.target.checked)} />
          창 미리보기 (5초마다)
        </label>
      </div>

      {!windows.length && (
        <p className="empty empty-warn">게임 창 목록이 비어 있습니다. 게임을 실행한 뒤 새로 고침을 누르세요. 화면 기록 권한이 없으면 제목이 비어 있을 수 있습니다.</p>
      )}

      <div className="window-list">
        {windows.map((w) => {
          const selected = d.selected?.pid === w.pid && d.selected?.window_id === w.window_id;
          const tags = windowStateTags(w);
          return (
            <button
              type="button"
              key={w.window_id ?? w.pid}
              data-capture-window={w.window_id ?? w.pid}
              aria-pressed={selected}
              className={`window-row${selected ? ' is-selected' : ''}`}
              disabled={!!pending || !d.engineReady || d.selection === 'pending'}
              onClick={() => void act('game:window_select', '창 선택', { pid: w.pid, title: w.title, window_id: w.window_id })}
            >
              <WindowPreview preview={previews.images[thumbnailKey(w.pid, w.window_id)]} enabled={previewsEnabled} now={now} />
              <span className="window-copy">
                <span className="window-name">{w.title || '(제목 없음)'}</span>
                <span className="window-meta">{w.process_name} · PID {w.pid}{w.window_id ? ` · 창 ${w.window_id}` : ''}</span>
                {tags.length > 0 && (
                  <span className="window-tags">
                    {tags.map((tag) => <span key={tag} className="pill pill-muted">{tag}</span>)}
                  </span>
                )}
              </span>
              {selected && <span className="pill pill-ok window-selected">선택됨</span>}
            </button>
          );
        })}
      </div>

      {Object.values(previews.images).some((p) => p.reason && p.detail) && (
        <details className="details">
          <summary>미리보기 오류 상세</summary>
          <div className="details-body">
            {Object.values(previews.images).filter((p) => p.reason && p.detail).map((p) => (
              <pre key={thumbnailKey(p.pid, p.window_id)} className="code-block">
                창 {p.window_id} (PID {p.pid}){'\n'}{p.detail}
              </pre>
            ))}
          </div>
        </details>
      )}

      <details className="details">
        <summary>상태 자세히 보기</summary>
        <div className="details-body">
          <dl className="kv-list">
            <div className="kv-row">
              <dt>선택된 창</dt>
              <dd data-selected-window="1">
                {d.selected ? (
                  <>
                    {d.selected.title || '(제목 없음)'} · PID {d.selected.pid} · 창 ID {d.selected.window_id ?? '없음'} — {d.selection === 'confirmed' ? '선택 완료' : d.selection === 'pending' ? '확인 중' : d.selection === 'failed' ? '선택 실패' : '미선택'}
                  </>
                ) : '아직 선택하지 않았습니다'}
              </dd>
            </div>
            <div className="kv-row">
              <dt>캡처</dt>
              <dd data-capture-running="1">
                {d.requested ? '시작 요청됨' : '캡처 중지'} · {d.frames}프레임 확인
                {d.width > 0 ? ` · ${d.width} × ${d.height}` : ''}
                {age !== null ? ` · 최근 프레임 ${age}초 전` : ' · 수신 기록 없음'}
              </dd>
            </div>
            <div className="kv-row">
              <dt>인식 / 표시</dt>
              <dd>
                지도 UI {d.mapOpen ? '감지됨' : '대기'} · 위치 {d.located ? '확인됨' : '미확인'} · 오버레이 {d.overlayVisible ? '표시 중' : '숨김'} · 마커 {d.markers}개
                {d.mapId !== null ? ` · 지도 ${d.mapId} / ${d.floorId === null ? '지상' : '층 ' + d.floorId}` : ''}
              </dd>
            </div>
            {!release && <div className="kv-row">
              <dt>엔진</dt>
              <dd>엔진: {d.engineState} · {d.detail || '추가 메시지 없음'}</dd>
            </div>}
            <div className="kv-row">
              <dt>지도 UI 일치도</dt>
              <dd>{d.score.toFixed(3)} · 창 상태: {d.window?.reason ?? '정상 또는 대기'}</dd>
            </div>
          </dl>
          <ol className="event-list">
            {d.events.map((e, i) => (
              <li key={e.at + ':' + i}>{new Date(e.at).toLocaleTimeString()} · {e.text}</li>
            ))}
          </ol>
        </div>
      </details>
    </section>
  );
}
