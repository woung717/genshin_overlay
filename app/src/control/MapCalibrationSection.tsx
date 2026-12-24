import React, { useEffect, useState } from 'react';
import { bridge } from '../bridge';
import HelpTip from './HelpTip';
import { useSectionStatus } from './hooks/useSectionStatus';
import { responseEnvelopeFailure } from './model/controlActions';
import { parseMapCalibrationSnapshot } from './model/controlSnapshot';

export default function MapCalibrationSection({ state, onRefresh }: {
  state: Record<string, unknown> | null;
  onRefresh: () => Promise<void>;
}): React.ReactElement {
  const cal = parseMapCalibrationSnapshot(state?.calibration);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [status, dispatch] = useSectionStatus();
  const { busy, failed, message } = status;

  useEffect(() => {
    if (typeof cal?.enabled === 'boolean') setEnabled(cal.enabled);
  }, [cal?.enabled]);

  const toggle = async (value: boolean): Promise<void> => {
    setEnabled(value);
    dispatch({ type: 'begin' });
    try {
      const r = await bridge.invoke<{ ok?: boolean; error?: string; reason?: string }>('map_calibration:settings', { enabled: value });
      const failure = responseEnvelopeFailure(r, '설정 실패');
      if (failure) { dispatch({ type: 'fail', message: failure }); setEnabled(!value); return; }
      dispatch({ type: 'success', message: value ? '마커 위치 자동 보정을 켰습니다.' : '마커 위치 자동 보정을 껐습니다. 저장해 둔 보정은 그대로 있습니다.' });
    } catch (e) {
      dispatch({ type: 'fail', message: '설정 실패: ' + String(e) });
      setEnabled(!value);
      return;
    }
    try { await onRefresh(); } catch (e) {
      dispatch({ type: 'fail', message: '상태를 새로 고치지 못했습니다: ' + String(e) });
    }
  };

  const reset = async (mapId?: number): Promise<void> => {
    const scope = mapId === undefined ? '모든 지도' : `지도 ${mapId}`;
    if (!window.confirm(`${scope}의 저장된 마커 맞춤 정보를 지웁니다.\n지운 뒤에는 게임을 하면서 다시 학습합니다.`)) return;
    dispatch({ type: 'begin' });
    try {
      const r = await bridge.invoke<{ ok?: boolean; removed?: number; error?: string; reason?: string }>('map_calibration:clear', mapId === undefined ? {} : { mapId });
      const failure = responseEnvelopeFailure(r, '초기화 실패');
      if (failure) { dispatch({ type: 'fail', message: failure }); return; }
      dispatch({ type: 'success', message: `${scope} 맞춤 정보를 삭제했습니다 · ${Number(r?.removed ?? 0)}개 삭제` });
    } catch (e) {
      dispatch({ type: 'fail', message: '초기화 실패: ' + String(e) });
      return;
    }
    try { await onRefresh(); } catch (e) {
      dispatch({ type: 'fail', message: '상태를 새로 고치지 못했습니다: ' + String(e) });
    }
  };

  const current = cal?.current ?? null;

  return (
    <section className="card">
      <div className="card-head">
        <div className="card-heading">
          <h2 className="card-title">마커 위치 자동 보정<HelpTip text="게임 지도 아이콘에 맞춰 HoYoLAB 마커 위치를 보정합니다." /></h2>
        </div>
        <div className="row" style={{ flex: 'none' }}>
          <button
            type="button"
            role="switch"
            aria-checked={enabled === true}
            aria-label="마커 위치 자동 보정"
            className="switch"
            disabled={enabled === null || busy}
            onClick={() => void toggle(!(enabled === true))}
          >
            <span className="switch-track"><span className="switch-thumb" /></span>
          </button>
          <button type="button" disabled={busy} onClick={() => void reset()} className="btn btn-danger btn-sm">캐시 초기화 ({cal?.pairs ?? 0}개)</button>
        </div>
      </div>

      {current && (
        <div className="action-bar">
          <button type="button" disabled={busy} onClick={() => void reset(current.mapId)} className="btn btn-secondary btn-sm">지금 지도만 지우기</button>
        </div>
      )}

      <div role="status" className={`status-line${failed ? ' status-error' : ' status-ok'}`}>{message}</div>
    </section>
  );
}
