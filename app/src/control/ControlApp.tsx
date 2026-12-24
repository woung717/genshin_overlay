// 설정( control ) 창: 키보드 포커스가 필요한 작업과 캡처 대상 관리.
// - 검색(마커 종류 필터), 키 설정 지정, JSON 내보내기 등 키보드 입력 작업은
//   게임 위 패널이 아니라 이 창에서 수행한다(SPEC 확정사항).
// - root 구현의 캡처 시작/중지·창 선택(window_id)·인식 catalog/layer API·진단 출력을
//   보존하여 섹션으로 정리한다. 캡처/인식 흐름 자체는 건드리지 않는다.
// - 종류 필터는 권위값(main filters:set 브로드캐스트+시작 snapshot)을 store로 받아 표시한다:
//   꺼진 필터로 시작했거나 overlay에서 바꾼 값이 이 창에도 그대로 보인다.
// - JSON 가져오기는 새 로컬 전용 프로필을 생성하며 기존 프로필을 보존한다.
import React, { useEffect, useState } from 'react';
import { bridge } from '../bridge';
import { useApp, type EngineStateName } from '../store';
import { ko } from '../i18n.ko';
import CaptureControls, { acceptCapture } from './CaptureControls';
import MarkerDisplaySwitch from './MarkerDisplaySwitch';
import { UpdateSectionView } from './UpdateSection';
import { useUpdateSection, type UpdateSectionApi } from './hooks/useUpdateSection';
import { updateProgress } from './model/updateSectionState';
import { useReleaseMode } from './model/release';
import { responseEnvelopeFailure } from './model/controlActions';
import type { CaptureDiagnostics } from '../../electron/capture/capture-status';
import { snapshotFailureMessage, wireStoreElectron } from '../overlay/storeSync';
import { controlCss, helpTipCss } from './model/theme';
import HelpTip from './HelpTip';
import { Icon, type IconName } from '../ui/Icon';
import { useControlData } from './hooks/useControlData';
import { useLoginToast } from './hooks/useLoginToast';
import LabelSearchSection from './LabelSearchSection';
import ProfilesSection from './ProfilesSection';
import MinimapSection from './MinimapSection';
import HoyolabMapSection from './HoyolabMapSection';
import { activeMarkerDisplayMode } from './model/controlLabels';
import ShortcutsSection from './ShortcutsSection';

import SyncSection from './SyncSection';
import MapCalibrationSection from './MapCalibrationSection';
import DebugSection from './DebugSection';
import LoggingSection from './LoggingSection';

type PageId = 'start' | 'markers' | 'profiles' | 'map' | 'controls' | 'sync' | 'advanced';

function wireStoreErrors(reportError: (message: string) => void): () => void {
  return wireStoreElectron(undefined, (failures) => reportError(snapshotFailureMessage(failures)));
}

const PRIMARY_NAV: Array<{ id: PageId; label: string; icon: IconName }> = [
  { id: 'start', label: '시작하기', icon: 'home' },
  { id: 'map', label: '미니맵·지도 창', icon: 'map' },
  { id: 'sync', label: 'HoYoLAB 연동', icon: 'link' },
  { id: 'markers', label: '마커 표시', icon: 'layers' },
  { id: 'controls', label: '키 설정', icon: 'keyboard' },
  { id: 'profiles', label: '프로필', icon: 'user' },
];

const ADVANCED_NAV: { id: PageId; label: string; icon: IconName } = { id: 'advanced', label: '고급·문제 해결', icon: 'wrench' };

function NavItemButton({ item, active, onSelect }: {
  item: { id: PageId; label: string; icon: IconName };
  active: boolean;
  onSelect: (page: PageId) => void;
}): React.ReactElement {
  return (
    <button
      type="button"
      className={`nav-item${active ? ' is-active' : ''}`}
      aria-current={active ? 'page' : undefined}
      onClick={() => onSelect(item.id)}
    >
      <Icon name={item.icon} size={15} />
      {item.label}
    </button>
  );
}

function NavSidebar({ page, appVersion, onSelect }: { page: PageId; appVersion: string | null; onSelect: (page: PageId) => void }): React.ReactElement {
  return (
    <aside className="sidebar">
      <div className="brand">
        <span className="brand-mark" aria-hidden="true"><Icon name="pin" size={18} /></span>
        <div className="brand-copy">
          <h1 className="brand-name">Genshin Overlay</h1>
          <span className="brand-version">{appVersion ? `v${appVersion}` : ' '}</span>
        </div>
      </div>
      <nav aria-label="설정 메뉴" className="nav">
        {PRIMARY_NAV.map((item) => (
          <NavItemButton key={item.id} item={item} active={page === item.id} onSelect={onSelect} />
        ))}
        <div className="nav-spacer" aria-hidden="true" />
        <div className="nav-divider" aria-hidden="true" />
        <NavItemButton item={ADVANCED_NAV} active={page === ADVANCED_NAV.id} onSelect={onSelect} />
      </nav>
      <button type="button" className="quit-btn" onClick={() => void bridge.invoke('app:quit')}>
        <Icon name="power" size={14} />
        앱 종료
      </button>
    </aside>
  );
}

function OverlayTestButton(): React.ReactElement {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const run = async (): Promise<void> => {
    setPending(true);
    setError('');
    try {
      const r = await bridge.invoke<{ ok?: boolean; error?: string; reason?: string; capture?: CaptureDiagnostics }>('overlay:test');
      const record = r && typeof r === 'object' ? r : null;
      if (record?.capture) acceptCapture(record.capture);
      const failure = responseEnvelopeFailure(r, '오버레이 표시 테스트 실패');
      if (failure) setError(failure);
    } catch (e) {
      setError('오버레이 표시 테스트 실패: ' + String(e));
    } finally {
      setPending(false);
    }
  };
  return (
    <div className="top-actions">
      {error && <span role="alert" className="top-action-error">{error}</span>}
      <button
        type="button"
        data-capture-action="test"
        className="btn btn-secondary btn-sm"
        disabled={pending}
        onClick={() => void run()}
      >
        오버레이 표시 테스트
      </button>
    </div>
  );
}

function LoginToast({ error, onOpenManager, onSuppress }: { error: string | null; onOpenManager: () => void; onSuppress: () => void }): React.ReactElement {
  return (
    <div role="status" data-login-toast="1" className="toast">
      <div className="toast-copy">
        <span className="toast-title">HoYoLAB과 연동하려면 로그인이 필요합니다.</span>
        {error && <span role="alert" data-login-toast-error="1" className="toast-error">{error}</span>}
      </div>
      <button type="button" className="btn btn-primary btn-sm" onClick={onOpenManager}>HoYoLAB 지도창 열기</button>
      <button type="button" className="btn btn-ghost btn-sm" onClick={onSuppress}>더 이상 표시하지 않기</button>
    </div>
  );
}

function UpdateToast({ api, onDismiss }: { api: UpdateSectionApi; onDismiss: () => void }): React.ReactElement | null {
  const { ui, startDownload, applyDownload, openRelease } = api;
  const latest = ui.latest;
  if (!latest || !ui.updateAvailable) return null;
  const downloading = ui.dl?.phase === 'downloading';
  const downloaded = ui.dl?.phase === 'downloaded';
  const progress = updateProgress(ui.dl);
  const runUpdate = (): void => {
    if (downloaded) void applyDownload();
    else if (!latest.asset) void openRelease();
    else void startDownload();
  };
  const actionLabel = downloaded ? '지금 적용하고 재시작' : downloading ? '업데이트 중…' : '업데이트';
  return (
    <div role="status" data-update-toast="1" className="toast">
      <div className="toast-copy">
        <span className="toast-title">새 버전 v{latest.version}이 있습니다.</span>
        <span className="toast-desc">
          {downloading
            ? `새 버전으로 업데이트하는 중…${progress > 0 ? ` ${progress}%` : ''}`
            : downloaded
              ? '다운로드를 마쳤습니다. 지금 적용하면 앱이 다시 실행됩니다.'
              : '새 버전으로 업데이트할 수 있습니다.'}
        </span>
        {ui.failed && ui.message && <span role="alert" data-update-toast-error="1" className="toast-error">{ui.message}</span>}
      </div>
      <button type="button" className="btn btn-primary btn-sm" disabled={downloading} onClick={runUpdate}>{actionLabel}</button>
      <button type="button" aria-label="업데이트 알림 닫기" className="toast-close" onClick={onDismiss}>
        <Icon name="close" size={14} />
      </button>
    </div>
  );
}

function AdvancedPage({ state, refreshState, release, engineState }: {
  state: Record<string, unknown> | null;
  refreshState: () => Promise<void>;
  release: boolean;
  engineState: EngineStateName;
}): React.ReactElement {
  return (
    <>
      <header className="page-header">
        <h2 className="page-title">
          고급·문제 해결
          <HelpTip text="마커 위치와 캡처 화면을 점검합니다." />
        </h2>
      </header>
      <MapCalibrationSection state={state} onRefresh={refreshState} />
      <DebugSection state={state} />
      <LoggingSection state={state} />
      {!release && (
        <details className="details" style={{ marginTop: 4 }}>
          <summary>엔진 상태</summary>
          <pre className="code-block">
            {state ? JSON.stringify(state, null, 2) : `로딩 중…\nstate: ${engineState}`}
          </pre>
        </details>
      )}
    </>
  );
}

export default function ControlApp(): React.ReactElement {
  const release = useReleaseMode();
  const { state, appVersion, error: loadError, refreshState } = useControlData();
  const loginToast = useLoginToast();
  const update = useUpdateSection();
  const [dismissedUpdateVersion, setDismissedUpdateVersion] = useState<string | null>(null);
  const showUpdateToast = Boolean(update.ui.updateAvailable && update.ui.latest && update.ui.latest.version !== dismissedUpdateVersion);
  const engineState = useApp((s) => s.engine.state);
  const minimapEnabled = useApp((s) => s.minimap.enabled);
  const hoyolabEnabled = useApp((s) => s.hoyolabMap.enabled);
  const activeDisplayMode = activeMarkerDisplayMode(minimapEnabled, hoyolabEnabled);
  const [page, setPage] = useState<PageId>('start');
  const [snapshotError, setSnapshotError] = useState<string | null>(null);

  // storeSync 배선: 시작 snapshot(state:get)과 이벤트(filters/panel/collapsed 포함)를 여기에도 둔다.
  useEffect(() => wireStoreErrors(setSnapshotError), []);

  // HoYoLAB 연동 패널이 보이는 동안에만 메인에서 지도 창 로그인 세션을 주기 확인한다.
  useEffect(() => {
    void bridge.invoke('hoyolab_map:sync_panel', { visible: page === 'sync' }).catch(() => undefined);
    return () => {
      if (page === 'sync') void bridge.invoke('hoyolab_map:sync_panel', { visible: false }).catch(() => undefined);
    };
  }, [page]);

  const hidden = (id: PageId): React.CSSProperties => ({ display: page === id ? 'block' : 'none' });

  return (
    <div className="control-app">
      <style>{controlCss}</style>
      <style>{helpTipCss}</style>
      <NavSidebar page={page} appVersion={appVersion} onSelect={setPage} />

      <main className="main">
        {page === 'start' && <OverlayTestButton />}
        <div className="page">
          {loadError && (
            <div role="alert" data-control-load-error="1" className="notice notice-danger" style={{ marginBottom: 12 }}>{loadError}</div>
          )}
          {snapshotError && (
            <div role="alert" data-control-snapshot-error="1" className="notice notice-danger" style={{ marginBottom: 12 }}>{snapshotError}</div>
          )}

          <div style={hidden('start')}>
            <header className="page-header">
              <h2 className="page-title">
                시작하기
              </h2>
            </header>
            <CaptureControls release={release} />
            <MarkerDisplaySwitch />
            <UpdateSectionView api={update} />
          </div>

          <div style={hidden('markers')}>
            <header className="page-header">
              <h2 className="page-title">
                {ko.settings.searchTitle}
              </h2>
            </header>
            <LabelSearchSection />
          </div>

          <div style={hidden('profiles')}>
            <header className="page-header">
              <h2 className="page-title">
                프로필
              </h2>
            </header>
            <ProfilesSection />
          </div>

          <div style={hidden('map')}>
            <header className="page-header">
              <h2 className="page-title">
                미니맵·지도 창
              </h2>
            </header>
            <MinimapSection highlighted={activeDisplayMode === 'minimap'} />
            <HoyolabMapSection highlighted={activeDisplayMode === 'hoyolab'} />
          </div>

          <div style={hidden('controls')}>
            <header className="page-header">
              <h2 className="page-title">
                키 설정
              </h2>
            </header>
            <ShortcutsSection />
          </div>

          <div style={hidden('sync')}>
            <header className="page-header">
              <h2 className="page-title">
                {ko.settings.sync}
              </h2>
            </header>
            <SyncSection />
          </div>

          <div style={hidden('advanced')}>
            <AdvancedPage state={state} refreshState={refreshState} release={release} engineState={engineState} />
          </div>
        </div>
      </main>
      <div className="toast-stack" style={{ right: 20, bottom: 20 }}>
        {showUpdateToast && (
          <UpdateToast api={update} onDismiss={() => setDismissedUpdateVersion(update.ui.latest?.version ?? null)} />
        )}
        {loginToast.visible && (
          <LoginToast error={loginToast.error} onOpenManager={() => void loginToast.openManager()} onSuppress={loginToast.suppress} />
        )}
      </div>
    </div>
  );
}
