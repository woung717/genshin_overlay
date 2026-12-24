// 시작하기 페이지의 마커 표시 방식 선택 스위치(미니맵 마커 ↔ HoYoLAB 지도 창).
import React, { useState } from 'react';
import { bridge } from '../bridge';
import { useApp } from '../store';
import HelpTip from './HelpTip';
import { invokeFailureMessage } from './model/controlActions';
import { activeMarkerDisplayMode } from './model/controlLabels';

type DisplayMode = 'minimap' | 'hoyolab';

export default function MarkerDisplaySwitch(): React.ReactElement {
  const minimapEnabled = useApp((s) => s.minimap.enabled);
  const hoyolabEnabled = useApp((s) => s.hoyolabMap.enabled);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // HoYoLAB 지도 창이 켜져 있으면 미니맵 마커보다 우선 표시된다.
  const active: DisplayMode | null = activeMarkerDisplayMode(minimapEnabled, hoyolabEnabled);

  const select = async (mode: DisplayMode): Promise<void> => {
    if (busy || active === mode) return;
    setBusy(true);
    setError('');
    try {
      if (mode === 'minimap') {
        if (hoyolabEnabled) {
          const failure = await invokeFailureMessage(
            bridge.invoke, 'hoyolab_map:toggle', { enabled: false }, 'HoYoLAB 지도 창을 끄지 못했습니다',
          );
          if (failure) { setError(failure); return; }
        }
        if (!minimapEnabled) {
          const failure = await invokeFailureMessage(
            bridge.invoke, 'minimap:settings', { enabled: true }, '미니맵 마커를 켜지 못했습니다',
          );
          if (failure) setError(failure);
        }
        return;
      }
      const failure = await invokeFailureMessage(
        bridge.invoke, 'hoyolab_map:toggle', { enabled: true }, 'HoYoLAB 지도 창을 띄우지 못했습니다',
      );
      if (failure) { setError(failure); return; }
      if (minimapEnabled) {
        const offFailure = await invokeFailureMessage(
          bridge.invoke, 'minimap:settings', { enabled: false }, '미니맵 마커를 끄지 못했습니다',
        );
        if (offFailure) setError(offFailure);
      }
    } finally {
      setBusy(false);
    }
  };

  const option = (mode: DisplayMode, label: string): React.ReactElement => {
    const selected = active === mode;
    return (
      <button
        type="button"
        role="radio"
        aria-checked={selected}
        className={`mode-switch-option${selected ? ' is-active' : ''}`}
        disabled={busy || selected}
        onClick={() => void select(mode)}
      >
        {label}
      </button>
    );
  };

  return (
    <div className="display-mode-bar">
      <div className="row">
        <span className="field-label">게임화면 마커 표시</span>
        <HelpTip text="미니맵 위에 마커를 표시하거나, 게임 옆에 HoYoLAB 지도 창을 띄웁니다." />
      </div>
      <div className="mode-switch" role="radiogroup" aria-label="마커 표시 방식">
        {option('minimap', '미니맵 마커')}
        {option('hoyolab', 'HoYoLAB 지도 창')}
      </div>
      {error && <span role="alert" className="display-mode-error">{error}</span>}
    </div>
  );
}
