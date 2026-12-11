// 설정( control ) 창: 키보드 포커스가 필요한 작업과 캡처 대상 관리.
// - 검색(마커 종류 필터), 단축키 지정, JSON 내보내기 등 키보드 입력 작업은
//   게임 위 패널이 아니라 이 창에서 수행한다(SPEC 확정사항).
// - root 구현의 캡처 시작/중지·창 선택(window_id)·인식 catalog/layer API·진단 출력을
//   보존하여 섹션으로 정리한다. 캡처/인식 흐름 자체는 건드리지 않는다.
// - 종류 필터는 권위값(main filters:set 브로드캐스트+시작 snapshot)을 store로 받아 표시한다:
//   꺼진 필터로 시작했거나 overlay에서 바꾼 값이 이 창에도 그대로 보인다.
// - JSON 가져오기는 새 로컬 전용 프로필을 생성하며 기존 프로필을 보존한다.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { bridge } from '../bridge';
import { useApp } from '../store';
import { ko } from '../i18n.ko';
import CaptureControls from './CaptureControls';
import UpdateSection from './UpdateSection';
import { useReleaseMode } from './release';
import { wireStoreElectron } from '../overlay/storeSync';
import { childrenOf, parentChecked, type LabelRowLike } from '../overlay/panelFilter';
import {CHORD_ALT, CHORD_CTRL, CHORD_META, CHORD_SHIFT, DEFAULT_CLICK_CHORD, clickChordLabel, parseClickChord} from '../../electron/click-chord';
import {HOYOLAB_MAP_DEFAULT_HEIGHT, HOYOLAB_MAP_DEFAULT_WIDTH, HOYOLAB_MAP_MAX_WIDTH, HOYOLAB_MAP_MIN_WIDTH, HOYOLAB_MAP_SIZE_STEP} from '../../electron/hoyolab-map';

type PageId = 'start' | 'markers' | 'records' | 'map' | 'controls' | 'sync' | 'advanced';

const NAV_ITEMS: Array<{ id: PageId; label: string; hint: string }> = [
  { id: 'start', label: '시작하기', hint: '게임 연결·캡처' },
  { id: 'markers', label: '마커 표시', hint: '보이는 마커 종류' },
  { id: 'records', label: '내 기록', hint: '프로필·백업' },
  { id: 'map', label: '미니맵·지도 창', hint: '화면에 보이는 방식' },
  { id: 'controls', label: '조작법', hint: '클릭·단축키' },
  { id: 'sync', label: 'HoYoLAB 연동', hint: '계정 연결·기록 맞추기' },
  { id: 'advanced', label: '고급·문제 해결', hint: '위치 맞춤·캡처 확인' },
];

const pageTitleStyle: React.CSSProperties = { fontSize: 20, margin: '0 0 4px' };
const pageHintStyle: React.CSSProperties = { fontSize: 12, color: '#5b6b63', margin: '0 0 16px' };
const actionButtonStyle: React.CSSProperties = { background: '#0e7a5f', color: '#ffffff', border: '1px solid #0b7a55', padding: '6px 12px', borderRadius: 8, cursor: 'pointer', fontSize: 12 };
const textInputStyle: React.CSSProperties = { padding: 6, borderRadius: 6, border: '1px solid #c9d2cc', background: '#ffffff', color: '#182420', fontSize: 12 };

/** 긴 설명을 물음표 툴팁으로 숨긴다. 올리거나 키보드 포커스를 주면 보인다. */
function HelpTip({ text }: { text: string }): React.ReactElement {
  return <span className="help-tip" data-tip={text} aria-label={text} tabIndex={0}>?</span>;
}

export default function ControlApp(): React.ReactElement {
  const [state, setState] = useState<Record<string, unknown> | null>(null);
  const [appVersion, setAppVersion] = useState<string | null>(null);
  const release = useReleaseMode();
  useEffect(() => {
    void bridge.invoke<{ version?: unknown }>('app:info')
      .then((info) => { if (typeof info?.version === 'string') setAppVersion(info.version); })
      .catch(() => undefined);
  }, []);
  const gameWindows = useApp((s) => s.gameWindows);
  const engine = useApp((s) => s.engine);
  const setEngine = useApp((s) => s.setEngine);
  const setSync = useApp((s) => s.setSync);
  const clickChord = useApp((s) => s.clickChord);
  const [page, setPage] = useState<PageId>('start');

  // storeSync 배선: 시작 snapshot(state:get)과 이벤트(filters/panel/collapsed 포함)를 여기에도 둔다.
  useEffect(() => wireStoreElectron(), []);

  useEffect(() => {
    void bridge.invoke('game:window_list');
    const load = () => { void bridge.invoke('state:get').then((s) => setState(s as Record<string, unknown>)); };
    load();
    const t = setInterval(load, 2000);
    return () => clearInterval(t);
  }, []);
  const refreshState = async (): Promise<void> => {
    const s = await bridge.invoke('state:get');
    setState(s as Record<string, unknown>);
  };

  const stateAny = state as { engine?: unknown; gameWindows?: unknown; sync?: unknown; shortcuts?: unknown } | null;
  useEffect(() => {
    if (!stateAny || (state as {profileEpoch?:number})?.profileEpoch !== useApp.getState().profileEpoch) return;
    if (stateAny.engine) setEngine(stateAny.engine as never);
    if (stateAny.sync) setSync(stateAny.sync as never);
  }, [state, setEngine, setSync]);

  return (
    <div style={{ display: 'flex', minHeight: '100vh', background: '#f4f6f5', color: '#182420', fontFamily: 'system-ui, sans-serif', lineHeight: 1.55 }}>
      <style>{`.help-tip{position:relative;display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;margin-left:6px;border-radius:50%;border:1px solid #b9c6c0;background:#eef5f1;color:#0b7a55;font-size:11px;font-weight:700;cursor:help;vertical-align:middle;flex-shrink:0}.help-tip::after{content:attr(data-tip);position:absolute;bottom:calc(100% + 8px);left:50%;transform:translateX(-50%);width:max-content;max-width:280px;padding:8px 10px;border-radius:8px;background:#182420;color:#f2f7f4;font-size:12px;font-weight:400;line-height:1.5;white-space:normal;opacity:0;pointer-events:none;transition:opacity .15s ease;z-index:60;box-shadow:0 8px 24px rgba(24,36,32,.18)}.help-tip:hover::after,.help-tip:focus-visible::after{opacity:1}.help-tip:focus-visible{outline:2px solid #0b7a55;outline-offset:2px}`}</style>
      <aside style={{ width: 198, flexShrink: 0, background: '#ffffff', borderRight: '1px solid #dde3df', padding: '22px 14px', position: 'sticky', top: 0, height: '100vh', boxSizing: 'border-box' }}>
        <h1 style={{ fontSize: 17, margin: '0 0 2px' }}>Genshin Overlay</h1>
        <p style={{ fontSize: 12, color: '#5b6b63', margin: '0 0 18px' }}>게임 위 수집 마커 설정{appVersion ? ` · v${appVersion}` : ''}</p>
        <nav aria-label="설정 메뉴" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {NAV_ITEMS.map((item) => {
            const active = page === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => setPage(item.id)}
                style={{ textAlign: 'left', padding: '9px 12px', borderRadius: 10, border: active ? '1px solid #bcd8cb' : '1px solid transparent', background: active ? '#e8f3ee' : 'transparent', color: active ? '#0b5d43' : '#33433c', cursor: 'pointer', fontSize: 13, fontWeight: active ? 700 : 500 }}
              >
                <span style={{ display: 'block' }}>{item.label}</span>
                <span style={{ display: 'block', fontSize: 11, fontWeight: 400, color: '#5b6b63', marginTop: 2 }}>{item.hint}</span>
              </button>
            );
          })}
        </nav>
        <button
          type="button"
          onClick={() => void bridge.invoke('app:quit')}
          style={{ marginTop: 20, width: '100%', padding: '8px 12px', borderRadius: 10, border: '1px solid #dde3df', background: '#ffffff', color: '#33433c', cursor: 'pointer', fontSize: 13 }}
        >
          앱 종료
        </button>
      </aside>

      <main style={{ flex: 1, minWidth: 0, padding: '26px 28px 44px', maxWidth: 900, boxSizing: 'border-box' }}>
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
          <h2 style={{ ...pageTitleStyle, color: '#5b6b63' }}>고급·문제 해결</h2>
          <p style={pageHintStyle}>보통은 만질 필요가 없어요. 마커 위치가 맞지 않거나, 캡처한 화면으로 확인할 때만 써요.</p>
          <MapCalibrationSection state={state} onRefresh={refreshState} />
          <DebugSection state={state} />
          {!release && <>
            <h2 style={{ fontSize: 14 }}>{ko.settings.engine}</h2>
            <pre style={{ background: '#f1f4f2', padding: 10, borderRadius: 8, fontSize: 11, whiteSpace: 'pre-wrap' }}>
              {state ? JSON.stringify(state, null, 2) : `로딩 중…\nstate: ${engine.state}`}
            </pre>
          </>}
        </div>
      </main>
    </div>
  );
}

function DebugSection({ state }: { state: Record<string, unknown> | null }): React.ReactElement {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const fromState = (state?.debug as { captureOverlay?: unknown } | undefined)?.captureOverlay;

  useEffect(() => {
    if (typeof fromState === 'boolean') setEnabled(fromState);
  }, [fromState]);

  useEffect(() => {
    let disposed = false;
    void bridge.invoke<{ ok?: boolean; enabled?: boolean }>('debug:capture_overlay')
      .then((r) => { if (!disposed && typeof r?.enabled === 'boolean') setEnabled(r.enabled); })
      .catch(() => undefined);
    return () => { disposed = true; };
  }, []);

  const toggle = async (value: boolean): Promise<void> => {
    setEnabled(value);
    setFailed(false);
    try {
      const r = await bridge.invoke<{ ok?: boolean; enabled?: boolean; error?: string }>('debug:capture_overlay', { enabled: value });
      if (r?.error) { setFailed(true); setMessage(r.error); setEnabled(!value); return; }
      const next = r?.enabled === true;
      setEnabled(next);
      setMessage(next
        ? '이제 스크린샷·녹화에 마커와 HoYoLAB 지도 창이 함께 찍혀요.'
        : '다시 원래대로, 캡처에서는 마커와 지도 창이 찍히지 않아요.');
    } catch (e) {
      setFailed(true);
      setMessage('설정 실패: ' + String(e));
      setEnabled(!value);
    }
  };

  return (
    <section style={{ padding: 16, border: '1px solid #e0b96f', borderRadius: 10, background: '#fffaf0', marginBottom: 20 }}>
      <h2 style={{ fontSize: 15, margin: '0 0 8px' }}>캡처한 화면에 마커 보이게 하기</h2>
      <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
        <input
          type="checkbox"
          checked={enabled === true}
          disabled={enabled === null}
          onChange={(e) => void toggle(e.target.checked)}
        />
        스크린샷·녹화에 마커와 지도 창도 함께 찍기
      </label>
      <p style={{ fontSize: 12, color: failed ? '#b42318' : '#7a5b12', margin: '8px 0 0' }}>
        마커가 어디에 잘못 찍혔는지 캡처로 확인할 때만 켜세요. 확인이 끝나면 꼭 다시 꺼주세요.
        {message ? ` ${message}` : ''}
      </p>
    </section>
  );
}

function MinimapSection(): React.ReactElement {
  const minimap = useApp((s) => s.minimap);
  const map = useApp((s) => s.map);
  const [scale, setScale] = useState(minimap.scale || 1);
  const [enabled, setEnabled] = useState(minimap.enabled);
  const [auto, setAuto] = useState(minimap.auto !== false);
  const [placeCache, setPlaceCache] = useState(minimap.placeCache === true);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    setEnabled(minimap.enabled);
    setAuto(minimap.auto !== false);
    setPlaceCache(minimap.placeCache === true);
    // 서버가 확정한 값으로 맞춘다. 드래그 중에는 같은 값이 돌아오므로 튀지 않는다.
    if (Number.isFinite(minimap.scale) && minimap.scale > 0) setScale(minimap.scale);
  }, [minimap.enabled, minimap.auto, minimap.placeCache, minimap.scale, minimap.anchor_map_id, minimap.anchor_floor]);

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const save = async (patch: { enabled?: boolean; auto?: boolean; placeCache?: boolean; scale?: number }, label: string): Promise<void> => {
    setFailed(false);
    try {
      const r = await bridge.invoke<{ ok?: boolean; error?: string }>('minimap:settings', patch);
      if (r?.error) { setFailed(true); setMessage(r.error); return; }
      setMessage(label);
    } catch (e) {
      setFailed(true);
      setMessage('설정 실패: ' + String(e));
    }
  };

  const changeScale = (value: number): void => {
    if (!Number.isFinite(value)) return;
    const next = Math.min(8, Math.max(.1, value));
    setScale(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { void save({ scale: Number(next.toFixed(3)) }, `미니맵 맞춤을 저장했어요.`); }, 180);
  };

  const anchorNow = async (): Promise<void> => {
    setFailed(false);
    try {
      const r = await bridge.invoke<{ ok?: boolean; reason?: string }>('minimap:anchor_now');
      if (r?.ok) setMessage('큰 지도 중심을 미니맵 기준으로 저장했어요.');
      else { setFailed(true); setMessage(r?.reason ?? '기준을 잡지 못했어요. 큰 지도를 연 뒤 다시 해보세요.'); }
    } catch (e) { setFailed(true); setMessage('기준 설정 실패: ' + String(e)); }
  };

  const clearPlaceCache = async (): Promise<void> => {
    if (!window.confirm('저장해 둔 미니맵 장소를 모두 지울까요?\n지운 뒤에는 큰 지도를 다시 열어야 그 장소를 기억해요.')) return;
    setFailed(false);
    try {
      const r = await bridge.invoke<{ ok?: boolean; error?: string }>('minimap:place_cache_clear');
      if (r?.error) { setFailed(true); setMessage(r.error); return; }
      setMessage('저장해 둔 장소를 지웠어요.');
    } catch (e) { setFailed(true); setMessage('삭제 실패: ' + String(e)); }
  };

  const calibration = minimap.calibration;
  const autoStatus = calibration?.state === 'applied'
    ? `자동 맞춤됨`
    : calibration?.state === 'failed'
      ? `자동 맞춤이 잘 안 됐어요 (${calibration.reason ?? '미니맵 모양이 잘 안 맞아요'})`
      : calibration?.state === 'manual'
        ? `직접 맞춘 값을 쓰고 있어요${minimap.auto ? ' · 다음 지도부터 자동 맞춤' : ''}`
        : minimap.auto
          ? '자동 맞춤 대기 중 · 큰 지도를 닫으면 자동으로 맞춰요'
          : '자동 맞춤 꺼짐';
  const status = minimap.lost ? '위치를 잃었어요 · 큰 지도를 다시 열어 주세요'
    : minimap.calibrating ? '맞추는 중이에요 · 아래에서 크기를 조절해 보세요'
    : minimap.tracking ? '정상적으로 따라가고 있어요'
    : minimap.anchored ? '기준은 잡혔어요 · 미니맵을 기다리는 중'
    : '아직 기준이 없어요 · 큰 지도를 한 번 열어 주세요';
  const stats = minimap.place_cache;
  const cacheStatus = !placeCache ? '장소 기억 꺼짐'
    : stats ? `기억해 둔 장소 ${stats.entries}곳`
    : '장소 기억 준비 중';

  return (
    <section style={{ padding: 18, border: '1px solid #dde3df', borderRadius: 12, background: '#ffffff', marginBottom: 20 }}>
      <h2 style={{ fontSize: 15, margin: '0 0 4px' }}>미니맵 마커<HelpTip text="처음 쓸 때만 지역·층마다 큰 지도를 한 번 열었다 닫아주세요. 그러면 미니맵 크기가 자동으로 맞아요. 지상과 지하층은 각각 따로 맞춰져요. 한 번 맞춰 둔 장소는 기억해 두었다가 워프했거나 앱을 다시 켠 뒤에도 이어서 보여줘요. 워프하거나 미니맵 확대 단계를 바꾸면 큰 지도를 다시 열어 주세요." /></h2>
      <p style={{ fontSize: 12, color: '#5b6b63', margin: '0 0 8px' }}>큰 지도를 열지 않아도, 돌아다닐 때 미니맵 위에 마커를 보여줘요.</p>
      <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => { const value = e.target.checked; setEnabled(value); void save({ enabled: value }, value ? '미니맵 마커를 켰어요.' : '미니맵 마커를 껐어요.'); }}
        />
        미니맵에도 마커 보이기
      </label>
      <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, marginTop: 6 }}>
        <input
          type="checkbox"
          checked={auto}
          onChange={(e) => { const value = e.target.checked; setAuto(value); void save({ auto: value }, value ? '자동 맞춤을 켰어요. (권장)' : '자동 맞춤을 껐어요.'); }}
        />
        자동으로 크기 맞추기 (권장)
      </label>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginTop: 6 }}>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
          <input
            type="checkbox"
            checked={placeCache}
            onChange={(e) => { const value = e.target.checked; setPlaceCache(value); void save({ placeCache: value }, value ? '장소 기억으로 다시 찾기를 켰어요.' : '장소 기억으로 다시 찾기를 껐어요.'); }}
          />
          위치를 잃으면, 기억해 둔 장소에서 자동으로 다시 찾기
        </label>
        <button
          type="button"
          onClick={() => void clearPlaceCache()}
          style={{ cursor: 'pointer', padding: '4px 10px', borderRadius: 6, background: '#b42318', color: '#ffffff', border: '1px solid rgba(180,35,24,0.4)', fontSize: 12 }}
        >저장된 장소 지우기{stats ? ` (${stats.entries}곳)` : ''}</button>
      </div>
      <p style={{ fontSize: 12, color: failed || calibration?.state === 'failed' ? '#b42318' : '#5b6b63', margin: '8px 0' }}>
        {status}{minimap.anchor_floor ? ` · ${minimap.anchor_floor}` : ''} · {autoStatus} · {cacheStatus} · 지금 보이는 마커 {minimap.visible_markers ?? 0}개
      </p>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 12, flexWrap: 'wrap' }}>
        <span>미니맵 크기 맞춤</span>
        <input
          aria-label="미니맵 크기 맞춤 슬라이더"
          type="range"
          min={0.1}
          max={8}
          step={0.01}
          value={scale}
          disabled={!minimap.anchored}
          onChange={(e) => changeScale(Number(e.target.value))}
          style={{ width: 260 }}
        />
        <input
          aria-label="미니맵 크기 맞춤 직접 입력"
          type="number"
          min={0.1}
          max={8}
          step={0.001}
          value={scale}
          disabled={!minimap.anchored}
          onChange={(e) => changeScale(Number(e.target.value))}
          style={{ width: 74 }}
        />
        <span style={{ color: '#5b6b63' }}>마커가 가운데에 너무 몰리면 줄이고, 바깥으로 퍼지면 늘리세요.</span>
        <button
          disabled={!map.open}
          onClick={() => void anchorNow()}
          style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#0e7a5f', color: '#ffffff', border: '1px solid rgba(14,122,95,0.45)' }}
        >큰 지도 중심을 기준으로</button>
      </div>
      <div role="status" style={{ fontSize: 12, marginTop: 6, color: failed ? '#b42318' : '#0b7a55' }}>{message}</div>
    </section>
  );
}

function HoyolabMapSection(): React.ReactElement {
  const status = useApp((s) => s.hoyolabMap);
  const sync = useApp((s) => s.sync);
  const captureStarted = useApp((s) => s.capture.requested);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const [opacity, setOpacity] = useState(status.opacity);
  const [sizeWidth, setSizeWidth] = useState(() => {
    const width = Number(status.bounds?.width);
    return Number.isFinite(width) && width > 0 ? Math.round(width) : HOYOLAB_MAP_DEFAULT_WIDTH;
  });
  const sizeRequest = useRef(0);

  useEffect(() => {
    void bridge.invoke('hoyolab_map:status').catch(() => undefined);
  }, []);

  useEffect(() => {
    setOpacity(status.opacity);
  }, [status.opacity]);

  useEffect(() => {
    const width = Number(status.bounds?.width);
    if (Number.isFinite(width) && width > 0) setSizeWidth(Math.round(width));
  }, [status.bounds?.width]);

  const sizeMax = Math.max(HOYOLAB_MAP_MIN_WIDTH, Math.min(HOYOLAB_MAP_MAX_WIDTH, status.size_max_width || HOYOLAB_MAP_MAX_WIDTH));
  const sizeValue = Math.max(HOYOLAB_MAP_MIN_WIDTH, Math.min(sizeMax, sizeWidth));
  const sizeHeight = Math.round(sizeValue * HOYOLAB_MAP_DEFAULT_HEIGHT / HOYOLAB_MAP_DEFAULT_WIDTH);

  const changeSize = (value: number): void => {
    const next = Math.round(value);
    const seq = ++sizeRequest.current;
    setSizeWidth(next);
    setFailed(false);
    void bridge.invoke<{ ok?: boolean; width?: number; height?: number; error?: string }>('hoyolab_map:size', { width: next })
      .then((r) => {
        if (r?.error || r?.ok === false) {
          setFailed(true);
          setMessage(r?.error ?? '지도 창 크기 설정 실패');
          return;
        }
        if (seq === sizeRequest.current && typeof r?.width === 'number') {
          setSizeWidth(Math.round(r.width));
        }
      })
      .catch((error) => {
        if (seq === sizeRequest.current) {
          setFailed(true);
          setMessage('지도 창 크기 설정 실패: ' + String(error));
        }
      });
  };

  const previewSize = (): void => {
    void bridge.invoke('hoyolab_map:size_preview', { show: true }).catch(() => undefined);
  };

  const changeOpacity = (value: number): void => {
    const next = Math.round(Math.min(1, Math.max(0.3, value)) * 100) / 100;
    setOpacity(next);
    setFailed(false);
    void bridge.invoke<{ ok?: boolean; opacity?: number; error?: string }>('hoyolab_map:opacity', { opacity: next })
      .then((r) => {
        if (r?.error || r?.ok === false) {
          setFailed(true);
          setMessage(r?.error ?? '지도 창 투명도 설정 실패');
        } else if (typeof r?.opacity === 'number') {
          setOpacity(r.opacity);
        }
      })
      .catch((error) => {
        setFailed(true);
        setMessage('지도 창 투명도 설정 실패: ' + String(error));
      });
  };

  const toggleFollow = async (enabled: boolean): Promise<void> => {
    setBusy(true); setFailed(false);
    try {
      const r = await bridge.invoke<{ ok?: boolean; follow?: boolean; error?: string }>('hoyolab_map:follow', { enabled });
      if (r?.error || r?.ok === false) { setFailed(true); setMessage(r?.error ?? '위치 추적 설정 실패'); return; }
      setMessage(r?.follow ? '지도 창이 게임 화면 왼쪽에 붙어서 따라다녀요. 큰 지도를 열면 숨겨져요.' : '지도 창 따라다니기를 껐어요.');
    } catch (error) {
      setFailed(true); setMessage('위치 추적 설정 실패: ' + String(error));
    } finally { setBusy(false); }
  };

  const toggleExtensionAccount = async (enabled: boolean): Promise<void> => {
    setBusy(true); setFailed(false);
    try {
      const r = await bridge.invoke<{ ok?: boolean; extension_account?: boolean; error?: string }>('hoyolab_map:extension_account', { enabled });
      if (r?.error || r?.ok === false) { setFailed(true); setMessage(r?.error ?? '확장 계정 설정 실패'); return; }
      setMessage(r?.extension_account
        ? '이제 확장 프로그램을 켜 두면 지도 창도 자동으로 로그인돼요.'
        : '자동 로그인을 껐어요. 지도 창에서 직접 로그인해 주세요.');
    } catch (error) {
      setFailed(true); setMessage('확장 계정 설정 실패: ' + String(error));
    } finally { setBusy(false); }
  };

  const importSession = async (): Promise<void> => {
    setBusy(true); setFailed(false);
    try {
      const r = await bridge.invoke<{ ok?: boolean; skipped?: boolean; cookies?: number; account?: string | null; error?: string }>('hoyolab_map:import_session');
      if (r?.ok) {
        setMessage(r.skipped
          ? '이미 같은 계정으로 로그인되어 있어요.'
          : `로그인했어요${r.account ? ` (${r.account})` : ''}. 지도 창을 다시 불러올게요.`);
      } else {
        setFailed(true); setMessage(r?.error ?? '확장 계정 세션을 가져오지 못했습니다.');
      }
    } catch (error) {
      setFailed(true); setMessage('확장 계정 세션 실패: ' + String(error));
    } finally { setBusy(false); }
  };

  const toggle = async (enabled: boolean): Promise<void> => {
    setBusy(true); setFailed(false);
    try {
      const r = await bridge.invoke<{ ok?: boolean; enabled?: boolean; error?: string }>('hoyolab_map:toggle', { enabled });
      if (r?.error) { setFailed(true); setMessage(r.error); return; }
      setMessage(r?.enabled ? 'HoYoLAB 지도 창을 켰어요. 켜져 있는 동안에는 미니맵 마커 대신 이 지도 창이 보여요.' : 'HoYoLAB 지도 창을 껐어요. 미니맵 마커가 다시 보여요.');
    } catch (error) {
      setFailed(true); setMessage('설정 실패: ' + String(error));
    } finally { setBusy(false); }
  };

  const interaction = async (): Promise<void> => {
    setBusy(true); setFailed(false);
    try {
      const r = await bridge.invoke<{ ok?: boolean; interaction?: boolean; error?: string }>('hoyolab_map:interaction', { enabled: !status.interaction });
      if (r?.error || r?.ok === false) { setFailed(true); setMessage(r?.error ?? '조작 모드 전환 실패'); return; }
      setMessage(r?.interaction
        ? '이제 지도 창을 직접 만질 수 있어요 (2분 동안). 로그인·검색·이동을 해보세요.'
        : '다시 플레이 모드예요. 지도 창을 눌러도 게임 화면이 벗어나지 않아요.');
    } catch (error) {
      setFailed(true); setMessage('조작 모드 실패: ' + String(error));
    } finally { setBusy(false); }
  };

  const focusNow = async (): Promise<void> => {
    setBusy(true); setFailed(false);
    try {
      const r = await bridge.invoke<{ ok?: boolean; reason?: string; error?: string }>('hoyolab_map:focus_now');
      setFailed(r?.ok !== true);
      setMessage(r?.ok ? '지도를 내 위치로 옮겼어요.' : (r?.reason ?? r?.error ?? '아직 내 위치를 찾지 못했어요. 게임에서 큰 지도를 한 번 열어 보세요.'));
    } catch (error) {
      setFailed(true); setMessage('지도 이동 실패: ' + String(error));
    } finally { setBusy(false); }
  };

  const account = async (): Promise<void> => {
    setBusy(true); setFailed(false);
    try {
      const r = await bridge.invoke<{ ok?: boolean; account?: string; name?: string | null; error?: string }>('hoyolab_map:account');
      if (r?.ok && r.account) {
        setMessage(`HoYoLAB 로그인됨: ${r.name ? `${r.name} (${r.account})` : r.account}`);
      } else {
        setFailed(true); setMessage(r?.error ?? 'HoYoLAB에 로그인되어 있지 않습니다.');
      }
    } catch (error) {
      setFailed(true); setMessage('로그인 확인 실패: ' + String(error));
    } finally { setBusy(false); }
  };

  const resetBounds = async (): Promise<void> => {
    setBusy(true); setFailed(false);
    try {
      const r = await bridge.invoke<{ ok?: boolean; error?: string }>('hoyolab_map:reset_bounds');
      setFailed(r?.ok !== true);
      setMessage(r?.ok ? '지도 창 위치와 크기를 기본값으로 돌렸어요.' : (r?.error ?? '창 위치 초기화 실패'));
    } catch (error) {
      setFailed(true); setMessage('창 위치 초기화 실패: ' + String(error));
    } finally { setBusy(false); }
  };

  const reload = async (): Promise<void> => {
    setBusy(true); setFailed(false);
    try {
      const r = await bridge.invoke<{ ok?: boolean; error?: string }>('hoyolab_map:reload');
      setFailed(r?.ok !== true);
      setMessage(r?.ok ? '지도를 새로고침했어요.' : (r?.error ?? '새로고침 실패'));
    } catch (error) {
      setFailed(true); setMessage('새로고침 실패: ' + String(error));
    } finally { setBusy(false); }
  };

  const stateLabel = !status.enabled
    ? '꺼짐'
    : !status.open
      ? '아직 안 열림'
      : !status.visible
        ? (captureStarted ? '큰 지도 보는 중이라 숨김' : '캡처를 켜면 보여요')
        : status.tracking
          ? (status.page_ready ? '내 위치를 따라가는 중' : '지도 준비 중')
          : '내 위치 찾는 중';
  const mapLabel = status.map_id
    ? `지금 지도: ${status.area_name ?? '확인 중'}${status.floor ? ` · ${status.floor}층` : ''}`
    : '지금 지도 확인 중';
  const lastCenter = status.last_center_at ? new Date(status.last_center_at).toLocaleTimeString() : '-';
  const mapAccount = status.account
    ? `${status.account_name ? `${status.account_name} (${status.account})` : status.account}`
    : (status.session_source === 'extension' ? '확장 계정 확인 중' : '로그인 미확인');
  const extensionAccount = sync.account
    ? `${sync.account_name ? `${sync.account_name} (${sync.account})` : sync.account}`
    : '연결 계정 없음';

  return <section style={{ padding: 18, border: '1px solid #dde3df', borderRadius: 12, background: '#ffffff', marginBottom: 20, fontSize: 12 }}>
    <h2 style={{ fontSize: 15, margin: '0 0 4px' }}>HoYoLAB 지도 창<HelpTip text="지도 가운데에 내 위치와 가는 방향이 화살표로 보여요. 게임에서 큰 지도를 열면 지도 창은 숨고, 닫으면 다시 나타나요. 지도 창을 눌러도 게임 화면이 벗어나지 않고, 마커를 오른쪽 클릭하면 즐겨찾기가 바뀌어요. 확장 프로그램으로 자동 로그인할 수 있고, 로그인 정보는 이 앱에 저장하지 않아요. 이 창에서 바꾼 수집 상태는 HoYoLAB 계정 기록이라, 앱 기록과는 HoYoLAB 연동에서 맞출 수 있어요." /></h2>
    <p style={{ color: '#5b6b63', margin: '0 0 8px' }}>게임 옆에 HoYoLAB 지도를 작은 창으로 띄워요. 켜면 미니맵 마커 대신 이 창이 보여요.</p>
    <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
      <input type="checkbox" checked={status.enabled} disabled={busy} onChange={(e) => void toggle(e.target.checked)} />
      HoYoLAB 지도 창 띄우기
    </label>
    <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 6 }}>
      <input type="checkbox" checked={status.follow} disabled={busy} onChange={(e) => void toggleFollow(e.target.checked)} />
      지도 창이 게임을 따라다니기
    </label>
    <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 6 }}>
      <span>지도 창 불투명도</span>
      <input type="range" min={0.3} max={1} step={0.05} value={opacity} onChange={(e) => changeOpacity(Number(e.target.value))}
        style={{ width: 160, accentColor: '#0b7a55' }} />
      <span style={{ minWidth: 38, color: '#0b7a55' }}>{Math.round(opacity * 100)}%</span>
      <span style={{ color: '#5b6b63' }}>낮을수록 게임 화면이 더 잘 보여요 (기본 80%)</span>
    </label>
    <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 6 }}>
      <span>지도 창 크기</span>
      <input type="range" min={HOYOLAB_MAP_MIN_WIDTH} max={sizeMax} step={HOYOLAB_MAP_SIZE_STEP} value={sizeValue}
        disabled={busy || !status.open}
        onChange={(e) => changeSize(Number(e.target.value))}
        onPointerDown={previewSize}
        style={{ width: 160, accentColor: '#0b7a55' }} />
      <span style={{ minWidth: 86, color: '#0b7a55' }}>{sizeValue} × {sizeHeight}</span>
      <span style={{ color: '#5b6b63' }}>조절하는 동안 미리 보여요.</span>
    </label>
    <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 6 }}>
      <input type="checkbox" checked={status.extension_account} disabled={busy} onChange={(e) => void toggleExtensionAccount(e.target.checked)} />
      브라우저 확장 계정으로 자동 로그인
    </label>
    <div style={{ marginTop: 6, color: failed ? '#b42318' : '#5b6b63' }}>
      상태: {stateLabel} · {mapLabel} · 로그인: {mapAccount} · 마지막으로 내 위치로 옮긴 시간: {lastCenter}
      {status.interaction ? ' · 지금은 지도 만지는 중' : ''}
    </div>
    <div style={{ marginTop: 2, color: '#5b6b63' }}>
      브라우저 확장 계정: {extensionAccount}
    </div>
    {status.last_error && <div style={{ color: '#92580a', marginTop: 4 }}>{status.last_error}</div>}
    <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
      <button disabled={busy || !status.open || !status.visible} onClick={() => void interaction()} style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: status.interaction ? '#92400e' : '#0e7a5f', color: '#ffffff', border: `1px solid ${status.interaction ? '#b54708' : 'rgba(14,122,95,0.45)'}` }}>
        {status.interaction ? '지도 만지기 끄기' : '지도 만지기 (로그인·검색)'}
      </button>
      <button disabled={busy || !status.open} onClick={() => void importSession()} style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#0e7a5f', color: '#ffffff', border: '1px solid rgba(14,122,95,0.45)' }}>확장 프로그램 계정으로 로그인</button>
      <button disabled={busy || !status.open || !status.visible} onClick={() => void focusNow()} style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#0e7a5f', color: '#ffffff', border: '1px solid rgba(14,122,95,0.45)' }}>내 위치로 지도 옮기기</button>
      <button disabled={busy || !status.open} onClick={() => void account()} style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#0e7a5f', color: '#ffffff', border: '1px solid rgba(14,122,95,0.45)' }}>로그인 확인</button>
      <button disabled={busy || !status.open} onClick={() => void reload()} style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#0e7a5f', color: '#ffffff', border: '1px solid rgba(14,122,95,0.45)' }}>지도 새로고침</button>
      <button disabled={busy} onClick={() => void resetBounds()} style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#0e7a5f', color: '#ffffff', border: '1px solid rgba(14,122,95,0.45)' }}>창 위치·크기 기본값으로</button>
    </div>
    {message && <span role="status" style={{ display: 'block', marginTop: 6, color: failed ? '#b42318' : '#0b7a55' }}>{message}</span>}
  </section>;
}

function MapCalibrationSection({ state, onRefresh }: {
  state: Record<string, unknown> | null;
  onRefresh: () => Promise<void>;
}): React.ReactElement {
  interface CalibrationView {
    enabled?: boolean;
    pairs?: number;
    maps?: Array<{ mapId: number; floorId: number | null; pairs: number }>;
    current?: { mapId: number; floorId: number | null; pairs: number; mode: 'affine' | 'idw' | null; coverage: number } | null;
    lastIcons?: { at: number; count: number; kinds: Record<string, number> } | null;
    lastReject?: string | null;
  }
  const cal = (state?.calibration ?? null) as CalibrationView | null;
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (typeof cal?.enabled === 'boolean') setEnabled(cal.enabled);
  }, [cal?.enabled]);

  const toggle = async (value: boolean): Promise<void> => {
    setEnabled(value);
    setFailed(false);
    setBusy(true);
    try {
      const r = await bridge.invoke<{ ok?: boolean; error?: string }>('map_calibration:settings', { enabled: value });
      if (r?.error) { setFailed(true); setMessage(r.error); setEnabled(!value); return; }
      setMessage(value ? '마커 위치 자동 맞춤을 켰어요.' : '마커 위치 자동 맞춤을 껐어요. 저장해 둔 맞춤은 그대로 있어요.');
      await onRefresh();
    } catch (e) {
      setFailed(true); setMessage('설정 실패: ' + String(e)); setEnabled(!value);
    } finally { setBusy(false); }
  };

  const reset = async (mapId?: number): Promise<void> => {
    const scope = mapId === undefined ? '모든 지도' : `지도 ${mapId}`;
    if (!window.confirm(`${scope}의 저장된 마커 맞춤 정보를 지울까요?\n지운 뒤에는 게임을 하면서 다시 익혀요.`)) return;
    setFailed(false);
    setBusy(true);
    try {
      const r = await bridge.invoke<{ ok?: boolean; removed?: number; error?: string }>('map_calibration:clear', mapId === undefined ? {} : { mapId });
      if (r?.error) { setFailed(true); setMessage(r.error); return; }
      setMessage(`${scope} 맞춤 정보를 지웠어요 · ${Number(r?.removed ?? 0)}개 삭제`);
      await onRefresh();
    } catch (e) {
      setFailed(true); setMessage('초기화 실패: ' + String(e));
    } finally { setBusy(false); }
  };

  const current = cal?.current ?? null;
  const currentStatus = current
    ? '지금 이 지도에 맞춤이 적용되고 있어요'
    : '아직 이 지도에 적용된 맞춤이 없어요. 큰 지도를 열고 위치가 확인되면 자동으로 해요.';
  const iconKinds = cal?.lastIcons ? Object.entries(cal.lastIcons.kinds).map(([kind, count]) => `${kind} ${count}`).join(' · ') : '';
  const iconStatus = cal?.lastIcons
    ? `최근에 지도에서 찾은 아이콘 ${cal.lastIcons.count}개${iconKinds ? ` (${iconKinds})` : ''}`
    : '아직 찾은 지도 아이콘이 없어요.';
  const rejectLabel = cal?.lastReject === 'low_confidence' ? '아이콘을 또렷하게 찾지 못했어요'
    : cal?.lastReject === 'no_match' ? '비슷한 HoYoLAB 마커를 찾지 못했어요'
    : cal?.lastReject ? '찾은 아이콘을 쓰지 않았어요'
    : '문제 없어요';
  const savedMaps = cal?.maps?.length ?? 0;

  return (
    <section style={{ padding: 18, border: '1px solid #dde3df', borderRadius: 12, background: '#ffffff', marginBottom: 20 }}>
      <h2 style={{ fontSize: 15, margin: '0 0 4px' }}>마커 위치 자동 맞춤<HelpTip text="게임 지도에 보이는 신상·워프·도메인 아이콘을 보고 같은 종류의 HoYoLAB 마커를 살짝 옮겨 맞춰요. 맞출 정보가 부족하면 원래 위치를 그대로 써요. 이 맞춤 정보는 내 컴퓨터에만 저장되고 인터넷으로 보내지 않아요." /></h2>
      <p style={{ fontSize: 12, color: '#5b6b63', margin: '0 0 8px' }}>게임 지도에 보이는 신상·워프·도메인 아이콘에 맞춰, 마커가 어긋나지 않게 해줘요.</p>
      <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
        <input
          type="checkbox"
          checked={enabled === true}
          disabled={enabled === null || busy}
          onChange={(e) => void toggle(e.target.checked)}
        />
        마커 위치 자동으로 맞추기
      </label>
      <p style={{ fontSize: 12, color: failed ? '#b42318' : '#5b6b63', margin: '8px 0' }}>
        저장된 맞춤 {cal?.pairs ?? 0}개 · {savedMaps}개 지도에서 배웠어요 · {currentStatus}
      </p>
      <p style={{ fontSize: 12, color: '#5b6b63', margin: '0 0 8px' }}>
        {iconStatus} · 마지막으로 안 쓴 이유: {rejectLabel}
      </p>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button
          type="button"
          disabled={busy}
          onClick={() => void reset()}
          style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#b42318', color: '#ffffff', border: '1px solid rgba(180,35,24,0.4)', fontSize: 12 }}
        >맞춤 정보 모두 지우기</button>
        {current && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void reset(current.mapId)}
            style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#fff6e5', color: '#92580a', border: '1px solid rgba(181,71,8,0.35)', fontSize: 12 }}
          >지금 지도만 지우기</button>
        )}
      </div>
      <div role="status" style={{ fontSize: 12, marginTop: 6, color: failed ? '#b42318' : '#0b7a55' }}>{message}</div>
    </section>
  );
}

function SyncSection(): React.ReactElement {
  const sync = useApp((s) => s.sync);
  const profile = useApp((s) => s.profile);
  const setSync = useApp((s) => s.setSync);
  const [busy, setBusy] = useState(false);
  const [busyAt, setBusyAt] = useState(0);
  const [busySeconds, setBusySeconds] = useState(0);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const [follow, setFollow] = useState(false);
  const [pending, setPending] = useState<null | { direction: 'pull' | 'push'; diff: Record<string, unknown> }>(null);
  const linked = Boolean(profile?.kind === 'sync' && sync.account_known && sync.account && profile.account_id === sync.account);

  useEffect(() => {
    void bridge.invoke<{ browserFollow?: boolean }>('state:get').then((state) => setFollow(Boolean(state?.browserFollow))).catch(() => undefined);
  }, []);

  // 확장 버전 일치 표시: 앱이 제공하는 확장과 브라우저에 설치된 확장의 pong 보고 버전을 비교한다.
  // 확장은 자동 업데이트가 안 되므로, 다르면 수동으로 다시 로드하라고 안내만 한다.
  const [extStatus, setExtStatus] = useState<{ bundledVersion?: string | null; installedVersion?: string | null; match?: boolean | null } | null>(null);
  useEffect(() => {
    let disposed = false;
    const loadExt = (): void => {
      void bridge.invoke<{ bundledVersion?: string | null; installedVersion?: string | null; match?: boolean | null }>('extension:status')
        .then((s) => { if (!disposed) setExtStatus(s); })
        .catch(() => undefined);
    };
    loadExt();
    const t = setInterval(loadExt, 5000);
    return () => { disposed = true; clearInterval(t); };
  }, []);

  // 대기 중에는 경과 시간을 세서 보여준다 — 통신이 진행 중인지 사용자가 알 수 있게.
  useEffect(() => {
    if (!busy) return;
    setBusySeconds(0);
    const t = setInterval(() => setBusySeconds(Math.max(0, Math.round((Date.now() - busyAt) / 1000))), 500);
    return () => clearInterval(t);
  }, [busy, busyAt]);

  // 확인 상자는 영원히 열어두지 않는다. 60초 안에 누르지 않으면 안전하게 취소한다.
  useEffect(() => {
    if (!pending) return;
    const t = setTimeout(() => {
      setPending(null);
      setMessage('확인 시간이 지나서 취소했어요. 다시 시도해 주세요.');
    }, 60000);
    return () => clearTimeout(t);
  }, [pending]);

  const refreshState = async (): Promise<void> => {
    const state = await bridge.invoke<{ sync?: unknown }>('state:get');
    if (state?.sync) setSync(state.sync as never);
  };
  const run = async (channel: string, payload?: unknown): Promise<Record<string, unknown> | null> => {
    setBusy(true); setFailed(false); setBusyAt(Date.now()); setMessage('HoYoLAB에 연결하는 중이에요… 잠시 기다려 주세요.');
    try {
      const result = await bridge.invoke<Record<string, unknown>>(channel, payload);
      if (result?.error) { setFailed(true); setMessage(String(result.error)); return null; }
      await refreshState();
      return result;
    } catch (error) {
      setFailed(true); setMessage('실패: ' + String(error));
      return null;
    } finally { setBusy(false); }
  };

  const connect = async (): Promise<void> => {
    const result = await run('sync:connect');
    if (result) {
      const name = result.account_name ? `${String(result.account_name)} (${String(result.account)})` : String(result.account);
      setMessage(`HoYoLAB 계정에 연결했어요: ${name}. 원래 기록은 자동으로 바꾸지 않았어요.`);
    }
  };
  const refresh = async (): Promise<void> => {
    const result = await run('sync:refresh');
    if (result) {
      const count = typeof result.collected === 'number' ? ` (${result.collected}개)` : '';
      setMessage(`HoYoLAB 수집 기록을 불러왔어요${count}.`);
    }
  };
  // 확인은 window.confirm(네이티브 모달)을 쓰지 않는다. Windows에서 전체화면 게임 뒤에
  // 모달이 가려지면 창 전체가 멈춘 것처럼 보인다. 대신 인라인 확인 상자를 띄운다.
  const pull = async (): Promise<void> => {
    const diff = await run('sync:diff');
    if (!diff) return;
    const changed = Number(diff.changed ?? 0);
    if (!changed) { setMessage('HoYoLAB과 앱의 수집 기록이 이미 같습니다.'); return; }
    setPending({ direction: 'pull', diff });
  };
  const push = async (): Promise<void> => {
    const diff = await run('sync:diff');
    if (!diff) return;
    const changed = Number(diff.changed ?? 0);
    if (!changed) { setMessage('HoYoLAB과 앱의 수집 기록이 이미 같습니다.'); return; }
    setPending({ direction: 'push', diff });
  };
  const confirmPending = async (): Promise<void> => {
    if (!pending) return;
    const { direction, diff } = pending;
    setPending(null);
    // diff 스냅샷을 함께 보내 확인 상자에 보여준 상태를 그대로 적용한다(두 번째 원격 읽기 생략).
    const result = direction === 'pull'
      ? await run('sync:apply_remote', { diff })
      : await run('sync:push_all', { diff });
    if (!result) return;
    setMessage(direction === 'pull'
      ? `HoYoLAB 기록을 앱에 넣었어요: ${String(result.changed ?? 0)}개를 바꿨어요.`
      : `HoYoLAB에 보내기 시작했어요: ${String(result.queued ?? 0)}개. 연결이 유지되면 자동으로 전송돼요.`);
  };
  const cancelPending = (): void => {
    setPending(null);
    setMessage('취소했어요.');
  };
  const toggleFollow = async (enabled: boolean): Promise<void> => {
    setBusy(true); setFailed(false);
    try {
      const result = await bridge.invoke<{ ok: boolean; enabled: boolean }>('sync:follow', { enabled });
      setFollow(Boolean(result.enabled));
      setMessage(result.enabled ? '게임 위치를 HoYoLAB 지도에 자동으로 따라가게 했어요.' : '자동 따라가기를 껐어요.');
    } catch (error) {
      setFailed(true); setMessage('설정 실패: ' + String(error));
    } finally { setBusy(false); }
  };
  const focusNow = async (): Promise<void> => {
    const result = await run('sync:focus_now');
    if (!result) return;
    if (result.ok) {
      setMessage(result.stale
        ? '마지막으로 인식한 게임 위치로 HoYoLAB 지도를 이동했습니다. (게임 지도를 열면 최신 위치로 갱신됩니다)'
        : '현재 게임 위치로 HoYoLAB 지도를 이동했습니다.');
    } else { setFailed(true); setMessage(String(result.reason ?? '지도 이동 실패')); }
  };
  // 지도 표시 항목 ↔ 앱 종류 필터. 수동 버튼이며 로그인·프로필 연결이 필요 없다.
  // HoYoLAB 지도는 한 번에 한 지역만 보므로, 지도 탭에 열린 지역 기준으로 각각 적용한다.
  const pullFilters = async (): Promise<void> => {
    const result = await run('sync:filters_pull');
    if (!result) return;
    const mapLabel = typeof result.mapId === 'number' ? `이 지도에서 ` : '';
    setMessage(`${mapLabel}보이던 마커 종류를 앱에도 그대로 적용했어요: 모두 ${String(result.total)}개 (켜짐 ${String(result.on)} · 꺼짐 ${String(result.off)}). 다른 지역도 똑같이 하려면 그 지역을 지도에서 열고 다시 눌러 주세요.`);
  };
  const pushFilters = async (): Promise<void> => {
    const result = await run('sync:filters_push');
    if (!result) return;
    const mapLabel = typeof result.mapId === 'number' ? '이 지도에서는 ' : '';
    setMessage(`${mapLabel}앱에서 켜 둔 마커 종류를 HoYoLAB 지도에도 적용했어요: ${String(result.changed ?? 0)}개를 바꿨어요.`);
  };
  const installExtension = async (): Promise<void> => {
    setBusy(true); setFailed(false); setMessage('확장 프로그램 연결을 준비하는 중…');
    try {
      const result = await bridge.invoke<{ ok: boolean; message?: string; error?: string }>('extension:install');
      if (result.ok) setMessage('준비가 됐어요. 아래 안내대로 확장 프로그램을 불러와 주세요.');
      else { setFailed(true); setMessage(String(result.error ?? '브라우저 확장 설치에 실패했습니다.')); }
    } catch (error) {
      setFailed(true); setMessage('실패: ' + String(error));
    } finally { setBusy(false); }
  };
  const openExtensionFolder = async (): Promise<void> => {
    setBusy(true); setFailed(false);
    try {
      const result = await bridge.invoke<{ ok: boolean; path?: string; error?: string }>('extension:open_folder');
      if (result.ok) setMessage(`확장 폴더를 열었습니다: ${result.path ?? ''}`);
      else { setFailed(true); setMessage(String(result.error ?? '확장 폴더를 열 수 없습니다.')); }
    } catch (error) {
      setFailed(true); setMessage('실패: ' + String(error));
    } finally { setBusy(false); }
  };
  const flush = async (): Promise<void> => {
    setBusy(true); setFailed(false); setMessage('남은 변경을 보내는 중…');
    try {
      const result = await bridge.invoke<number | { error: string }>('sync:flush');
      if (typeof result === 'number') {
        await refreshState();
        setMessage(`남은 변경 ${result}개를 보냈어요.`);
      } else {
        setFailed(true); setMessage(String(result?.error ?? '대기 변경 전송 실패'));
      }
    } catch (error) {
      setFailed(true); setMessage('실패: ' + String(error));
    } finally { setBusy(false); }
  };

  return <section style={{ fontSize: 12, marginBottom: 20, padding: 18, border: '1px solid #dde3df', borderRadius: 12, background: '#ffffff' }}>
    <div>
      확장 프로그램: <span style={{ color: sync.state === 'disconnected' ? '#92580a' : '#0b7a55' }}>{sync.state === 'disconnected' ? '연결 안 됨' : '연결됨'}</span>
      {' · '}HoYoLAB 계정: {sync.account_name ? `${sync.account_name}` : (sync.account ?? '아직 확인 안 됨')}
      {' · '}보낼 변경: {sync.pending_writes}개
      {linked ? <span style={{ color: '#0b7a55' }}> · 지금 쓰는 기록이 연결돼 있어요</span> : <span style={{ color: '#92580a' }}> · 지금 쓰는 기록이 아직 연결되지 않았어요</span>}
    </div>
    <p style={{ color: '#5b6b63', margin: '6px 0 0' }}>아래 버튼으로 HoYoLAB 기록을 가져오거나, 내 기록을 HoYoLAB에 보낼 수 있어요. 바꾸기 전에는 항상 확인을 받아요.</p>
    {sync.last_error && <div style={{ color: '#92580a' }}>{sync.last_error}</div>}
    {sync.interval_missing && <div style={{ color: '#92580a' }}>{sync.interval_missing}</div>}
    {!sync.account_known && <div style={{ color: '#92580a' }}>{ko.status.accountUnknown}</div>}
    <label style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 8, color: '#33433c' }}>
      <input type="checkbox" checked={follow} disabled={busy} onChange={(e) => void toggleFollow(e.target.checked)} />
      게임 위치를 HoYoLAB 지도에 자동으로 따라가기
    </label>
    <div style={{ display: 'flex', gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
      <button disabled={busy || linked} onClick={() => void connect()} style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#0e7a5f', color: '#ffffff', border: '1px solid rgba(14,122,95,0.45)' }}>HoYoLAB 계정 연결</button>
      <button disabled={busy} onClick={() => void refresh()} style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#0e7a5f', color: '#ffffff', border: '1px solid rgba(14,122,95,0.45)' }}>{ko.settings.syncRefresh}</button>
      <button disabled={busy} onClick={() => void focusNow()} style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#0e7a5f', color: '#ffffff', border: '1px solid rgba(14,122,95,0.45)' }}>지금 위치로 HoYoLAB 지도 옮기기</button>
      <button disabled={busy || !linked || pending !== null} onClick={() => void pull()} style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#0e7a5f', color: '#ffffff', border: '1px solid rgba(14,122,95,0.45)' }}>HoYoLAB 기록 가져오기</button>
      <button disabled={busy || !linked || pending !== null} onClick={() => void push()} style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#0e7a5f', color: '#ffffff', border: '1px solid rgba(14,122,95,0.45)' }}>내 기록을 HoYoLAB에 보내기</button>
      <button disabled={busy || !linked || sync.pending_writes === 0} title={sync.pending_writes === 0 ? '지금 보낼 변경이 없어요.' : '남은 변경을 HoYoLAB에 보내요.'} onClick={() => void flush()} style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#0e7a5f', color: '#ffffff', border: '1px solid rgba(14,122,95,0.45)' }}>{ko.settings.syncFlush}</button>
      <button disabled={busy} onClick={() => void pullFilters()} title="HoYoLAB 지도 탭에서 '표시하기'로 체크한 마커 종류만 앱 오버레이에 표시합니다. 지도 탭에 열린 지역 기준이며, 다른 지역은 그 지역을 열고 다시 눌러 주세요." style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#0e7a5f', color: '#ffffff', border: '1px solid rgba(14,122,95,0.45)' }}>지도 표시 → 앱 필터</button>
      <button disabled={busy} onClick={() => void pushFilters()} title="앱의 마커 종류 체크 상태를 HoYoLAB 지도 탭의 '표시하기' 항목에 적용합니다. 지도 탭에 열린 지역 기준입니다." style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#0e7a5f', color: '#ffffff', border: '1px solid rgba(14,122,95,0.45)' }}>앱 필터 → 지도 표시</button>
    </div>
    {pending && (
      <div style={{ marginTop: 8, padding: '8px 10px', borderRadius: 6, border: '1px solid rgba(181,71,8,0.35)', background: '#fff6e5' }}>
        <div style={{ color: '#92580a', fontWeight: 600 }}>
          {pending.direction === 'pull' ? 'HoYoLAB 기록으로 바꿀까요?' : '내 기록을 HoYoLAB에 보낼까요?'}
        </div>
        <div style={{ marginTop: 4, color: '#182420' }}>
          계정: {String(pending.diff.account)} · 바꿀 내용 {Number(pending.diff.changed ?? 0)}개 (새로 표시 {Number(pending.diff.mark ?? 0)} / 표시 해제 {Number(pending.diff.unmark ?? 0)})
        </div>
        <div style={{ marginTop: 4, color: '#5b6b63' }}>바꾸기 전에 지금 기록을 따로 저장해 둬요. 60초 안에 확인하지 않으면 자동으로 취소돼요.</div>
        <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
          <button onClick={() => void confirmPending()} style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#b54708', color: '#ffffff', border: '1px solid rgba(181,71,8,0.45)' }}>{pending.direction === 'pull' ? '앱 기록으로 바꾸기' : 'HoYoLAB에 보내기'}</button>
          <button onClick={cancelPending} style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#0e7a5f', color: '#ffffff', border: '1px solid rgba(14,122,95,0.45)' }}>취소</button>
        </div>
      </div>
    )}
    <details style={{ marginTop: 8, color: '#5b6b63' }}>
      <summary style={{ cursor: 'pointer' }}>처음 한 번만: 브라우저 확장 프로그램 연결하기</summary>
      <div style={{ display: 'flex', gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
        <button disabled={busy} onClick={() => void installExtension()} style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#0e7a5f', color: '#ffffff', border: '1px solid rgba(14,122,95,0.45)' }}>연결 준비하고 폴더 열기</button>
        <button disabled={busy} onClick={() => void openExtensionFolder()} style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#0e7a5f', color: '#ffffff', border: '1px solid rgba(14,122,95,0.45)' }}>확장 프로그램 폴더 열기</button>
      </div>
      <p style={{ color: '#5b6b63', marginBottom: 0 }}>
        자동으로 설치되지는 않아요. <b>연결 준비하고 폴더 열기</b>를 누른 뒤, Chrome은 chrome://extensions, Edge는 edge://extensions에서
        개발자 모드를 켜고 그 폴더를 <b>압축해제된 확장 프로그램 로드</b>로 선택하세요. 브라우저를 완전히 껐다 켜야 적용돼요.
      </p>
      <p style={{
        marginTop: 6, marginBottom: 0, fontWeight: 600,
        color: extStatus?.match === true ? '#0b7a55' : extStatus?.match === false ? '#b54708' : '#5b6b63',
      }}>
        확장 버전 확인:{' '}
        {extStatus?.installedVersion
          ? `설치됨 v${extStatus.installedVersion}`
          : sync.state === 'disconnected'
            ? '브라우저 확장 미연결'
            : '설치 버전 확인 불가 (구버전 확장일 수 있어요)'}
        {extStatus?.bundledVersion ? ` · 앱 포함 v${extStatus.bundledVersion}` : ''}
        {extStatus?.match === true
          ? ' — 버전 일치 ✓'
          : extStatus?.match === false
            ? ' — 버전이 달라요. 위 폴더의 확장을 새로 로드해 주세요.'
            : extStatus?.installedVersion
              ? ' — 앱 포함 버전과 비교할 수 없어요.'
              : ''}
      </p>
    </details>
    <details style={{ marginTop: 8, color: '#5b6b63' }}>
      <summary style={{ cursor: 'pointer' }}>문제가 있을 때 보낼 로그 (진단 로그)</summary>
      <DiagnosticsSection />
    </details>
    <p style={{ color: '#5b6b63' }}>연결은 지금 쓰는 기록에만 적용돼요. 기록을 바꾸는 건 버튼을 눌렀을 때만 해요.</p>
    <span role="status" style={{ color: failed ? '#b42318' : '#0b7a55' }}>{message}{busy ? (busySeconds > 0 ? ` (${busySeconds}초 지남${busySeconds >= 75 ? ' · 조금 오래 걸려요. 끝나지 않으면 아래 진단 로그를 복사해 알려 주세요.' : ''})` : '') : ''}</span>
  </section>;
}

interface DiagnosticRow { t: number; level: string; scope: string; message: string }

/** 문제 보고용 로그 뷰어. 마지막 300줄을 앱 로그에서 그대로 보여 주고 클립보드로 복사한다. */
function DiagnosticsSection(): React.ReactElement {
  const [lines, setLines] = useState<DiagnosticRow[] | null>(null);
  const [note, setNote] = useState('');
  const [loading, setLoading] = useState(false);
  const formatTime = (t: number): string => {
    const d = new Date(t);
    const p = (n: number): string => String(n).padStart(2, '0');
    return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  };
  const rowsToText = (rows: DiagnosticRow[]): string =>
    rows.map((r) => `${formatTime(r.t)} ${r.level} ${r.scope} ${r.message}`).join('\n');
  const fetchRows = async (): Promise<DiagnosticRow[]> => {
    const result = await bridge.invoke<{ ok?: boolean; rows?: DiagnosticRow[] }>('logs:recent', { limit: 300 });
    return result.rows ?? [];
  };
  const load = async (): Promise<void> => {
    setLoading(true);
    try { setLines(await fetchRows()); setNote(''); } catch (error) { setNote('로그를 불러오지 못했습니다: ' + String(error)); } finally { setLoading(false); }
  };
  const copy = async (): Promise<void> => {
    try {
      const rows = lines ?? await fetchRows();
      if (!rows.length) { setNote('로그가 비어 있습니다.'); return; }
      await navigator.clipboard.writeText(rowsToText(rows));
      setLines(rows);
      setNote('클립보드에 복사했습니다. 그대로 붙여넣어 보내 주세요.');
    } catch (error) { setNote('복사 실패: ' + String(error)); }
  };
  return <div style={{ marginTop: 6 }}>
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
      <button disabled={loading} onClick={() => void load()} style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#0e7a5f', color: '#ffffff', border: '1px solid rgba(14,122,95,0.45)' }}>{loading ? '불러오는 중…' : '최근 로그 불러오기'}</button>
      <button onClick={() => void copy()} style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#0e7a5f', color: '#ffffff', border: '1px solid rgba(14,122,95,0.45)' }}>클립보드로 복사</button>
    </div>
    {note && <div style={{ marginTop: 4, color: '#92580a' }}>{note}</div>}
    <pre style={{ marginTop: 6, marginBottom: 0, maxHeight: 180, overflow: 'auto', fontSize: 11, lineHeight: 1.5, whiteSpace: 'pre-wrap', wordBreak: 'break-all', color: '#33433c', background: '#eef2f0', padding: '6px 8px', borderRadius: 6 }}>
      {lines ? (lines.length ? rowsToText(lines) : '(로그 없음)') : '버튼을 누르면 최근 300줄이 표시됩니다.'}
    </pre>
  </div>;
}

/** 마커 종류 필터 표시: store의 권위값(시작 snapshot + filters:set 이벤트)으로 상시 일치한다.
 *  부모 카테고리는 overlay와 동일한 파생 표시(부모 AND 모든 자식 켜짐)를 쓴다. */
function LabelSearchSection(): React.ReactElement {
  const [query, setQuery] = useState('');
  const labels = useApp((s) => s.labels);
  const filters = useApp((s) => s.filters);

  const rows: Array<{ label: (typeof labels)[number]; children: number[]; hasChildren: boolean }> = [];
  for (const l of labels) {
    if ((l as unknown as LabelRowLike).parent_id) continue;
    const kids = childrenOf(labels, l.label_id);
    rows.push({ label: l, children: kids, hasChildren: kids.length > 0 });
    for (const cid of kids) {
      const child = labels.find((x) => (x as unknown as LabelRowLike).label_id === cid);
      if (child) rows.push({ label: child, children: [], hasChildren: false });
    }
  }
  const q = query.trim().toLowerCase();
  const visible = rows.filter((r) => !q || r.label.name.toLowerCase().includes(q));

  const toggle = async (labelId: number, enabled: boolean): Promise<void> => {
    await bridge.invoke('filters:set', { label_id: labelId, enabled });
    // 부모 전파 결과를 권위값으로 재확인(storeSync 구독으로도 즉시 반영된다).

  };

  return (
    <div style={{ marginBottom: 20, padding: 18, border: '1px solid #dde3df', borderRadius: 12, background: '#ffffff' }}>
      <input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={ko.settings.searchPlaceholder}
        style={{ width: 300, padding: 6, borderRadius: 6, border: '1px solid #c9d2cc', background: '#ffffff', color: '#182420' }}
      />
      {labels.length === 0 && <div style={{ fontSize: 12, color: '#5b6b63', marginTop: 6 }}>마커 종류를 불러오는 중…</div>}
      <ul style={{ fontSize: 12, maxHeight: 220, overflowY: 'auto', marginTop: 8 }}>
        {visible.map(({ label, children, hasChildren }) => {
          const enabled = hasChildren
            ? parentChecked(filters, label.label_id, children)
            : (filters[String(label.label_id)] ?? true);
          return (
            <li key={label.label_id} style={{ marginLeft: hasChildren ? 0 : 14, listStyle: 'none' }}>
              <label style={{ display: 'flex', gap: 6, alignItems: 'center', padding: '2px 0' }}>
                <input type="checkbox" checked={enabled} onChange={(e) => void toggle(label.label_id, e.target.checked)} />
                {label.name}
              </label>
            </li>
          );
        })}
      </ul>
      {visible.length === 0 && query.trim() !== '' && <div style={{ fontSize: 12, color: '#5b6b63' }}>찾는 이름이 없어요. 다른 이름으로 검색해 보세요.</div>}
    </div>
  );
}

interface InputStatus {
  clickChord?: string;
  clickChordMask?: number;
  healthy?: boolean;
  receiving?: boolean;
  state?: number;
  clickMode?: boolean;
  mode?: 'map' | 'minimap';
  protection?: {ok?: boolean; error?: string};
  elevation?: {self?: boolean; game?: boolean | null} | null;
}

const MODIFIER_CHOICES = [
  {bit: CHORD_CTRL, label: 'Ctrl'},
  {bit: CHORD_SHIFT, label: 'Shift'},
  {bit: CHORD_ALT, label: 'Alt'},
  {bit: CHORD_META, label: 'Meta'},
] as const;

function ShortcutsSection(): React.ReactElement {
  const mac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform);
  const platform: NodeJS.Platform = mac ? 'darwin' : 'win32';
  const [state, setState] = useState<{ toggle: string; quit: string; clickChord: string } | null>(null);
  const [toggle, setToggle] = useState('');
  const [quit, setQuit] = useState('');
  const [mask, setMask] = useState(DEFAULT_CLICK_CHORD);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const [inputStatus, setInputStatus] = useState<InputStatus | null>(null);

  useEffect(() => {
    let cancelled = false;
    void bridge.invoke<{ shortcuts?: { toggle: string; quit: string }; input?: InputStatus }>('state:get').then((s) => {
      if (cancelled) return;
      const sc = s?.shortcuts ?? null;
      const chord = s?.input?.clickChord ?? 'Shift';
      const parsed = parseClickChord(chord);
      setInputStatus(s?.input ?? null);
      if (sc?.toggle) {
        setState({ toggle: sc.toggle, quit: sc.quit ?? '', clickChord: chord });
        setToggle(sc.toggle);
        setQuit(sc.quit ?? '');
        setMask(parsed.ok ? parsed.mask : DEFAULT_CLICK_CHORD);
      }
    }).catch(() => undefined);
    const timer = setInterval(() => {
      void bridge.invoke<{ input?: InputStatus }>('state:get').then((s) => {
        if (!cancelled) setInputStatus(s?.input ?? null);
      }).catch(() => undefined);
    }, 1000);
    return () => { cancelled = true; clearInterval(timer); };
  }, []);

  const apply = async (): Promise<void> => {
    const chord = clickChordLabel(mask, platform);
    const parsed = parseClickChord(chord);
    if (!parsed.ok) {
      setFailed(true);
      setMessage(parsed.reason);
      return;
    }
    const res = await bridge.invoke<{ ok: boolean; shortcuts?: { toggle: string; quit: string }; clickChord?: string; reason?: string }>(
      'shortcuts:set',
      { toggle: toggle.trim(), quit: quit.trim(), clickChord: chord },
    );
    if (!res.ok) {
      // 원자적 교체 실패: 이전 키/조합키가 유지된다. 실패 사유를 표시한다.
      setFailed(true);
      setMessage(res.reason ?? '적용 실패');
      return;
    }
    setFailed(false);
    setMessage(ko.settings.shortcutApplyDone);
    // 성공 리턴값이 곧 권위값 — 등록에 성공해 확정된 키만 표시(가짜 active 기록 금지).
    if (res.shortcuts) {
      const appliedChord = res.clickChord ?? chord;
      const applied = parseClickChord(appliedChord);
      setState({ ...res.shortcuts, clickChord: appliedChord });
      if (applied.ok) setMask(applied.mask);
    }
  };

  const toggleBit = (bit: number, on: boolean): void => {
    setMask((current) => on ? current | bit : current & ~bit);
  };
  const toggleClickMode = async (): Promise<void> => {
    const res = await bridge.invoke<{ ok: boolean; clickMode?: boolean; error?: string }>('input:set_click_mode', {});
    if (!res.ok) {
      setFailed(true);
      setMessage(res.error ?? '클릭 모드 전환 실패');
      return;
    }
    setFailed(false);
    setMessage(res.clickMode ? ko.settings.clickModeOn : ko.settings.clickModeOff);
  };
  const protection = inputStatus?.protection;
  const elevation = inputStatus?.elevation;
  const helperLabel = inputStatus?.healthy ? '정상' : '아직 준비 중';
  const receivingLabel = inputStatus?.receiving ? '마커 위에서만 켜짐' : '게임으로 통과 중';
  const protectionLabel = protection?.ok ? (protection.error ? '일부만 실패 (클릭은 계속 돼요)' : '정상') : '실패';
  const modeLabel = inputStatus?.mode === 'minimap' ? ko.settings.inputModeMinimap : ko.settings.inputModeMap;

  return (
    <div style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 20, padding: 18, border: '1px solid #dde3df', borderRadius: 12, background: '#ffffff' }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <span>{ko.settings.shortcutToggle}</span>
        <input value={toggle} onChange={(e) => setToggle(e.target.value)} placeholder="CommandOrControl+Alt+O"
          style={{ width: 220, padding: 6, borderRadius: 6, border: '1px solid #c9d2cc', background: '#ffffff', color: '#182420' }} />
        <span>{ko.settings.shortcutQuit}</span>
        <input value={quit} onChange={(e) => setQuit(e.target.value)} placeholder="CommandOrControl+Alt+Shift+O"
          style={{ width: 220, padding: 6, borderRadius: 6, border: '1px solid #c9d2cc', background: '#ffffff', color: '#182420' }} />
      </div>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <span>{ko.settings.clickChord}</span><HelpTip text={ko.settings.clickChordNote} />
        {MODIFIER_CHOICES.map((choice) => (
          <label key={choice.bit} style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
            <input
              type="checkbox"
              checked={(mask & choice.bit) !== 0}
              onChange={(e) => toggleBit(choice.bit, e.target.checked)}
            />
            {choice.bit === CHORD_META ? (mac ? 'Cmd' : 'Win') : choice.label}
          </label>
        ))}
        <span style={{ color: '#5b6b63' }}>선택: {clickChordLabel(mask, platform)}</span>
        <button onClick={() => void apply()} style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#0e7a5f', color: '#ffffff', border: '1px solid rgba(14,122,95,0.45)' }}>
          {ko.settings.shortcutApply}
        </button>
      </div>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <button onClick={() => void toggleClickMode()} style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: inputStatus?.clickMode ? '#92400e' : '#0e7a5f', color: '#ffffff', border: `1px solid ${inputStatus?.clickMode ? '#b54708' : 'rgba(14,122,95,0.45)'}` }}>
          {ko.settings.clickMode}: {inputStatus?.clickMode ? '켜짐' : '꺼짐'} — {inputStatus?.clickMode ? ko.settings.clickModeOff : ko.settings.clickModeOn}
        </button>
        <HelpTip text={ko.settings.clickModeNote} />
      </div>
      {message && <span style={{ color: failed ? '#b42318' : '#0b7a55' }}>{message}</span>}
      {state && <span style={{ color: '#5b6b63' }}>(지금 적용된 키: {state.toggle} / {state.quit} / 마커 클릭 {state.clickChord})</span>}
      {inputStatus && <details style={{ color: '#5b6b63' }}>
        <summary style={{ cursor: 'pointer' }}>클릭이 안 될 때 확인하는 자세한 상태</summary>
        <span>
          {ko.settings.inputDiagnostics}: {ko.settings.inputChord}={inputStatus.clickChord ?? '-'} · {ko.settings.inputState}={inputStatus.state ?? 0} · {ko.settings.inputMode}={modeLabel} · {ko.settings.inputHelper}={helperLabel} · {ko.settings.inputReceiving}={receivingLabel} · {ko.settings.inputProtection}={protectionLabel}
        </span>
      </details>}
      {elevation?.game === true && elevation?.self === false && (
        <span style={{ color: '#b54708' }}>{ko.settings.elevationWarning}</span>
      )}
      {protection?.error && <span style={{ color: '#b42318' }}>{protection.error}</span>}
    </div>
  );
}

function ProfilesSection(): React.ReactElement {
  const profile = useApp(s => s.profile);
  const profiles = useApp(s => s.profiles);
  const [name,setName] = useState('');
  const [message,setMessage] = useState('');
  const run = async (channel:string,payload?:unknown):Promise<void> => {
    const r = await bridge.invoke<{ok?:boolean;error?:string;reason?:string}>(channel,payload);
    setMessage(r.error ?? r.reason ?? (r.ok ? '완료' : '실패'));
  };
  return <section style={{fontSize:12,marginBottom:20,padding:18,border:'1px solid #dde3df',borderRadius:12,background:'#ffffff'}}>
    <select aria-label="지금 쓸 기록" value={profile?.id ?? ''} onChange={e => void run('profiles:switch',{id:e.target.value})}>
      {profiles.map(p => <option key={p.id} value={p.id}>{p.name} ({p.kind === 'local' ? '이 컴퓨터에만 저장' : 'HoYoLAB과 연결됨'})</option>)}
    </select>
    <input aria-label="새 기록 이름" placeholder="새 이름" maxLength={80} style={textInputStyle} value={name} onChange={e => setName(e.target.value)} />
    <button disabled={!name.trim()} onClick={() => void run('profiles:create',{name})} style={actionButtonStyle}>새 기록 만들기</button>
    <button disabled={!profile || !name.trim()} onClick={() => void run('profiles:rename',{name})} style={actionButtonStyle}>이름 바꾸기</button>
    <button onClick={() => void run('undo')} style={actionButtonStyle}>마지막 변경 되돌리기</button>
    <span role="status">{message}</span>
  </section>;
}

function ImportExportSection(): React.ReactElement {
  const [message,setMessage] = useState('');
  const run = async (channel:string):Promise<void> => {
    const r = await bridge.invoke<{ok?:boolean;error?:string;reason?:string;profile_id?:string}>(channel);
    setMessage(r.error ?? r.reason ?? (r.ok ? (r.profile_id ? '새 기록으로 가져왔어요. 위 목록에서 골라 주세요.' : '저장했어요.') : '실패'));
  };
  return <section style={{fontSize:12,marginBottom:20,padding:18,border:'1px solid #dde3df',borderRadius:12,background:'#ffffff'}}>
    <button onClick={() => void run('profiles:import_file')} style={actionButtonStyle}>백업 파일 가져오기 (새 기록으로)</button>
    <button onClick={() => void run('profiles:export_file')} style={actionButtonStyle}>지금 기록 저장하기</button>
    <button onClick={() => void run('profiles:backup')} style={actionButtonStyle}>전체 기록 백업하기</button>
    <p>저장한 파일에는 수집·즐겨찾기·보이는 마커 종류가 들어 있어요. 가져와도 지금 기록은 그대로 남아요.</p>
    <span role="status">{message}</span>
  </section>;
}

function RecognitionControls(): React.ReactElement {
  const [catalog, setCatalog] = useState<{ maps: Array<{ id: number; name: string }>; floors: Array<{ id: number; group_id: number; name: string }> }>({ maps: [], floors: [] });
  const [mode, setMode] = useState<'auto' | 'surface' | 'floor'>('auto');
  const [mid, setMid] = useState('');
  const [fid, setFid] = useState('');
  const [message,setMessage]=useState('');
  const [applying,setApplying]=useState(false);
  const apply=async()=>{
    setApplying(true);setMessage('인식 설정 적용 중…');
    try{
      const r=await bridge.invoke<{error?:string}>('recognition:layer',{mode,map_id:mid?Number(mid):null,floor_id:fid?Number(fid):null});
      setMessage(r?.error ?? '적용했어요. 다음 화면부터 새 설정으로 확인할게요.');
    }catch(e){setMessage('적용 실패: '+String(e));}
    finally{setApplying(false);}
  };
  useEffect(() => { void bridge.invoke<typeof catalog>('recognition:catalog').then(setCatalog); }, []);
  return <section style={{ marginTop: 16, padding: 18, border: '1px solid #dde3df', borderRadius: 12, background: '#ffffff' }}>
    <h2 style={{ fontSize: 15 }}>지도가 잘못 인식될 때<HelpTip text="자동으로 인식이 안 되면 마커를 숨겨요. 잘못된 위치에 보이는 것보다 안 보이는 쪽이 낫기 때문이에요. 직접 골라도 그 층이 맞는지 확인한 뒤에 보여줘요." /></h2>
    <p style={{ fontSize: 12, color: '#5b6b63', marginTop: 0 }}>보통은 자동이 좋아요. 마커가 엉뚱한 층에 보이거나 안 보일 때만 여기서 직접 골라 주세요.</p>
    <select aria-label="지도 수동 선택" value={mid} onChange={e => setMid(e.target.value)}><option value="">지도 자동</option>{catalog.maps.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}</select>
    <select aria-label="층 수동 선택 방식" value={mode} onChange={e => setMode(e.target.value as typeof mode)}><option value="auto">층도 자동</option><option value="surface">지상으로 보기</option><option value="floor">층을 직접 고르기</option></select>
    {mode === 'floor' && <select aria-label="층 직접 선택" value={fid} onChange={e => setFid(e.target.value)}><option value="">층 고르기</option>{catalog.floors.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}</select>}
    <button disabled={applying || (mode === 'floor' && !fid)} onClick={()=>void apply()} style={actionButtonStyle}>{applying?'적용하는 중…':'적용하기'}</button>
    <p role="status">{message}</p>
  </section>;
}
