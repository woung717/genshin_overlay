import React from 'react';
import { ko } from '../i18n.ko';
import { colors, checkboxLabelStyle, compactButtonStyle, compactToggleButtonStyle, sectionStyle } from './model/theme';
import DiagnosticsSection from './DiagnosticsSection';
import { useSyncSection } from './hooks/useSyncSection';
import type { SyncPending } from './model/syncSectionState';

function SyncPendingBox({ pending, onConfirm, onCancel }: {
  pending: SyncPending;
  onConfirm: () => void;
  onCancel: () => void;
}): React.ReactElement {
  return (
    <div style={{ marginTop: 8, padding: '8px 10px', borderRadius: 6, border: `1px solid ${colors.warningBorder}`, background: colors.warningBg }}>
      <div style={{ color: colors.warningText, fontWeight: 600 }}>
        {pending.direction === 'pull' ? 'HoYoLAB 기록으로 바꿀까요?' : '내 기록을 HoYoLAB에 보낼까요?'}
      </div>
      <div style={{ marginTop: 4, color: colors.text }}>
        계정: {String(pending.diff.account)} · 바꿀 내용 {Number(pending.diff.changed ?? 0)}개 (새로 표시 {Number(pending.diff.mark ?? 0)} / 표시 해제 {Number(pending.diff.unmark ?? 0)})
      </div>
      <div style={{ marginTop: 4, color: colors.textMuted }}>바꾸기 전에 지금 기록을 따로 저장해 둬요. 60초 안에 확인하지 않으면 자동으로 취소돼요.</div>
      <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
        <button onClick={onConfirm} style={compactToggleButtonStyle}>{pending.direction === 'pull' ? '앱 기록으로 바꾸기' : 'HoYoLAB에 보내기'}</button>
        <button onClick={onCancel} style={compactButtonStyle}>취소</button>
      </div>
    </div>
  );
}

function SyncActionButtons(props: {
  busy: boolean;
  linked: boolean;
  pending: boolean;
  pendingWrites: number;
  actions: ReturnType<typeof useSyncSection>;
}): React.ReactElement {
  const { busy, linked, pending, pendingWrites, actions } = props;
  const disabled = busy || !linked || pending;
  return (
    <div style={{ display: 'flex', gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
      <button disabled={busy} onClick={() => void actions.openManager()} style={compactButtonStyle}>HoYoLAB 로그인/관리 창 열기</button>
      <button disabled={busy || linked} onClick={() => void actions.connect()} style={compactButtonStyle}>HoYoLAB 계정 연결</button>
      <button disabled={busy} onClick={() => void actions.refresh()} style={compactButtonStyle}>{ko.settings.syncRefresh}</button>
      <button disabled={busy} onClick={() => void actions.focusNow()} style={compactButtonStyle}>지금 위치로 HoYoLAB 지도 옮기기</button>
      <button disabled={disabled} onClick={() => void actions.pull()} style={compactButtonStyle}>HoYoLAB 기록 가져오기</button>
      <button disabled={disabled} onClick={() => void actions.push()} style={compactButtonStyle}>내 기록을 HoYoLAB에 보내기</button>
      <button disabled={busy || !linked || pendingWrites === 0} title={pendingWrites === 0 ? '지금 보낼 변경이 없어요.' : '남은 변경을 HoYoLAB에 보내요.'} onClick={() => void actions.flush()} style={compactButtonStyle}>{ko.settings.syncFlush}</button>
      <button disabled={busy} onClick={() => void actions.pullFilters()} title="자동 동기화가 안 됐을 때 HoYoLAB 관리 창의 '표시하기' 체크를 앱 오버레이 필터로 한 번 더 맞춥니다." style={compactButtonStyle}>지도 표시 → 앱 필터</button>
      <button disabled={busy} onClick={() => void actions.pushFilters()} title="자동 동기화가 안 됐을 때 앱의 마커 종류 체크를 HoYoLAB 관리 창의 '표시하기' 항목에 한 번 더 적용합니다." style={compactButtonStyle}>앱 필터 → 지도 표시</button>
    </div>
  );
}

type SyncApi = ReturnType<typeof useSyncSection>;
type SyncStateView = SyncApi['sync'];
type ManagerStatusView = SyncApi['managerStatus'];

function managerStateLabel(status: ManagerStatusView): string {
  if (status.manager_ready) return status.manager_visible ? '열림 · 연결됨' : '숨김 · 사용 가능';
  if (!status.manager_open) return '닫힘';
  return status.manager_loading ? '여는 중…' : '준비 중';
}

function accountLabelOf(sync: SyncStateView): string {
  if (sync.account_name) return sync.account_name;
  return sync.account ?? '아직 확인 안 됨';
}

function statusTail(busy: boolean, seconds: number): string {
  if (!busy) return '';
  if (seconds <= 0) return '';
  const late = seconds >= 75 ? ' · 조금 오래 걸려요. 끝나지 않으면 아래 진단 로그를 복사해 알려 주세요.' : '';
  return ` (${seconds}초 지남${late})`;
}

function SyncSummary(props: { sync: SyncStateView; managerStatus: ManagerStatusView; linked: boolean }): React.ReactElement {
  const { sync, managerStatus, linked } = props;
  const managerState = managerStateLabel(managerStatus);
  const accountLabel = accountLabelOf(sync);
  const managerColor = managerStatus.manager_ready ? colors.brandDark : colors.warningText;
  return (
    <>
      <div>
        HoYoLAB 관리 창: <span style={{ color: managerColor }}>{managerState}</span>
        {' · '}HoYoLAB 계정: {accountLabel}
        {' · '}보낼 변경: {sync.pending_writes}개
        {linked ? <span style={{ color: colors.brandDark }}> · 지금 쓰는 기록이 연결돼 있어요</span> : <span style={{ color: colors.warningText }}> · 지금 쓰는 기록이 아직 연결되지 않았어요</span>}
      </div>
      {managerStatus.manager_error && <div style={{ color: colors.warningText }}>{managerStatus.manager_error}</div>}
      <p style={{ color: colors.textMuted, margin: '6px 0 0' }}>HoYoLAB 관리 창에서 로그인한 뒤 아래 버튼으로 계정을 연결하고, HoYoLAB 기록을 가져오거나 내 기록을 보낼 수 있어요. 바꾸기 전에는 항상 확인을 받아요.</p>
      {sync.last_error && <div style={{ color: colors.warningText }}>{sync.last_error}</div>}
      {sync.interval_missing && <div style={{ color: colors.warningText }}>{sync.interval_missing}</div>}
      {!sync.account_known && <div style={{ color: colors.warningText }}>{ko.status.accountUnknown}</div>}
    </>
  );
}

function SyncStatusMessage(props: { message: string; failed: boolean; busy: boolean; busySeconds: number }): React.ReactElement {
  const { message, failed, busy, busySeconds } = props;
  return (
    <span role="status" style={{ color: failed ? colors.danger : colors.brandDark }}>
      {message}{statusTail(busy, busySeconds)}
    </span>
  );
}

export default function SyncSection(): React.ReactElement {
  const actions = useSyncSection();
  const { ui, sync, managerStatus, linked } = actions;
  const { busy, busySeconds, message, failed, follow, pending } = ui;

  return <section style={{ ...sectionStyle, fontSize: 12 }}>
    <SyncSummary sync={sync} managerStatus={managerStatus} linked={linked} />
    <label style={{ ...checkboxLabelStyle, marginTop: 8, color: colors.textSecondary }}>
      <input type="checkbox" checked={follow} disabled={busy} onChange={(e) => void actions.toggleFollow(e.target.checked)} />
      게임 위치를 HoYoLAB 지도에 자동으로 따라가기
    </label>
    <SyncActionButtons busy={busy} linked={linked} pending={pending !== null} pendingWrites={sync.pending_writes} actions={actions} />
    <p style={{ color: colors.textMuted, margin: '6px 0 0' }}>마커 종류 표시 필터는 HoYoLAB 관리 창·지도 창의 <b>표시하기</b>와 앱의 종류 필터가 바뀔 때마다 실시간으로 서로 맞춰져요. 자동 반영이 안 될 때만 위 두 버튼으로 한 번 더 맞춰 주세요.</p>
    {pending && <SyncPendingBox pending={pending} onConfirm={() => void actions.confirmPending()} onCancel={actions.cancelPending} />}
    <details style={{ marginTop: 8, color: colors.textMuted }}>
      <summary style={{ cursor: 'pointer' }}>문제가 있을 때 보낼 로그 (진단 로그)</summary>
      <DiagnosticsSection />
    </details>
    <p style={{ color: colors.textMuted }}>연결은 지금 쓰는 기록에만 적용돼요. 기록을 바꾸는 건 버튼을 눌렀을 때만 해요.</p>
    <SyncStatusMessage message={message} failed={failed} busy={busy} busySeconds={busySeconds} />
  </section>;
}
