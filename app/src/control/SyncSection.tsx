import React from 'react';
import { ko } from '../i18n.ko';
import DiagnosticsSection from './DiagnosticsSection';
import { useSyncSection } from './hooks/useSyncSection';
import HelpTip from './HelpTip';
import type { SyncPending } from './model/syncSectionState';

function SyncPendingBox({ pending, onConfirm, onCancel }: {
  pending: SyncPending;
  onConfirm: () => void;
  onCancel: () => void;
}): React.ReactElement {
  return (
    <div className="pending-box">
      <div className="pending-title">
        {pending.direction === 'pull' ? 'HoYoLAB 기록으로 바꿀까요?' : '내 기록을 HoYoLAB에 보낼까요?'}
      </div>
      <div className="pending-meta">
        계정 {String(pending.diff.account)} · 바꿀 내용 {Number(pending.diff.changed ?? 0)}개 (새로 표시 {Number(pending.diff.mark ?? 0)} / 표시 해제 {Number(pending.diff.unmark ?? 0)})
      </div>
      <div className="micro" style={{ marginTop: 4 }}>바꾸기 전에 지금 기록을 따로 저장해요. 60초 안에 확인하지 않으면 취소돼요.</div>
      <div className="action-bar" style={{ marginTop: 8 }}>
        <button type="button" onClick={onConfirm} className="btn btn-primary btn-sm">
          {pending.direction === 'pull' ? '앱 기록으로 바꾸기' : 'HoYoLAB에 보내기'}
        </button>
        <button type="button" onClick={onCancel} className="btn btn-secondary btn-sm">취소</button>
      </div>
    </div>
  );
}

function managerStateLabel(status: ReturnType<typeof useSyncSection>['managerStatus']): string {
  if (status.manager_ready) return status.manager_visible ? '열림 · 사용 가능' : '숨김 · 사용 가능';
  if (!status.manager_open) return '닫힘';
  return status.manager_loading ? '여는 중…' : '준비 중';
}

function accountLabelOf(sync: ReturnType<typeof useSyncSection>['sync']): string {
  if (sync.account_name) return sync.account_name;
  return sync.account ?? '아직 확인 안 됨';
}

function statusTail(busy: boolean, seconds: number): string {
  if (!busy || seconds <= 0) return '';
  const late = seconds >= 75 ? ' · 오래 걸리면 아래 진단 로그를 보내 주세요.' : '';
  return ` (${seconds}초${late})`;
}

function SyncErrors({ sync, managerStatus }: {
  sync: ReturnType<typeof useSyncSection>['sync'];
  managerStatus: ReturnType<typeof useSyncSection>['managerStatus'];
}): React.ReactElement {
  const warnings = [
    managerStatus.manager_error,
    sync.last_error,
    sync.interval_missing,
    !sync.account_known ? ko.status.accountUnknown : null,
  ].filter((text): text is string => Boolean(text));
  if (warnings.length === 0) return <></>;
  return (
    <div className="stack-sm" style={{ marginTop: 12 }}>
      {warnings.map((text, index) => <div key={`${index}:${text}`} className="notice notice-warn">{text}</div>)}
    </div>
  );
}

export default function SyncSection(): React.ReactElement {
  const actions = useSyncSection();
  const { ui, sync, managerStatus, linked } = actions;
  const { busy, busySeconds, message, failed, follow, pending } = ui;
  const managerState = managerStateLabel(managerStatus);
  const accountLabel = accountLabelOf(sync);
  const pendingDisabled = busy || !linked || pending !== null;
  const managerColor = managerStatus.manager_ready ? 'var(--c-brand-dark)' : 'var(--c-warning-text)';

  return (
    <>
      <section className="card">
        <div className="card-head">
          <div className="card-heading">
            <h2 className="card-title">연결 상태<HelpTip text="HoYoLAB 계정을 지금 기록에 연결해요." /></h2>
          </div>
          <span className={`pill ${linked ? 'pill-ok' : 'pill-warn'}`}>{linked ? '연결됨' : '연결 안 됨'}</span>
        </div>

        <div className="fact-grid">
          <div className="fact">
            <span className="fact-label">HoYoLAB 관리 창</span>
            <b style={{ color: managerColor }}>{managerState}</b>
          </div>
          <div className="fact">
            <span className="fact-label">HoYoLAB 계정</span>
            <b>{accountLabel}</b>
          </div>
          <div className="fact">
            <span className="fact-label">지금 쓰는 기록</span>
            <b className={linked ? 'status-ok' : 'status-warn'}>{linked ? '계정에 연결됨' : '아직 연결되지 않음'}</b>
          </div>
          <div className="fact">
            <span className="fact-label">보낼 변경</span>
            <b>{sync.pending_writes}개</b>
          </div>
        </div>

        <SyncErrors sync={sync} managerStatus={managerStatus} />

        <div className="action-bar">
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void actions.openManager()}>HoYoLAB 로그인/관리 창 열기</button>
          <button type="button" className="btn btn-primary btn-sm" disabled={busy || linked} onClick={() => void actions.connect()}>HoYoLAB 계정 연결</button>
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <div className="card-heading">
            <h2 className="card-title">기록 동기화<HelpTip text="HoYoLAB과 게임 수집 기록을 주고받아요." /></h2>
          </div>
        </div>

        <label className="check">
          <input type="checkbox" checked={follow} disabled={busy} onChange={(e) => void actions.toggleFollow(e.target.checked)} />
          게임 위치를 HoYoLAB 지도에 자동으로 따라가기
        </label>

        <div className="action-bar">
          <button type="button" className="btn btn-secondary btn-sm" disabled={pendingDisabled} onClick={() => void actions.pull()}>HoYoLAB 기록 가져오기</button>
          <button type="button" className="btn btn-secondary btn-sm" disabled={pendingDisabled} onClick={() => void actions.push()}>내 기록을 HoYoLAB에 보내기</button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={busy || !linked || sync.pending_writes === 0}
            title={sync.pending_writes === 0 ? '지금 보낼 변경이 없어요.' : '남은 변경을 HoYoLAB에 보내요.'}
            onClick={() => void actions.flush()}
          >
            {ko.settings.syncFlush}{sync.pending_writes > 0 ? ` (${sync.pending_writes})` : ''}
          </button>
        </div>

        <div className="divider" style={{ margin: '12px 0' }} />

        <div className="action-bar" style={{ marginTop: 0 }}>
          <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void actions.refresh()}>{ko.settings.syncRefresh}</button>
          <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void actions.focusNow()}>지금 위치로 HoYoLAB 지도 옮기기</button>
        </div>

        {pending && <SyncPendingBox pending={pending} onConfirm={() => void actions.confirmPending()} onCancel={actions.cancelPending} />}

        <div className={`status-line${failed ? ' status-error' : ' status-ok'}`} role="status">
          {message}{statusTail(busy, busySeconds)}
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <div className="card-heading">
            <h2 className="card-title">지도 표시 필터<HelpTip text="HoYoLAB 지도 표시와 앱 마커 종류를 맞춰요." /></h2>
          </div>
        </div>
        <div className="action-bar" style={{ marginTop: 0 }}>
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void actions.pullFilters()} title="자동 반영이 안 될 때 HoYoLAB의 표시 항목을 앱 필터로 한 번 더 맞춥니다.">지도 표시 → 앱 필터</button>
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void actions.pushFilters()} title="자동 반영이 안 될 때 앱의 필터를 HoYoLAB 표시 항목에 한 번 더 적용합니다.">앱 필터 → 지도 표시</button>
        </div>
      </section>

      <details className="details" style={{ marginTop: 4 }}>
        <summary>진단 로그</summary>
        <div className="details-body">
          <DiagnosticsSection />
        </div>
      </details>
    </>
  );
}
