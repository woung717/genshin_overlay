import React from 'react';
import HelpTip from './HelpTip';
import { colors } from './model/theme';
import { minimapTrackingStatus } from './model/controlLabels';
import type { MinimapState } from '../store';
import { useMinimapSection } from './hooks/useMinimapSection';
import { MINIMAP_FPS_MAX, MINIMAP_FPS_MIN, MINIMAP_FPS_STEP } from '../../electron/map/minimap/fps';

function MinimapStatusSummary({ minimap, failed }: { minimap: MinimapState; failed: boolean }): React.ReactElement {
  const status = minimapTrackingStatus(minimap);
  const risk = failed || minimap.calibration?.state === 'failed';
  return (
    <div className="status-strip" style={{ color: risk ? colors.danger : undefined }}>
      <span className="status-item">
        <i className={`status-dot${risk ? ' is-danger' : ''}`} aria-hidden="true" />
        {status}{minimap.anchor_floor ? ` · ${minimap.anchor_floor}` : ''}
      </span>
    </div>
  );
}

export default function MinimapSection({ highlighted = false }: { highlighted?: boolean } = {}): React.ReactElement {
  const { minimap, mapOpen, ui, toggle, changeScale, changeFps, anchorNow, clearPlaceCache } = useMinimapSection();
  const { scale, fps, placeCache, message, failed } = ui;
  const stats = minimap.place_cache;
  return (
    <section className={`card${highlighted ? ' is-highlighted' : ''}`}>
      <div className="card-head">
        <div className="card-heading">
          <h2 className="card-title">미니맵 마커<HelpTip text="큰 지도를 열지 않아도 미니맵 위에 마커를 표시합니다." /></h2>
        </div>
      </div>

      <div className="option-group">
        <div className="option-row">
          <label className="check" style={{ flex: '1 1 200px' }}>
            <input type="checkbox" checked={placeCache} onChange={(e) => toggle('placeCache', e.target.checked)} />
            미니맵 마커 캐싱
          </label>
          <button
            type="button"
            onClick={() => void clearPlaceCache()}
            className="btn btn-danger btn-sm"
          >
            캐시 초기화{stats ? ` (${stats.entries}곳)` : ''}
          </button>
        </div>
      </div>

      <MinimapStatusSummary minimap={minimap} failed={failed} />

      <div className="option-group" style={{ marginTop: 14 }}>
        <div className="slider-block">
          <div className="slider-head">
            <span>미니맵 추적 속도</span>
            <span className="value-badge">{fps} FPS</span>
          </div>
          <input
            aria-label="미니맵 추적 속도 슬라이더"
            type="range" min={MINIMAP_FPS_MIN} max={MINIMAP_FPS_MAX} step={MINIMAP_FPS_STEP}
            className="range"
            value={fps}
            onChange={(e) => changeFps(Number(e.target.value))}
          />
          <span className="micro">높을수록 이동을 촘촘하게 따라가며, CPU를 더 사용합니다.</span>
        </div>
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
          <span className="micro">마커가 가운데에 몰리면 줄이고, 바깥으로 퍼지면 늘립니다.</span>
          <button type="button" disabled={!mapOpen} onClick={() => void anchorNow()} className="btn btn-secondary btn-sm">
            큰 지도 중심을 기준으로
          </button>
        </div>
      </div>

      <div role="status" className={`status-line${failed ? ' status-error' : ' status-ok'}`}>{message}</div>
    </section>
  );
}
