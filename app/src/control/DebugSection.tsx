import React, { useEffect, useState } from 'react';
import { bridge } from '../bridge';
import { useSectionStatus } from './hooks/useSectionStatus';
import { responseEnvelopeFailure } from './model/controlActions';
import HelpTip from './HelpTip';
import { parseDebugSnapshot } from './model/controlSnapshot';

type CaptureOverlayRead =
  | { failed: false; enabled: boolean | null }
  | { failed: true; message: string };

async function fetchCaptureOverlayEnabled(): Promise<CaptureOverlayRead> {
  try {
    const r = await bridge.invoke<{ ok?: boolean; enabled?: boolean; error?: string; reason?: string }>('debug:capture_overlay');
    const failure = responseEnvelopeFailure(r, '현재 설정을 불러오지 못했습니다.');
    if (failure) return { failed: true, message: failure };
    return { failed: false, enabled: typeof r?.enabled === 'boolean' ? r.enabled : null };
  } catch (error) {
    return { failed: true, message: '현재 설정을 불러오지 못했습니다: ' + String(error) };
  }
}

export default function DebugSection({ state }: { state: Record<string, unknown> | null }): React.ReactElement {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [status, dispatch] = useSectionStatus();
  const fromState = parseDebugSnapshot(state?.debug)?.captureOverlay;

  useEffect(() => {
    if (typeof fromState === 'boolean') setEnabled(fromState);
  }, [fromState]);

  useEffect(() => {
    let disposed = false;
    void fetchCaptureOverlayEnabled().then((result) => {
      if (disposed) return;
      if (result.failed) {
        setEnabled((current) => current ?? false);
        dispatch({ type: 'fail', message: result.message });
        return;
      }
      if (result.enabled !== null) setEnabled(result.enabled);
    });
    return () => { disposed = true; };
  }, []);

  const toggle = async (value: boolean): Promise<void> => {
    setEnabled(value);
    dispatch({ type: 'setFailed', failed: false });
    try {
      const r = await bridge.invoke<{ ok?: boolean; enabled?: boolean; error?: string; reason?: string }>('debug:capture_overlay', { enabled: value });
      const failure = responseEnvelopeFailure(r, '설정 실패');
      if (failure) { dispatch({ type: 'fail', message: failure }); setEnabled(!value); return; }
      const next = r?.enabled === true;
      setEnabled(next);
      dispatch({
        type: 'success',
        message: next
          ? '이제 스크린샷·녹화에 마커와 지도 창이 함께 찍혀요.'
          : '다시 원래대로, 캡처에서는 마커와 지도 창이 찍히지 않아요.',
      });
    } catch (e) {
      dispatch({ type: 'fail', message: '설정 실패: ' + String(e) });
      setEnabled(!value);
    }
  };

  return (
    <section className="card card-debug">
      <div className="card-head">
        <div className="card-heading">
          <h2 className="card-title">캡처한 화면에 마커 보이게 하기<HelpTip text="캡처·녹화 화면에 마커와 지도 창을 함께 표시해요." /></h2>
        </div>
      </div>
      <label className="check check-main">
        <input
          type="checkbox"
          checked={enabled === true}
          disabled={enabled === null}
          onChange={(e) => void toggle(e.target.checked)}
        />
        스크린샷·녹화에 마커와 지도 창도 함께 찍기
      </label>
      {status.message && (
        <p role={status.failed ? 'alert' : 'status'} className={`status-line${status.failed ? ' status-error' : ' status-warn'}`} style={{ marginTop: 10 }}>
          {status.message}
        </p>
      )}
    </section>
  );
}
