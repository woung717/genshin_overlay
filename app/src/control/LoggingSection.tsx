import React, { useEffect, useState } from 'react';
import { bridge } from '../bridge';
import { useSectionStatus } from './hooks/useSectionStatus';
import { responseEnvelopeFailure } from './model/controlActions';
import HelpTip from './HelpTip';
import { parseDebugSnapshot } from './model/controlSnapshot';

async function fetchSaveLogs(): Promise<{ failed: false; enabled: boolean | null } | { failed: true; message: string }> {
  try {
    const r = await bridge.invoke<{ ok?: boolean; enabled?: boolean; error?: string; reason?: string }>('debug:save_logs');
    const failure = responseEnvelopeFailure(r, '현재 설정을 불러오지 못했습니다.');
    if (failure) return { failed: true, message: failure };
    return { failed: false, enabled: typeof r?.enabled === 'boolean' ? r.enabled : null };
  } catch (error) {
    return { failed: true, message: '현재 설정을 불러오지 못했습니다: ' + String(error) };
  }
}

export default function LoggingSection({ state }: { state: Record<string, unknown> | null }): React.ReactElement {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [status, dispatch] = useSectionStatus();
  const fromState = parseDebugSnapshot(state?.debug)?.saveLogs;

  useEffect(() => {
    if (typeof fromState === 'boolean') setEnabled(fromState);
  }, [fromState]);

  useEffect(() => {
    let disposed = false;
    void fetchSaveLogs().then((result) => {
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
      const r = await bridge.invoke<{ ok?: boolean; enabled?: boolean; error?: string; reason?: string }>('debug:save_logs', { enabled: value });
      const failure = responseEnvelopeFailure(r, '설정 실패');
      if (failure) { dispatch({ type: 'fail', message: failure }); setEnabled(!value); return; }
      setEnabled(r?.enabled === true);
      dispatch({ type: 'success', message: '' });
    } catch (error) {
      dispatch({ type: 'fail', message: '설정 실패: ' + String(error) });
      setEnabled(!value);
    }
  };

  const openFolder = async (): Promise<void> => {
    dispatch({ type: 'setFailed', failed: false });
    try {
      const r = await bridge.invoke<{ ok?: boolean; error?: string; reason?: string }>('logs:open_folder');
      const failure = responseEnvelopeFailure(r, '로그 저장 위치를 열지 못했습니다.');
      if (failure) { dispatch({ type: 'fail', message: failure }); return; }
      dispatch({ type: 'success', message: '' });
    } catch (error) {
      dispatch({ type: 'fail', message: '로그 저장 위치를 열지 못했습니다: ' + String(error) });
    }
  };

  return (
    <section className="card">
      <div className="card-head">
        <div className="card-heading">
          <h2 className="card-title">로그 남기기<HelpTip text="오류 외의 진단 로그도 저장합니다. 끄면 오류 로그만 저장합니다." /></h2>
        </div>
        <div className="row row-wrap">
          <button
            type="button"
            role="switch"
            aria-checked={enabled === true}
            aria-label="로그 남기기"
            className="switch"
            disabled={enabled === null}
            onClick={() => void toggle(!(enabled === true))}
          >
            <span className="switch-track"><span className="switch-thumb" /></span>
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => void openFolder()}>로그 저장 위치 열기</button>
        </div>
      </div>
      {status.message && (
        <p role={status.failed ? 'alert' : 'status'} className={`status-line${status.failed ? ' status-error' : ' status-warn'}`} style={{ marginTop: 10 }}>
          {status.message}
        </p>
      )}
    </section>
  );
}
