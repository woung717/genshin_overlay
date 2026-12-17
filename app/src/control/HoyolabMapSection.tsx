import React from 'react';
import { useApp, type HoyolabMapState } from '../store';
import HelpTip from './HelpTip';
import { colors, checkboxLabelStyle, compactButtonStyle, compactToggleButtonStyle, sectionStyle } from './model/theme';
import {
  formatLastCenter, hoyolabAccountLabel, hoyolabManagerLabel, hoyolabMapLabel, hoyolabMapStateLabel,
} from './model/controlLabels';
import { HOYOLAB_MAP_MIN_WIDTH, HOYOLAB_MAP_SIZE_STEP } from '../../electron/hoyolab/map/window';
import { useHoyolabMapControls } from './hooks/useHoyolabMapControls';

const rangeStyle: React.CSSProperties = { width: 160, accentColor: colors.brandDark };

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
      <div style={{ marginTop: 6, color: failed ? colors.danger : colors.textMuted }}>
        상태: {stateLabel} · {mapLabel} · 로그인: {mapAccount} · 마지막으로 내 위치로 옮긴 시간: {lastCenter}
        {status.interaction ? ' · 지금은 지도 만지는 중' : ''}
      </div>
      <div style={{ marginTop: 2, color: colors.textMuted }}>
        HoYoLAB 관리 창: {managerLabel}
        {status.manager_error ? ` · ${status.manager_error}` : ''}
      </div>
      {status.last_error && <div style={{ color: colors.warningText, marginTop: 4 }}>{status.last_error}</div>}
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

  return <section style={{ ...sectionStyle, fontSize: 12 }}>
    <h2 style={{ fontSize: 15, margin: '0 0 4px' }}>HoYoLAB 지도 창<HelpTip text="앱을 켜면 지도 창은 숨긴 채 미리 불러와요. 지도창 열기를 누르면 바로 보여요. 지도 가운데에 내 위치와 가는 방향이 화살표로 보여요. 게임에서 큰 지도를 열면 지도 창은 숨고, 닫으면 다시 나타나요. 지도 창을 눌러도 게임 화면이 벗어나지 않고, 마커를 오른쪽 클릭하면 즐겨찾기가 바뀌어요. HoYoLAB 관리 창에서 로그인하면 같은 로그인 세션을 지도 창과 함께 사용해요. 이 창에서 바꾼 수집 상태는 HoYoLAB 계정 기록이라, 앱 기록과는 HoYoLAB 연동에서 맞출 수 있어요." /></h2>
    <p style={{ color: colors.textMuted, margin: '0 0 8px' }}>게임 옆에 HoYoLAB 지도를 작은 창으로 띄워요. 앱을 켜면 숨김 상태로 미리 불러오고, <b>지도창 열기</b>를 누르면 보여요. 켜면 미니맵 마커 대신 이 창이 보여요.</p>
    <label style={checkboxLabelStyle}>
      <input type="checkbox" checked={status.enabled} disabled={busy} onChange={(e) => void controls.toggle(e.target.checked)} />
      HoYoLAB 지도 창 띄우기
    </label>
    <label style={{ ...checkboxLabelStyle, marginTop: 6 }}>
      <input type="checkbox" checked={status.follow} disabled={busy} onChange={(e) => void controls.toggleFollow(e.target.checked)} />
      지도 창이 게임을 따라다니기
    </label>
    <label style={{ ...checkboxLabelStyle, marginTop: 6 }}>
      <span>지도 창 불투명도</span>
      <input type="range" min={0.3} max={1} step={0.05} value={opacity} onChange={(e) => controls.changeOpacity(Number(e.target.value))} style={rangeStyle} />
      <span style={{ minWidth: 38, color: colors.brandDark }}>{Math.round(opacity * 100)}%</span>
      <span style={{ color: colors.textMuted }}>낮을수록 게임 화면이 더 잘 보여요 (기본 80%)</span>
    </label>
    <label style={{ ...checkboxLabelStyle, marginTop: 6 }}>
      <span>지도 창 크기</span>
      <input type="range" min={HOYOLAB_MAP_MIN_WIDTH} max={controls.sizeMax} step={HOYOLAB_MAP_SIZE_STEP} value={controls.sizeValue}
        disabled={busy || !status.open}
        onChange={(e) => controls.changeSize(Number(e.target.value))}
        onPointerDown={controls.previewSize}
        style={rangeStyle} />
      <span style={{ minWidth: 86, color: colors.brandDark }}>{controls.sizeValue} × {controls.sizeHeight}</span>
      <span style={{ color: colors.textMuted }}>조절하는 동안 미리 보여요.</span>
    </label>
    <HoyolabMapStatusLines status={status} captureStarted={captureStarted} failed={failed} />
    <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
      <button disabled={busy || status.visible} onClick={() => void controls.toggle(true)} style={compactButtonStyle}>지도창 열기</button>
      <button disabled={busy} onClick={() => void controls.openManager()} style={compactButtonStyle}>HoYoLAB 로그인/관리 창 열기</button>
      <button disabled={busy || !status.open || !status.visible} onClick={() => void controls.interaction()} style={status.interaction ? compactToggleButtonStyle : compactButtonStyle}>
        {status.interaction ? '지도 만지기 끄기' : '지도 만지기 (직접 조작)'}
      </button>
      <button disabled={busy || !status.open || !status.visible} onClick={() => void controls.focusNow()} style={compactButtonStyle}>내 위치로 지도 옮기기</button>
      <button disabled={busy} onClick={() => void controls.account()} style={compactButtonStyle}>로그인 확인</button>
      <button disabled={busy || !status.open} onClick={() => void controls.reload()} style={compactButtonStyle}>지도 새로고침</button>
      <button disabled={busy} onClick={() => void controls.resetBounds()} style={compactButtonStyle}>창 위치·크기 기본값으로</button>
    </div>
    {message && <span role="status" style={{ display: 'block', marginTop: 6, color: failed ? colors.danger : colors.brandDark }}>{message}</span>}
  </section>;
}
