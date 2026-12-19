import React, { useEffect, useState } from 'react';
import { bridge } from '../bridge';
import HelpTip from './HelpTip';
import { useSectionStatus } from './hooks/useSectionStatus';
import { responseEnvelopeFailure } from './model/controlActions';
import { parseMapCalibrationSnapshot } from './model/controlSnapshot';

function rejectLabelFor(lastReject: string | null | undefined): string {
  if (lastReject === 'low_confidence') return '아이콘을 또렷하게 찾지 못했어요';
  if (lastReject === 'no_match') return '비슷한 HoYoLAB 마커를 찾지 못했어요';
  return lastReject ? '찾은 아이콘을 쓰지 않았어요' : '문제 없어요';
}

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
      dispatch({ type: 'success', message: value ? '마커 위치 자동 맞춤을 켰어요.' : '마커 위치 자동 맞춤을 껐어요. 저장해 둔 맞춤은 그대로 있어요.' });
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
    if (!window.confirm(`${scope}의 저장된 마커 맞춤 정보를 지울까요?\n지운 뒤에는 게임을 하면서 다시 익혀요.`)) return;
    dispatch({ type: 'begin' });
    try {
      const r = await bridge.invoke<{ ok?: boolean; removed?: number; error?: string; reason?: string }>('map_calibration:clear', mapId === undefined ? {} : { mapId });
      const failure = responseEnvelopeFailure(r, '초기화 실패');
      if (failure) { dispatch({ type: 'fail', message: failure }); return; }
      dispatch({ type: 'success', message: `${scope} 맞춤 정보를 지웠어요 · ${Number(r?.removed ?? 0)}개 삭제` });
    } catch (e) {
      dispatch({ type: 'fail', message: '초기화 실패: ' + String(e) });
      return;
    }
    try { await onRefresh(); } catch (e) {
      dispatch({ type: 'fail', message: '상태를 새로 고치지 못했습니다: ' + String(e) });
    }
  };

  const current = cal?.current ?? null;
  const currentStatus = current
    ? '지금 이 지도에 맞춤이 적용되고 있어요'
    : '아직 이 지도에 적용된 맞춤이 없어요. 큰 지도를 열고 위치가 확인되면 자동으로 해요.';
  const iconKinds = cal?.lastIcons ? Object.entries(cal.lastIcons.kinds).map(([kind, count]) => `${kind} ${count}`).join(' · ') : '';
  const iconStatus = cal?.lastIcons
    ? `최근에 지도에서 찾은 아이콘 ${cal.lastIcons.count}개${iconKinds ? ` (${iconKinds})` : ''}`
    : '아직 찾은 지도 아이콘이 없어요.';
  const savedMaps = cal?.maps?.length ?? 0;

  return (
    <section className="card">
      <div className="card-head">
        <div className="card-heading">
          <h2 className="card-title">마커 위치 자동 맞춤<HelpTip text="게임 지도 아이콘에 맞춰 HoYoLAB 마커 위치를 조정해요." /></h2>
        </div>
      </div>

      <label className="check check-main">
        <input
          type="checkbox"
          checked={enabled === true}
          disabled={enabled === null || busy}
          onChange={(e) => void toggle(e.target.checked)}
        />
        마커 위치 자동으로 맞추기
      </label>

      <div className="status-strip" style={{ color: failed ? 'var(--c-danger)' : undefined, marginTop: 12 }}>
        <span className="status-item">
          <i className={`status-dot${failed ? ' is-danger' : ''}`} aria-hidden="true" />
          저장된 맞춤 {cal?.pairs ?? 0}개 · {savedMaps}개 지도에서 배웠어요
        </span>
        <span>{currentStatus}</span>
        <span>{iconStatus} · 마지막으로 안 쓴 이유: {rejectLabelFor(cal?.lastReject)}</span>
      </div>

      <div className="action-bar">
        <button type="button" disabled={busy} onClick={() => void reset()} className="btn btn-danger btn-sm">맞춤 정보 모두 지우기</button>
        {current && (
          <button type="button" disabled={busy} onClick={() => void reset(current.mapId)} className="btn btn-secondary btn-sm">지금 지도만 지우기</button>
        )}
      </div>

      <div role="status" className={`status-line${failed ? ' status-error' : ' status-ok'}`}>{message}</div>
    </section>
  );
}
