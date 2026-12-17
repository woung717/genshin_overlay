import React from 'react';
import HelpTip from './HelpTip';
import { colors, checkboxLabelStyle, compactButtonStyle, compactDangerButtonStyle, sectionStyle } from './model/theme';
import { minimapAutoStatus, minimapCacheStatus, minimapTrackingStatus } from './model/controlLabels';
import type { MinimapState } from '../store';
import { useMinimapSection } from './hooks/useMinimapSection';

function MinimapStatusSummary({ minimap, placeCache, failed }: { minimap: MinimapState; placeCache: boolean; failed: boolean }): React.ReactElement {
  const calibration = minimap.calibration;
  const autoStatus = minimapAutoStatus(calibration, minimap.auto);
  const status = minimapTrackingStatus(minimap);
  const stats = minimap.place_cache;
  const cacheStatus = minimapCacheStatus(placeCache, stats);
  return (
    <p style={{ fontSize: 12, color: failed || calibration?.state === 'failed' ? colors.danger : colors.textMuted, margin: '8px 0' }}>
      {status}{minimap.anchor_floor ? ` · ${minimap.anchor_floor}` : ''} · {autoStatus} · {cacheStatus} · 지금 보이는 마커 {minimap.visible_markers ?? 0}개
    </p>
  );
}

export default function MinimapSection(): React.ReactElement {
  const { minimap, mapOpen, ui, toggle, changeScale, anchorNow, clearPlaceCache } = useMinimapSection();
  const { scale, enabled, auto, placeCache, message, failed } = ui;
  const stats = minimap.place_cache;
  return (
    <section style={sectionStyle}>
      <h2 style={{ fontSize: 15, margin: '0 0 4px' }}>미니맵 마커<HelpTip text="처음 쓸 때만 지역·층마다 큰 지도를 한 번 열었다 닫아주세요. 그러면 미니맵 크기가 자동으로 맞아요. 지상과 지하층은 각각 따로 맞춰져요. 한 번 맞춰 둔 장소는 기억해 두었다가 워프했거나 앱을 다시 켠 뒤에도 이어서 보여줘요. 워프하거나 미니맵 확대 단계를 바꾸면 큰 지도를 다시 열어 주세요." /></h2>
      <p style={{ fontSize: 12, color: colors.textMuted, margin: '0 0 8px' }}>큰 지도를 열지 않아도, 돌아다닐 때 미니맵 위에 마커를 보여줘요.</p>
      <label style={checkboxLabelStyle}>
        <input type="checkbox" checked={enabled} onChange={(e) => toggle('enabled', e.target.checked)} />
        미니맵에도 마커 보이기
      </label>
      <label style={{ ...checkboxLabelStyle, marginTop: 6 }}>
        <input type="checkbox" checked={auto} onChange={(e) => toggle('auto', e.target.checked)} />
        자동으로 크기 맞추기 (권장)
      </label>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginTop: 6 }}>
        <label style={checkboxLabelStyle}>
          <input type="checkbox" checked={placeCache} onChange={(e) => toggle('placeCache', e.target.checked)} />
          위치를 잃으면, 기억해 둔 장소에서 자동으로 다시 찾기
        </label>
        <button type="button" onClick={() => void clearPlaceCache()} style={compactDangerButtonStyle}>
          저장된 장소 지우기{stats ? ` (${stats.entries}곳)` : ''}
        </button>
      </div>
      <MinimapStatusSummary minimap={minimap} placeCache={placeCache} failed={failed} />
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 12, flexWrap: 'wrap' }}>
        <span>미니맵 크기 맞춤</span>
        <input
          aria-label="미니맵 크기 맞춤 슬라이더"
          type="range" min={0.1} max={8} step={0.01}
          value={scale}
          disabled={!minimap.anchored}
          onChange={(e) => changeScale(Number(e.target.value))}
          style={{ width: 260 }}
        />
        <input
          aria-label="미니맵 크기 맞춤 직접 입력"
          type="number" min={0.1} max={8} step={0.001}
          value={scale}
          disabled={!minimap.anchored}
          onChange={(e) => changeScale(Number(e.target.value))}
          style={{ width: 74 }}
        />
        <span style={{ color: colors.textMuted }}>마커가 가운데에 너무 몰리면 줄이고, 바깥으로 퍼지면 늘리세요.</span>
        <button disabled={!mapOpen} onClick={() => void anchorNow()} style={compactButtonStyle}>큰 지도 중심을 기준으로</button>
      </div>
      <div role="status" style={{ fontSize: 12, marginTop: 6, color: failed ? colors.danger : colors.brandDark }}>{message}</div>
    </section>
  );
}
