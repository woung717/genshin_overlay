import React, { useEffect, useState } from 'react';
import { bridge } from '../bridge';
import HelpTip from './HelpTip';
import { colors, checkboxLabelStyle, compactButtonStyle, compactDangerButtonStyle, compactWarningButtonStyle, sectionStyle } from './model/theme';
import { useSectionStatus } from './hooks/useSectionStatus';
import { responseEnvelopeFailure } from './model/controlActions';

interface CalibrationView {
  enabled?: boolean;
  pairs?: number;
  maps?: Array<{ mapId: number; floorId: number | null; pairs: number }>;
  current?: { mapId: number; floorId: number | null; pairs: number; mode: 'affine' | 'idw' | null; coverage: number } | null;
  lastIcons?: { at: number; count: number; kinds: Record<string, number> } | null;
  lastReject?: string | null;
}

function rejectLabelFor(lastReject: string | null | undefined): string {
  if (lastReject === 'low_confidence') return '아이콘을 또렷하게 찾지 못했어요';
  if (lastReject === 'no_match') return '비슷한 HoYoLAB 마커를 찾지 못했어요';
  return lastReject ? '찾은 아이콘을 쓰지 않았어요' : '문제 없어요';
}

export default function MapCalibrationSection({ state, onRefresh }: {
  state: Record<string, unknown> | null;
  onRefresh: () => Promise<void>;
}): React.ReactElement {
  const cal = (state?.calibration ?? null) as CalibrationView | null;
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
      await onRefresh();
    } catch (e) {
      dispatch({ type: 'fail', message: '설정 실패: ' + String(e) });
      setEnabled(!value);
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
      await onRefresh();
    } catch (e) {
      dispatch({ type: 'fail', message: '초기화 실패: ' + String(e) });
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
    <section style={sectionStyle}>
      <h2 style={{ fontSize: 15, margin: '0 0 4px' }}>마커 위치 자동 맞춤<HelpTip text="게임 지도에 보이는 신상·워프·도메인 아이콘을 보고 같은 종류의 HoYoLAB 마커를 살짝 옮겨 맞춰요. 맞출 정보가 부족하면 원래 위치를 그대로 써요. 이 맞춤 정보는 내 컴퓨터에만 저장되고 인터넷으로 보내지 않아요." /></h2>
      <p style={{ fontSize: 12, color: colors.textMuted, margin: '0 0 8px' }}>게임 지도에 보이는 신상·워프·도메인 아이콘에 맞춰, 마커가 어긋나지 않게 해줘요.</p>
      <label style={checkboxLabelStyle}>
        <input
          type="checkbox"
          checked={enabled === true}
          disabled={enabled === null || busy}
          onChange={(e) => void toggle(e.target.checked)}
        />
        마커 위치 자동으로 맞추기
      </label>
      <p style={{ fontSize: 12, color: failed ? colors.danger : colors.textMuted, margin: '8px 0' }}>
        저장된 맞춤 {cal?.pairs ?? 0}개 · {savedMaps}개 지도에서 배웠어요 · {currentStatus}
      </p>
      <p style={{ fontSize: 12, color: colors.textMuted, margin: '0 0 8px' }}>
        {iconStatus} · 마지막으로 안 쓴 이유: {rejectLabelFor(cal?.lastReject)}
      </p>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button type="button" disabled={busy} onClick={() => void reset()} style={compactDangerButtonStyle}>맞춤 정보 모두 지우기</button>
        {current && (
          <button type="button" disabled={busy} onClick={() => void reset(current.mapId)} style={compactWarningButtonStyle}>지금 지도만 지우기</button>
        )}
      </div>
      <div role="status" style={{ fontSize: 12, marginTop: 6, color: failed ? colors.danger : colors.brandDark }}>{message}</div>
    </section>
  );
}
