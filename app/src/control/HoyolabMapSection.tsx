import React from 'react';
import { useApp, type HoyolabMapState } from '../store';
import HelpTip from './HelpTip';
import { colors } from './model/theme';
import {
  formatLastCenter, hoyolabAccountLabel, hoyolabManagerLabel, hoyolabMapLabel, hoyolabMapStateLabel,
} from './model/controlLabels';
import { HOYOLAB_MAP_MIN_WIDTH, HOYOLAB_MAP_SIZE_STEP } from '../../electron/hoyolab/map/window';
import { useHoyolabMapControls } from './hooks/useHoyolabMapControls';

function HoyolabMapStatusLines(props: {
  status: HoyolabMapState;
  captureStarted: boolean;
  failed: boolean;
}): React.ReactElement {
  const { status, captureStarted, failed } = props;
  const stateLabel = hoyolabMapStateLabel(status, captureStarted);
  const mapLabel = hoyolabMapLabel(status);
  const lastCenter = formatLastCenter(status.last_center_at);
  const mapAccount = hoyolabAccountLabel(status);
  const managerLabel = hoyolabManagerLabel(status);
  return (
    <>
      <div className="status-strip" style={{ marginTop: 12, color: failed ? colors.danger : undefined }}>
        <span className="status-item">
          <i className={`status-dot${failed ? ' is-danger' : ''}`} aria-hidden="true" />
          {stateLabel}{status.interaction ? ' · 지도 만지는 중' : ''}
        </span>
        <span>{mapLabel}</span>
        <span>로그인 {mapAccount}</span>
        <span>마지막 이동 {lastCenter}</span>
        <span>관리 창 {managerLabel}</span>
      </div>
      {status.manager_error && <div className="status-line status-warn">{status.manager_error}</div>}
      {status.last_error && <div className="status-line status-warn">{status.last_error}</div>}
    </>
  );
}

export default function HoyolabMapSection(): React.ReactElement {
  const status = useApp((s) => s.hoyolabMap);
  const captureStarted = useApp((s) => s.capture.requested);
  const controls = useHoyolabMapControls(status);
  const { sectionStatus } = controls;
  const busy = sectionStatus.busy;
  const failed = sectionStatus.failed;
  const message = sectionStatus.message;
  const opacity = controls.opacity;

  return (
    <section className="card">
      <div className="card-head">
        <div className="card-heading">
          <h2 className="card-title">HoYoLAB 지도 창<HelpTip text="게임 옆에 HoYoLAB 지도를 띄워요. 켜면 미니맵 마커 대신 표시돼요." /></h2>
        </div>
      </div>

      <div className="option-group">
        <label className="check">
          <input type="checkbox" checked={status.follow} disabled={busy} onChange={(e) => void controls.toggleFollow(e.target.checked)} />
          지도 창이 게임을 따라다니기
        </label>

        <label className="slider-block">
          <span className="slider-head">
            <span>지도 창 불투명도</span>
            <span className="value-badge">{Math.round(opacity * 100)}%</span>
          </span>
          <input
            className="range"
            aria-label="지도 창 불투명도"
            type="range" min={0.3} max={1} step={0.05}
            value={opacity}
            onChange={(e) => controls.changeOpacity(Number(e.target.value))}
          />
        </label>

        <label className="slider-block">
          <span className="slider-head">
            <span>지도 창 크기</span>
            <span className="value-badge">{controls.sizeValue} × {controls.sizeHeight}</span>
          </span>
          <input
            className="range"
            aria-label="지도 창 크기"
            type="range" min={HOYOLAB_MAP_MIN_WIDTH} max={controls.sizeMax} step={HOYOLAB_MAP_SIZE_STEP}
            value={controls.sizeValue}
            disabled={busy || !status.open}
            onChange={(e) => controls.changeSize(Number(e.target.value))}
            onPointerDown={controls.previewSize}
          />
        </label>
      </div>

      <HoyolabMapStatusLines status={status} captureStarted={captureStarted} failed={failed} />

      <div className="action-bar">
        <button type="button" className="btn btn-primary btn-sm" disabled={busy || status.visible} onClick={() => void controls.toggle(true)}>지도창 열기</button>
        <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void controls.openManager()}>HoYoLAB 로그인/관리 창 열기</button>
        <button
          type="button"
          className={`btn btn-sm ${status.interaction ? 'btn-primary' : 'btn-secondary'}`}
          disabled={busy || !status.open || !status.visible}
          onClick={() => void controls.interaction()}
        >
          {status.interaction ? '지도 만지기 끄기' : '지도 만지기 (직접 조작)'}
        </button>
        <button type="button" className="btn btn-secondary btn-sm" disabled={busy || !status.open || !status.visible} onClick={() => void controls.focusNow()}>내 위치로 지도 옮기기</button>
      </div>

      <details className="details">
        <summary>지도 창 관리</summary>
        <div className="details-body">
          <div className="action-bar" style={{ marginTop: 0 }}>
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void controls.account()}>로그인 확인</button>
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy || !status.open} onClick={() => void controls.reload()}>지도 새로고침</button>
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void controls.resetBounds()}>창 위치·크기 기본값으로</button>
          </div>
        </div>
      </details>

      {message && (
        <div role="status" className={`status-line${failed ? ' status-error' : ' status-ok'}`}>{message}</div>
      )}
    </section>
  );
}
