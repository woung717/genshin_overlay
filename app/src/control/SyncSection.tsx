import React, { useEffect, useState } from 'react';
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
        {pending.direction === 'pull' ? 'HoYoLAB 기록으로 변경합니다.' : '내 기록을 HoYoLAB에 보냅니다.'}
      </div>
      <div className="pending-meta">
        계정 {String(pending.diff.account)} · 바꿀 내용 {Number(pending.diff.changed ?? 0)}개 (새로 표시 {Number(pending.diff.mark ?? 0)} / 표시 해제 {Number(pending.diff.unmark ?? 0)})
      </div>
      <div className="micro" style={{ marginTop: 4 }}>바꾸기 전에 지금 기록을 따로 저장합니다. 60초 안에 확인하지 않으면 취소됩니다.</div>
      <div className="action-bar" style={{ marginTop: 8 }}>
        <button type="button" onClick={onConfirm} className="btn btn-primary btn-sm">
          {pending.direction === 'pull' ? '앱 기록으로 바꾸기' : 'HoYoLAB에 보내기'}
        </button>
        <button type="button" onClick={onCancel} className="btn btn-secondary btn-sm">취소</button>
      </div>
    </div>
  );
}

function accountLabelOf(sync: ReturnType<typeof useSyncSection>['sync']): string {
  if (sync.account_name) return sync.account_name;
  return sync.account ?? '아직 확인 안 됨';
}

function statusTail(busy: boolean, seconds: number): string {
  if (!busy || seconds <= 0) return '';
  const late = seconds >= 75 ? ' · 오래 걸리면 아래 진단 로그를 보내야 합니다.' : '';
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
  const { busy, busySeconds, message, failed, pending } = ui;
  const accountLabel = accountLabelOf(sync);
  const pendingDisabled = busy || !linked || pending !== null;
  const [openedBeforeLogin, setOpenedBeforeLogin] = useState(false);
  const mapWindowShown = managerStatus.manager_visible || managerStatus.visible;

  useEffect(() => {
    if (mapWindowShown && !sync.account_known) setOpenedBeforeLogin(true);
  }, [mapWindowShown, sync.account_known]);

  return (
    <>
      <section className="card">
        <div className="card-head">
          <div className="card-heading">
            <h2 className="card-title">연결 상태<HelpTip text="HoYoLAB 계정을 지금 기록에 연결합니다." /></h2>
          </div>
          <span className={`pill ${linked ? 'pill-ok' : 'pill-warn'}`}>{linked ? '연결됨' : '연결 안 됨'}</span>
        </div>

        <div className="fact-grid">
          <div className="fact">
            <span className="fact-label">HoYoLAB 계정</span>
            <b>{accountLabel}</b>
          </div>
          <div className="fact">
            <span className="fact-label">보낼 변경</span>
            <b>{sync.pending_writes}개</b>
          </div>
        </div>

        <SyncErrors sync={sync} managerStatus={managerStatus} />

        {openedBeforeLogin && (
          <div className="notice notice-warn" style={{ marginTop: 12 }}>
            로그인 후에 마커 내역이 새로 반영되지 않았을 수 있습니다. 로그인 후 HoYoLAB 지도창 새로고침을 한 번 눌러야 합니다.
          </div>
        )}

        <div className="action-bar">
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void actions.openManager()}>HoYoLAB 지도창 열기</button>
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => { setOpenedBeforeLogin(false); void actions.reload(); }}>HoYoLAB 지도창 새로고침</button>
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <div className="card-heading">
            <h2 className="card-title">마커 표시(핀/언핀) 동기화<HelpTip text="HoYoLAB 지도 핀/언핀 상태를 앱의 데이터와 동기화합니다." /></h2>
          </div>
        </div>

        <div className="action-bar">
          <button type="button" className="btn btn-secondary btn-sm" disabled={pendingDisabled} onClick={() => void actions.pull()}>HoYoLAB 지도에서 핀/언핀 데이터 가져오기</button>
          <button type="button" className="btn btn-secondary btn-sm" disabled={pendingDisabled} onClick={() => void actions.push()}>HoYoLAB 지도에 핀/언핀 데이터 적용하기</button>
        </div>

        {pending && <SyncPendingBox pending={pending} onConfirm={() => void actions.confirmPending()} onCancel={actions.cancelPending} />}

        <div className={`status-line${failed ? ' status-error' : ' status-ok'}`} role="status">
          {message}{statusTail(busy, busySeconds)}
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <div className="card-heading">
            <h2 className="card-title">마커 표시 선택 동기화<HelpTip text="HoYoLAB 지도 마커 표시 필터를 앱의 데이터와 동기화합니다." /></h2>
          </div>
        </div>
        <div className="action-bar" style={{ marginTop: 0 }}>
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void actions.pullFilters()} title="자동 반영이 안 될 때 HoYoLAB의 표시 항목을 앱 필터로 한 번 더 맞춥니다.">HoYoLAB 지도에서 마커 표시 필터 가져오기</button>
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void actions.pushFilters()} title="자동 반영이 안 될 때 앱의 필터를 HoYoLAB 표시 항목에 한 번 더 적용합니다.">HoYoLAB 지도에 마커 표시 필터 적용하기</button>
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
