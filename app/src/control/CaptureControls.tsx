import React, { useEffect, useState } from 'react';
import { bridge } from '../bridge';
import WindowPreview from './WindowPreview';
import { useWindowThumbnails, thumbnailKey } from './hooks/useWindowThumbnails';
import { useApp } from '../store';
import { captureFeedback, type CaptureDiagnostics } from '../../electron/capture/capture-status';
import { colors } from './model/theme';
import { CAPTURE_REFRESH_MS, MS_PER_SECOND } from '../time';
import { responseEnvelopeFailure } from './model/controlActions';

export function acceptCapture(d: CaptureDiagnostics): void {
  if (d && typeof d.engineReady === 'boolean' && (d.revision ?? 0) >= (useApp.getState().capture.revision ?? 0)) {
    useApp.setState({ capture: d });
  }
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
    border: `1px solid ${colors.brandDark}`,
    padding: '7px 14px',
    borderRadius: 8,
    cursor: 'pointer',
    fontSize: 13,
  };
  const secondaryBtn: React.CSSProperties = {
    background: colors.surface,
    color: colors.text,
    border: `1px solid ${colors.borderControl}`,
    padding: '7px 14px',
    borderRadius: 8,
    cursor: 'pointer',
    fontSize: 13,
  };
  const age = d.lastFrameAt ? Math.max(0, Math.floor((now - d.lastFrameAt) / MS_PER_SECOND)) : null;

  return (
    <section aria-label="캡처 상태" data-capture-status="1" style={{ padding: 16, border: `1px solid ${colors.border}`, borderRadius: 10, background: colors.surface, marginBottom: 20 }}>
      <h2 style={{ fontSize: 15, margin: '0 0 10px' }}>캡처 상태</h2>
      <strong data-capture-summary="1" style={{ display: 'block', color, fontSize: 18 }}>{feedback.title}</strong>
      <p data-capture-hint="1" style={{ fontSize: 13, lineHeight: 1.6, margin: '6px 0 14px' }}>{feedback.hint}</p>
      <dl style={{ fontSize: 13, lineHeight: 1.8, margin: 0 }}>
        <dt>선택된 창</dt>
        <dd data-selected-window="1" style={{ marginLeft: 12, color: colors.text }}>
          {d.selected ? (
            <>
              {d.selected.title || '(제목 없음)'} · PID {d.selected.pid} · 창 ID {d.selected.window_id ?? '없음'}
              <b> — {d.selection === 'confirmed' ? '선택 완료' : d.selection === 'pending' ? '확인 중' : d.selection === 'failed' ? '선택 실패' : '미선택'}</b>
            </>
          ) : '아직 선택하지 않았습니다'}
        </dd>
        <dt>캡처</dt>
        <dd data-capture-running="1" style={{ marginLeft: 12 }}>
          {d.requested ? '시작 요청됨' : '캡처 중지'} · {d.frames}프레임 확인
          {d.width > 0 ? ` · ${d.width} × ${d.height}` : ''}
          {age !== null ? ` · 최근 프레임 ${age}초 전` : ' · 수신 기록 없음'}
        </dd>
        <dt>인식 / 표시</dt>
        <dd style={{ marginLeft: 12 }}>
          지도 UI {d.mapOpen ? '감지됨' : '대기'} · 위치 {d.located ? '확인됨' : '미확인'} · 오버레이 {d.overlayVisible ? '표시 중' : '숨김'} · 마커 {d.markers}개
          {d.mapId !== null ? ` · 지도 ${d.mapId} / ${d.floorId === null ? '지상' : '층 ' + d.floorId}` : ''}
        </dd>
      </dl>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', margin: '14px 0 8px' }}>
        <button data-capture-action="start" style={primaryBtn} disabled={!!pending || !d.engineReady || d.selection !== 'confirmed' || d.requested} onClick={() => void act('capture:start', '캡처 시작')}>캡처 시작</button>
        <button data-capture-action="stop" style={secondaryBtn} disabled={!!pending || !d.requested} onClick={() => void act('capture:stop', '캡처 중지')}>캡처 중지</button>
        <button data-capture-action="test" style={secondaryBtn} disabled={!!pending} onClick={() => void act('overlay:test', '오버레이 표시 테스트')}>오버레이 표시 테스트 (5초)</button>
        <button data-capture-action="refresh" style={secondaryBtn} disabled={!!pending || !d.engineReady} onClick={() => void act('game:window_list', '창 목록 새로 고침')}>창 목록 새로 고침</button>
      </div>
      <div role={error ? 'alert' : 'status'} aria-live="polite" data-capture-action-result="1" style={{ fontSize: 13, minHeight: 20, color: error ? colors.danger : colors.brandDark }}>{message}</div>
      <h3 style={{ fontSize: 13 }}>캡처할 게임 창 선택</h3>
      <label style={{ display: 'block', fontSize: 12, marginBottom: 6 }}>
        <input type="checkbox" checked={previewsEnabled} onChange={(e) => setPreviewsEnabled(e.target.checked)} /> 창 미리보기 (5초마다)
      </label>
      <div data-thumbnail-notice="1" style={{ fontSize: 11, color: colors.textMuted, marginBottom: 8 }}>{previews.notice}</div>
      {!windows.length && (
        <p style={{ fontSize: 12, color: colors.warningText }}>게임 창 목록이 비어 있습니다. 게임 실행 후 새로 고침을 누르세요. 화면 기록 권한이 없으면 제목이 비어 있을 수 있습니다.</p>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr)', gap: 6 }}>
        {windows.map((w) => {
          const selected = d.selected?.pid === w.pid && d.selected?.window_id === w.window_id;
          return (
            <button
              key={w.window_id ?? w.pid}
              data-capture-window={w.window_id ?? w.pid}
              aria-pressed={selected}
              disabled={!!pending || !d.engineReady || d.selection === 'pending'}
              onClick={() => void act('game:window_select', '창 선택', { pid: w.pid, title: w.title, window_id: w.window_id })}
              style={{
                display: 'flex', gap: 12, alignItems: 'center', textAlign: 'left', padding: 10,
                width: '100%', minWidth: 0, boxSizing: 'border-box', borderRadius: 6,
                border: selected ? `2px solid ${colors.brandDark}` : `1px solid ${colors.borderControl}`,
                background: selected ? colors.brandSoft : colors.surface, color: colors.text,
              }}
            >
              <WindowPreview preview={previews.images[thumbnailKey(w.pid, w.window_id)]} enabled={previewsEnabled} now={now} />
              <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                {selected ? '✓ 선택된 창 · ' : ''}{w.title || '(제목 없음)'} — {w.process_name}
                <small style={{ display: 'block', marginTop: 4, color: colors.textMuted }}>
                  PID {w.pid} · 창 ID {w.window_id ?? '없음'}
                  {w.minimized ? ' · 최소화' : !w.visible ? ' · OS 표시 상태: 화면 밖' : w.active === false ? ' · 비활성' : ''}
                </small>
              </span>
            </button>
          );
        })}
      </div>
      {Object.values(previews.images).some((p) => p.reason && p.detail) && (
        <details style={{ fontSize: 12, marginTop: 10 }}>
          <summary>미리보기 오류 상세</summary>
          {Object.values(previews.images).filter((p) => p.reason && p.detail).map((p) => (
            <pre key={thumbnailKey(p.pid, p.window_id)} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
              창 {p.window_id} (PID {p.pid}){'\n'}{p.detail}
            </pre>
          ))}
        </details>
      )}
      <details style={{ fontSize: 12, marginTop: 14 }}>
        <summary>최근 상태 / 진단 정보</summary>
        {!release && <div style={{ marginTop: 8 }}>엔진: {d.engineState} · {d.detail || '추가 메시지 없음'}</div>}
        <div style={{ marginTop: release ? 8 : 0 }}>지도 UI 일치도: {d.score.toFixed(3)} · 창 상태: {d.window?.reason ?? '정상 또는 대기'}</div>
        <ol>
          {d.events.map((e, i) => (
            <li key={e.at + ':' + i}>{new Date(e.at).toLocaleTimeString()} · {e.text}</li>
          ))}
        </ol>
      </details>
    </section>
  );
}
