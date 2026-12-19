import React from 'react';
import HelpTip from './HelpTip';
import { colors } from './model/theme';
import { minimapAutoStatus, minimapCacheStatus, minimapTrackingStatus } from './model/controlLabels';
import type { MinimapState } from '../store';
import { useMinimapSection } from './hooks/useMinimapSection';

function MinimapStatusSummary({ minimap, placeCache, failed }: { minimap: MinimapState; placeCache: boolean; failed: boolean }): React.ReactElement {
  const calibration = minimap.calibration;
  const autoStatus = minimapAutoStatus(calibration, minimap.auto);
  const status = minimapTrackingStatus(minimap);
  const stats = minimap.place_cache;
  const cacheStatus = minimapCacheStatus(placeCache, stats);
  const risk = failed || calibration?.state === 'failed';
  return (
    <div className="status-strip" style={{ color: risk ? colors.danger : undefined }}>
      <span className="status-item">
        <i className={`status-dot${risk ? ' is-danger' : ''}`} aria-hidden="true" />
        {status}{minimap.anchor_floor ? ` · ${minimap.anchor_floor}` : ''}
      </span>
      <span>{autoStatus}</span>
      <span>{cacheStatus}</span>
      <span>보이는 마커 {minimap.visible_markers ?? 0}개</span>
    </div>
  );
}

export default function MinimapSection(): React.ReactElement {
  const { minimap, mapOpen, ui, toggle, changeScale, anchorNow, clearPlaceCache } = useMinimapSection();
  const { scale, auto, placeCache, message, failed } = ui;
  const stats = minimap.place_cache;
  return (
    <section className="card">
      <div className="card-head">
        <div className="card-heading">
          <h2 className="card-title">미니맵 마커<HelpTip text="큰 지도를 열지 않아도 미니맵 위에 마커를 보여줘요." /></h2>
        </div>
      </div>

      <div className="option-group">
        <label className="check">
          <input type="checkbox" checked={auto} onChange={(e) => toggle('auto', e.target.checked)} />
          자동으로 크기 맞추기 (권장)
        </label>
        <div className="option-row">
          <label className="check" style={{ flex: '1 1 200px' }}>
            <input type="checkbox" checked={placeCache} onChange={(e) => toggle('placeCache', e.target.checked)} />
            위치를 잃으면, 기억해 둔 장소에서 자동으로 다시 찾기
          </label>
          <button
            type="button"
            onClick={() => void clearPlaceCache()}
            className="btn btn-danger btn-sm"
          >
            저장된 장소 지우기{stats ? ` (${stats.entries}곳)` : ''}
          </button>
        </div>
      </div>

      <MinimapStatusSummary minimap={minimap} placeCache={placeCache} failed={failed} />

      <div className="option-group" style={{ marginTop: 14 }}>
        <div className="slider-block">
          <div className="slider-head">
            <span>미니맵 크기 맞춤</span>
            <span className="value-badge">{scale.toFixed(2)}</span>
          </div>
          <div className="range-row">
            <input
              aria-label="미니맵 크기 맞춤 슬라이더"
              type="range" min={0.1} max={8} step={0.01}
              className="range"
              value={scale}
              disabled={!minimap.anchored}
              onChange={(e) => changeScale(Number(e.target.value))}
            />
            <input
              aria-label="미니맵 크기 맞춤 직접 입력"
              type="number" min={0.1} max={8} step={0.001}
              className="input number-input"
              value={scale}
              disabled={!minimap.anchored}
              onChange={(e) => changeScale(Number(e.target.value))}
            />
          </div>
        </div>
        <div className="option-row">
          <span className="micro">마커가 가운데에 몰리면 줄이고, 바깥으로 퍼지면 늘리세요.</span>
          <button type="button" disabled={!mapOpen} onClick={() => void anchorNow()} className="btn btn-secondary btn-sm">
            큰 지도 중심을 기준으로
          </button>
        </div>
      </div>

      <div role="status" className={`status-line${failed ? ' status-error' : ' status-ok'}`}>{message}</div>
    </section>
  );
}
