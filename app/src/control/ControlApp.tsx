// 설정( control ) 창: 키보드 포커스가 필요한 작업과 캡처 대상 관리.
// - 검색(마커 종류 필터), 단축키 지정, JSON 내보내기 등 키보드 입력 작업은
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
import CaptureControls from './CaptureControls';
import UpdateSection from './UpdateSection';
import { useReleaseMode } from './model/release';
import { snapshotFailureMessage, wireStoreElectron } from '../overlay/storeSync';
import { colors, helpTipCss, pageHintStyle, pageTitleStyle } from './model/theme';
import HelpTip from './HelpTip';
import { useControlData } from './hooks/useControlData';
import { useLoginToast } from './hooks/useLoginToast';
import LabelSearchSection from './LabelSearchSection';
import ProfilesSection from './ProfilesSection';
import ImportExportSection from './ImportExportSection';
import MinimapSection from './MinimapSection';
import HoyolabMapSection from './HoyolabMapSection';
import ShortcutsSection from './ShortcutsSection';
import RecognitionControls from './RecognitionControls';
import SyncSection from './SyncSection';
import MapCalibrationSection from './MapCalibrationSection';
import DebugSection from './DebugSection';

type PageId = 'start' | 'markers' | 'records' | 'map' | 'controls' | 'sync' | 'advanced';

function wireStoreErrors(reportError: (message: string) => void): () => void {
  return wireStoreElectron(undefined, (failures) => reportError(snapshotFailureMessage(failures)));
}

const NAV_ITEMS: Array<{ id: PageId; label: string; hint: string }> = [
  { id: 'start', label: '시작하기', hint: '게임 연결·캡처' },
  { id: 'markers', label: '마커 표시', hint: '보이는 마커 종류' },
  { id: 'records', label: '내 기록', hint: '프로필·백업' },
  { id: 'map', label: '미니맵·지도 창', hint: '화면에 보이는 방식' },
  { id: 'controls', label: '조작법', hint: '클릭·단축키' },
  { id: 'sync', label: 'HoYoLAB 연동', hint: '계정 연결·기록 맞추기' },
  { id: 'advanced', label: '고급·문제 해결', hint: '위치 맞춤·캡처 확인' },
];

function NavItemButton({ item, active, onSelect }: {
  item: (typeof NAV_ITEMS)[number];
  active: boolean;
  onSelect: (page: PageId) => void;
}): React.ReactElement {
  return (
    <button
      type="button"
      aria-current={active ? 'page' : undefined}
      onClick={() => onSelect(item.id)}
      style={{ textAlign: 'left', padding: '9px 12px', borderRadius: 10, border: active ? `1px solid ${colors.brandSoftBorder}` : '1px solid transparent', background: active ? colors.brandSoft : 'transparent', color: active ? colors.brandDeep : colors.textSecondary, cursor: 'pointer', fontSize: 13, fontWeight: active ? 700 : 500 }}
    >
      <span style={{ display: 'block' }}>{item.label}</span>
      <span style={{ display: 'block', fontSize: 11, fontWeight: 400, color: colors.textMuted, marginTop: 2 }}>{item.hint}</span>
    </button>
  );
}

function NavSidebar({ page, appVersion, onSelect }: { page: PageId; appVersion: string | null; onSelect: (page: PageId) => void }): React.ReactElement {
  return (
    <aside style={{ width: 198, flexShrink: 0, background: colors.surface, borderRight: `1px solid ${colors.border}`, padding: '22px 14px', position: 'sticky', top: 0, height: '100vh', boxSizing: 'border-box' }}>
      <h1 style={{ fontSize: 17, margin: '0 0 2px' }}>Genshin Overlay</h1>
      <p style={{ fontSize: 12, color: colors.textMuted, margin: '0 0 18px' }}>게임 위 수집 마커 설정{appVersion ? ` · v${appVersion}` : ''}</p>
      <nav aria-label="설정 메뉴" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        {NAV_ITEMS.map((item) => (
          <NavItemButton key={item.id} item={item} active={page === item.id} onSelect={onSelect} />
        ))}
      </nav>
      <button
        type="button"
        onClick={() => void bridge.invoke('app:quit')}
        style={{ marginTop: 20, width: '100%', padding: '8px 12px', borderRadius: 10, border: `1px solid ${colors.border}`, background: colors.surface, color: colors.textSecondary, cursor: 'pointer', fontSize: 13 }}
      >
        앱 종료
      </button>
    </aside>
  );
}

function LoginToast({ error, onOpenManager, onDismiss }: { error: string | null; onOpenManager: () => void; onDismiss: () => void }): React.ReactElement {
  return (
    <div
      role="status"
      data-login-toast="1"
      style={{
        position: 'fixed', right: 20, bottom: 20, zIndex: 100,
        display: 'flex', alignItems: 'center', gap: 10, maxWidth: 380,
        padding: '12px 14px', borderRadius: 10,
        background: colors.text, color: colors.textLight,
        border: `1px solid ${colors.successBorder}`,
        boxShadow: colors.shadow,
        fontSize: 12, lineHeight: 1.45,
      }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
        <span>HoYoLAB 연동하려면 로그인이 필요해요.</span>
        {error && <span role="alert" data-login-toast-error="1" style={{ color: colors.textPale }}>{error}</span>}
      </div>
      <button
        type="button"
        onClick={onOpenManager}
        style={{
          flexShrink: 0, padding: '5px 10px', borderRadius: 6,
          background: colors.brand, color: colors.textOnBrand, border: `1px solid ${colors.brandDark}`,
          cursor: 'pointer', fontSize: 12, fontWeight: 600,
        }}
      >
        관리 창 열기
      </button>
      <button
        type="button"
        aria-label="알림 닫기"
        onClick={onDismiss}
        style={{
          flexShrink: 0, width: 22, height: 22, borderRadius: 11,
          background: 'transparent', color: colors.textPale,
          border: `1px solid ${colors.closeBorder}`, cursor: 'pointer', lineHeight: 1,
        }}
      >
        ×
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
      <h2 style={{ ...pageTitleStyle, color: colors.textMuted }}>고급·문제 해결</h2>
      <p style={pageHintStyle}>보통은 만질 필요가 없어요. 마커 위치가 맞지 않거나, 캡처한 화면으로 확인할 때만 써요.</p>
      <MapCalibrationSection state={state} onRefresh={refreshState} />
      <DebugSection state={state} />
      {!release && <>
        <h2 style={{ fontSize: 14 }}>{ko.settings.engine}</h2>
        <pre style={{ background: colors.surfaceAlt, padding: 10, borderRadius: 8, fontSize: 11, whiteSpace: 'pre-wrap' }}>
          {state ? JSON.stringify(state, null, 2) : `로딩 중…\nstate: ${engineState}`}
        </pre>
      </>}
    </>
  );
}

export default function ControlApp(): React.ReactElement {
  const release = useReleaseMode();
  const { state, appVersion, error: loadError, refreshState } = useControlData();
  const loginToast = useLoginToast();
  const engineState = useApp((s) => s.engine.state);
  const [page, setPage] = useState<PageId>('start');
  const [snapshotError, setSnapshotError] = useState<string | null>(null);
  const clickChord = useApp((s) => s.clickChord);

  // storeSync 배선: 시작 snapshot(state:get)과 이벤트(filters/panel/collapsed 포함)를 여기에도 둔다.
  useEffect(() => wireStoreErrors(setSnapshotError), []);

  return (
    <div style={{ display: 'flex', minHeight: '100vh', background: colors.bg, color: colors.text, fontFamily: 'system-ui, sans-serif', lineHeight: 1.55 }}>
      <style>{helpTipCss}</style>
      <NavSidebar page={page} appVersion={appVersion} onSelect={setPage} />

      <main style={{ flex: 1, minWidth: 0, padding: '26px 28px 44px', maxWidth: 900, boxSizing: 'border-box' }}>
        {loadError && (
          <div role="alert" data-control-load-error="1" style={{ marginBottom: 14, padding: '8px 10px', borderRadius: 8, border: `1px solid ${colors.dangerBorder}`, color: colors.danger, background: colors.surface, fontSize: 12 }}>
            {loadError}
          </div>
        )}
        {snapshotError && (
          <div role="alert" data-control-snapshot-error="1" style={{ marginBottom: 14, padding: '8px 10px', borderRadius: 8, border: `1px solid ${colors.dangerBorder}`, color: colors.danger, background: colors.surface, fontSize: 12 }}>
            {snapshotError}
          </div>
        )}
        <div style={{ display: page === 'start' ? 'block' : 'none' }}>
          <h2 style={pageTitleStyle}>시작하기<HelpTip text="처음이라면: 1) 게임 창을 선택하고 캡처 시작 2) 게임으로 돌아가 큰 지도를 열어요. 키 입력이 필요한 설정은 이 창에서 하고, 게임에서는 누를 키를 누른 채 마커를 클릭해요." /></h2>
          <p style={pageHintStyle}>게임 창을 고르고 <b>캡처 시작</b>을 눌러요. 게임으로 돌아간 뒤에는 {clickChord} 키를 누른 채 마커를 클릭하면 수집·즐겨찾기가 바뀌어요.</p>
          <CaptureControls release={release} />
          <UpdateSection />
        </div>

        <div style={{ display: page === 'markers' ? 'block' : 'none' }}>
          <h2 style={pageTitleStyle}>{ko.settings.searchTitle}<HelpTip text="끄면 그 종류의 마커가 지도에서 사라져요. 수집 기록 자체가 지워지는 건 아니에요." /></h2>
          <LabelSearchSection />
        </div>

        <div style={{ display: page === 'records' ? 'block' : 'none' }}>
          <h2 style={pageTitleStyle}>내 기록<HelpTip text="프로필은 수집 기록 묶음이에요. 캐릭터나 계정마다 나눠 둘 수 있어요. 수집·즐겨찾기·보이는 마커 종류는 프로필마다 따로 저장되고, 게임 창 선택과 단축키는 모든 프로필에서 공통이에요." /></h2>
          <p style={pageHintStyle}>수집·즐겨찾기 기록을 따로 나눠 둘 수 있어요.</p>
          <ProfilesSection />
          <h3 style={{ fontSize: 15, margin: '28px 0 4px' }}>기록 백업·옮기기<HelpTip text="내보내기는 지금 기록을 파일로 저장해요. 가져오기는 새 기록으로 만들고, 원래 기록은 그대로 남아요. 전체 백업은 모든 기록을 한 번에 저장해요." /></h3>
          <ImportExportSection />
        </div>

        <div style={{ display: page === 'map' ? 'block' : 'none' }}>
          <MinimapSection />
          <HoyolabMapSection />
        </div>

        <div style={{ display: page === 'controls' ? 'block' : 'none' }}>
          <h2 style={pageTitleStyle}>조작법</h2>
          <p style={pageHintStyle}>마커를 클릭할 때 누를 키와, 화면을 켜고 끄는 단축키를 바꿀 수 있어요.</p>
          <ShortcutsSection />
          <RecognitionControls />
        </div>

        <div style={{ display: page === 'sync' ? 'block' : 'none' }}>
          <h2 style={pageTitleStyle}>{ko.settings.sync}</h2>
          <SyncSection />
        </div>

        <div style={{ display: page === 'advanced' ? 'block' : 'none' }}>
          <AdvancedPage state={state} refreshState={refreshState} release={release} engineState={engineState} />
        </div>
      </main>
      {loginToast.visible && (
        <LoginToast error={loginToast.error} onOpenManager={() => void loginToast.openManager()} onDismiss={loginToast.dismiss} />
      )}
    </div>
  );
}
