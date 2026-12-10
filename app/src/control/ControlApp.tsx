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
import { useReleaseMode } from './release';
import { wireStoreElectron } from '../overlay/storeSync';
import { childrenOf, parentChecked, type LabelRowLike } from '../overlay/panelFilter';
import {CHORD_ALT, CHORD_CTRL, CHORD_META, CHORD_SHIFT, DEFAULT_CLICK_CHORD, clickChordLabel, parseClickChord} from '../../electron/click-chord';
import {HOYOLAB_MAP_DEFAULT_HEIGHT, HOYOLAB_MAP_DEFAULT_WIDTH, HOYOLAB_MAP_MAX_WIDTH, HOYOLAB_MAP_MIN_WIDTH, HOYOLAB_MAP_SIZE_STEP} from '../../electron/hoyolab-map';

export default function ControlApp(): React.ReactElement {
  const [state, setState] = useState<Record<string, unknown> | null>(null);
  const release = useReleaseMode();
  const gameWindows = useApp((s) => s.gameWindows);
  const engine = useApp((s) => s.engine);
  const setEngine = useApp((s) => s.setEngine);
  const setSync = useApp((s) => s.setSync);
  const clickChord = useApp((s) => s.clickChord);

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
    <div style={{ fontFamily: 'system-ui, sans-serif', background: '#0f1216', color: '#e7f2ee', minHeight: '100vh', padding: 20 }}>
      <h1 style={{ fontSize: 18, margin: 0 }}>Genshin Overlay</h1>
      <button onClick={() => void bridge.invoke('app:quit')} style={{float:'right'}}>앱 종료</button>
      <p style={{ fontSize: 12, color: '#9fb0a9' }}>
        {ko.panel.inputHint.replace('{chord}', clickChord)} 검색·단축키·가져오기 같은 키보드 입력은 이 창에서만 한다.
      </p>

      <CaptureControls release={release} />
      <DebugSection state={state} />
      <MinimapSection />
      <HoyolabMapSection />
      <MapCalibrationSection state={state} onRefresh={refreshState} />
      <h2 style={{ fontSize: 14 }}>{ko.settings.searchTitle}</h2>
      <LabelSearchSection />

      <h2 style={{fontSize:14}}>진행 기록 프로필</h2>
      <ProfilesSection />

      <RecognitionControls />

      <h2 style={{ fontSize: 14 }}>{ko.settings.shortcuts}</h2>
      <ShortcutsSection />

      <h2 style={{ fontSize: 14 }}>{ko.settings.import} / {ko.settings.export}</h2>
      <ImportExportSection />

      {!release && <>
        <h2 style={{ fontSize: 14 }}>{ko.settings.engine}</h2>
        <pre style={{ background: '#161b23', padding: 10, borderRadius: 8, fontSize: 11, whiteSpace: 'pre-wrap' }}>
          {state ? JSON.stringify(state, null, 2) : `로딩 중…\nstate: ${engine.state}`}
        </pre>
      </>}

      <h2 style={{ fontSize: 14 }}>{ko.settings.sync}</h2>
      <SyncSection />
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
        ? '오버레이/지도 창 캡처를 허용했습니다. 이제 스크린샷·녹화에 마커와 HoYoLAB 지도 창이 함께 찍힙니다.'
        : '오버레이/지도 창 캡처를 다시 제외했습니다.');
    } catch (e) {
      setFailed(true);
      setMessage('설정 실패: ' + String(e));
      setEnabled(!value);
    }
  };

  return (
    <section style={{ padding: 16, border: '1px solid #8f7a4a', borderRadius: 10, background: '#211d15', marginBottom: 20 }}>
      <h2 style={{ fontSize: 15, margin: '0 0 8px' }}>진단</h2>
      <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
        <input
          type="checkbox"
          checked={enabled === true}
          disabled={enabled === null}
          onChange={(e) => void toggle(e.target.checked)}
        />
        디버그: 오버레이·지도 창을 화면 캡처에 포함
      </label>
      <p style={{ fontSize: 12, color: failed ? '#ff9d9d' : '#c9b98d', margin: '8px 0 0' }}>
        켜면 전체 화면 스크린샷·화면 녹화에 마커와 HoYoLAB 지도 창이 함께 찍힙니다. 위치 확인이 끝나면 반드시 다시 끄세요.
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
    timer.current = setTimeout(() => { void save({ scale: Number(next.toFixed(3)) }, `미니맵 배율 ${next.toFixed(3)} 저장됨`); }, 180);
  };

  const anchorNow = async (): Promise<void> => {
    setFailed(false);
    try {
      const r = await bridge.invoke<{ ok?: boolean; reason?: string }>('minimap:anchor_now');
      if (r?.ok) setMessage('큰 지도 중심을 미니맵 기준으로 저장했습니다.');
      else { setFailed(true); setMessage(r?.reason ?? '기준을 잡지 못했습니다.'); }
    } catch (e) { setFailed(true); setMessage('기준 설정 실패: ' + String(e)); }
  };

  const clearPlaceCache = async (): Promise<void> => {
    if (!window.confirm('저장된 미니맵 장소 캐시를 모두 삭제할까요?\n삭제 후에는 큰 지도나 자동 보정으로 다시 검증한 장소부터 캐시가 쌓입니다.')) return;
    setFailed(false);
    try {
      const r = await bridge.invoke<{ ok?: boolean; error?: string }>('minimap:place_cache_clear');
      if (r?.error) { setFailed(true); setMessage(r.error); return; }
      setMessage('장소 캐시를 삭제했습니다.');
    } catch (e) { setFailed(true); setMessage('캐시 삭제 실패: ' + String(e)); }
  };

  const calibration = minimap.calibration;
  const autoStatus = calibration?.state === 'applied'
    ? `자동 보정됨 · 배율 ${Number(calibration.scale ?? minimap.scale).toFixed(3)}${calibration.inliers ? ` · 일치 ${calibration.inliers}` : ''}`
    : calibration?.state === 'failed'
      ? `자동 보정 실패 · ${calibration.reason ?? '지형 일치 부족'}`
      : calibration?.state === 'manual'
        ? `수동 배율 사용 중${minimap.auto ? ' · 다음 지도에서 자동 보정' : ''}`
        : minimap.auto
          ? '자동 보정 대기 · 큰 지도를 닫으면 맞춥니다'
          : '자동 보정 꺼짐';
  const status = minimap.lost ? '추적 끊김 · 큰 지도를 다시 열어 주세요'
    : minimap.calibrating ? '보정 중 · 설정 창에서 배율을 맞추세요'
    : minimap.tracking ? '추적 중'
    : minimap.anchored ? '기준 있음 · 미니맵 대기'
    : '기준 없음 · 큰 지도를 한 번 열어 주세요';
  const stats = minimap.place_cache;
  const cacheStatus = !placeCache ? '장소 캐시 꺼짐'
    : stats ? `장소 캐시 ${stats.entries}곳 · 복구 ${stats.restores}회`
    : '장소 캐시 준비 중';

  return (
    <section style={{ padding: 16, border: '1px solid #6f8f84', borderRadius: 10, background: '#171e27', marginBottom: 20 }}>
      <h2 style={{ fontSize: 15, margin: '0 0 8px' }}>미니맵 마커</h2>
      <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => { const value = e.target.checked; setEnabled(value); void save({ enabled: value }, value ? '미니맵 마커를 켰습니다.' : '미니맵 마커를 껐습니다.'); }}
        />
        월드 뷰 미니맵에 마커 표시
      </label>
      <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, marginTop: 6 }}>
        <input
          type="checkbox"
          checked={auto}
          onChange={(e) => { const value = e.target.checked; setAuto(value); void save({ auto: value }, value ? '자동 보정을 켰습니다.' : '자동 보정을 껐습니다.'); }}
        />
        큰 지도 이미지로 배율·기준 자동 보정
      </label>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginTop: 6 }}>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
          <input
            type="checkbox"
            checked={placeCache}
            onChange={(e) => { const value = e.target.checked; setPlaceCache(value); void save({ placeCache: value }, value ? '장소 캐시 복구를 켰습니다.' : '장소 캐시 복구를 껐습니다.'); }}
          />
          검증된 장소 캐시로 추적이 끊긴 마커 복구
        </label>
        <button
          type="button"
          onClick={() => void clearPlaceCache()}
          style={{ cursor: 'pointer', padding: '4px 10px', borderRadius: 6, background: '#3a1d1d', color: '#ffd7d7', border: '1px solid rgba(255,157,157,0.45)', fontSize: 12 }}
        >장소 캐시 삭제{stats ? ` (${stats.entries}곳)` : ''}</button>
      </div>
      <p style={{ fontSize: 12, color: failed || calibration?.state === 'failed' ? '#ff9d9d' : '#9fb0a9', margin: '8px 0' }}>
        {status}{minimap.anchor_floor ? ` · 층 ${minimap.anchor_floor}` : ''} · {autoStatus} · {cacheStatus} · 표시 중인 마커 {minimap.visible_markers ?? 0}개
      </p>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 12, flexWrap: 'wrap' }}>
        <span>미니맵 배율</span>
        <input
          aria-label="미니맵 배율"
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
          aria-label="미니맵 배율 직접 입력"
          type="number"
          min={0.1}
          max={8}
          step={0.001}
          value={scale}
          disabled={!minimap.anchored}
          onChange={(e) => changeScale(Number(e.target.value))}
          style={{ width: 74 }}
        />
        <span style={{ color: '#9fb0a9' }}>지도 px / 화면 px</span>
        <button
          disabled={!map.open}
          onClick={() => void anchorNow()}
          style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#1d3b31', color: '#e7f2ee', border: '1px solid rgba(125,238,192,0.4)' }}
        >큰 지도 중심을 기준으로</button>
      </div>
      <p style={{ fontSize: 11, lineHeight: 1.55, color: '#9fb0a9', marginBottom: 0 }}>
        지역·층마다 큰 지도를 한 번 열었다 닫으면, 엔진이 큰 지도 화면과 미니맵 지형의 특이점을 직접 맞춰 배율과 기준 위치를
        자동으로 갱신합니다. 지도가 플레이어 중심이 아니어도 플레이어 화살표를 찾아 기준을 잡습니다.
        지상과 지하층은 배율을 따로 저장하므로 같은 지도라도 층이 다르면 그 층에 맞는 배율을 씁니다.
        자동 보정이 실패하면 마지막 배율을 그대로 쓰며, 위 슬라이더로 직접 맞출 수 있습니다.
        마커가 중앙에 너무 모이면 배율을 낮추고 바깥으로 퍼지면 높입니다.
        장소 캐시는 큰 지도로 한 번 검증한 장소를 기억해, 텔레포트 후 돌아오거나 앱을 다시 켰을 때
        큰 지도 없이 마커를 복구합니다. 캐시에 없는 장소에서는 잘못된 위치를 표시하지 않고 숨깁니다.
        텔레포트하거나 미니맵 확대 단계가 바뀌면 큰 지도를 다시 열어 주세요.
      </p>
      <div role="status" style={{ fontSize: 12, marginTop: 6, color: failed ? '#ff9d9d' : '#7deec0' }}>{message}</div>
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
      setMessage(r?.follow ? '지도 창이 월드에서 게임 화면 왼쪽에 붙어 실시간으로 따라갑니다. 게임 지도 화면에서는 숨깁니다.' : '지도 창 위치 따라가기를 껐습니다. 저장된 위치를 씁니다.');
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
        ? '브라우저 확장 계정 자동 로그인을 켰습니다. 확장/지도 창이 준비되면 적용됩니다.'
        : '확장 계정 자동 로그인을 껐습니다. 지도 창에서 직접 로그인합니다.');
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
          ? '이미 같은 확장 계정 세션이 적용되어 있습니다.'
          : `확장 계정 세션을 적용했습니다${r.account ? ` (${r.account})` : ''}. 지도 창이 다시 로드됩니다.`);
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
      setMessage(r?.enabled ? 'HoYoLAB 지도 창을 켰습니다. 미니맵 마커는 창을 끌 때까지 숨기며, 캡처 중일 때 지도가 표시됩니다.' : 'HoYoLAB 지도 창을 껐습니다. 미니맵 마커가 다시 표시됩니다.');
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
        ? '조작 모드: 2분 동안 지도 창에서 로그인·검색·드래그가 가능합니다.'
        : '플레이 모드: 지도 창 클릭이 게임 포커스를 빼앗지 않습니다.');
    } catch (error) {
      setFailed(true); setMessage('조작 모드 실패: ' + String(error));
    } finally { setBusy(false); }
  };

  const focusNow = async (): Promise<void> => {
    setBusy(true); setFailed(false);
    try {
      const r = await bridge.invoke<{ ok?: boolean; reason?: string; error?: string }>('hoyolab_map:focus_now');
      setFailed(r?.ok !== true);
      setMessage(r?.ok ? '현재 인식된 캐릭터 위치로 지도 중심을 옮겼습니다.' : (r?.reason ?? r?.error ?? '아직 위치가 인식되지 않았습니다.'));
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
      setMessage(r?.ok ? '지도 창 위치와 크기를 기본값으로 되돌렸습니다.' : (r?.error ?? '창 위치 초기화 실패'));
    } catch (error) {
      setFailed(true); setMessage('창 위치 초기화 실패: ' + String(error));
    } finally { setBusy(false); }
  };

  const reload = async (): Promise<void> => {
    setBusy(true); setFailed(false);
    try {
      const r = await bridge.invoke<{ ok?: boolean; error?: string }>('hoyolab_map:reload');
      setFailed(r?.ok !== true);
      setMessage(r?.ok ? '지도 페이지를 새로고침했습니다.' : (r?.error ?? '새로고침 실패'));
    } catch (error) {
      setFailed(true); setMessage('새로고침 실패: ' + String(error));
    } finally { setBusy(false); }
  };

  const stateLabel = !status.enabled
    ? '꺼짐'
    : !status.open
      ? '창 없음'
      : !status.visible
        ? (captureStarted ? '게임 지도 화면 · 숨김' : '캡처 중지 · 숨김')
        : status.tracking
          ? (status.page_ready ? '캐릭터 추적 중' : '지도 페이지 준비 중')
          : '위치 대기';
  const mapLabel = status.map_id
    ? `지도 ${status.map_id}${status.area_name ? ` · ${status.area_name}` : ''}${status.floor ? ` · 층 ${status.floor}` : ''}`
    : '지도 미확인';
  const lastCenter = status.last_center_at ? new Date(status.last_center_at).toLocaleTimeString() : '-';
  const mapAccount = status.account
    ? `${status.account_name ? `${status.account_name} (${status.account})` : status.account}`
    : (status.session_source === 'extension' ? '확장 계정 확인 중' : '로그인 미확인');
  const extensionAccount = sync.account
    ? `${sync.account_name ? `${sync.account_name} (${sync.account})` : sync.account}`
    : '연결 계정 없음';

  return <section style={{ padding: 16, border: '1px solid #3d5d52', borderRadius: 10, background: '#111a17', marginBottom: 20, fontSize: 12 }}>
    <h2 style={{ fontSize: 15, margin: '0 0 8px' }}>HoYoLAB 지도 창</h2>
    <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
      <input type="checkbox" checked={status.enabled} disabled={busy} onChange={(e) => void toggle(e.target.checked)} />
      미니맵 마커 대신 HoYoLAB 지도 창 표시
    </label>
    <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 6 }}>
      <input type="checkbox" checked={status.follow} disabled={busy} onChange={(e) => void toggleFollow(e.target.checked)} />
      게임 화면 위치 실시간 따라가기 — 월드 왼쪽에 붙이고, 게임 지도 화면에서는 숨김
    </label>
    <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 6 }}>
      <span>지도 창 불투명도</span>
      <input type="range" min={0.3} max={1} step={0.05} value={opacity} onChange={(e) => changeOpacity(Number(e.target.value))}
        style={{ width: 160, accentColor: '#7deec0' }} />
      <span style={{ minWidth: 38, color: '#7deec0' }}>{Math.round(opacity * 100)}%</span>
      <span style={{ color: '#9fb0a9' }}>낮출수록 게임 화면이 더 비칩니다 (기본 80%)</span>
    </label>
    <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 6 }}>
      <span>지도 창 크기</span>
      <input type="range" min={HOYOLAB_MAP_MIN_WIDTH} max={sizeMax} step={HOYOLAB_MAP_SIZE_STEP} value={sizeValue}
        disabled={busy || !status.open}
        onChange={(e) => changeSize(Number(e.target.value))}
        onPointerDown={previewSize}
        style={{ width: 160, accentColor: '#7deec0' }} />
      <span style={{ minWidth: 86, color: '#7deec0' }}>{sizeValue} × {sizeHeight}</span>
      <span style={{ color: '#9fb0a9' }}>432:600 비율을 유지합니다. 슬라이더를 움직이는 동안 지도 창이 보입니다.</span>
    </label>
    <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 6 }}>
      <input type="checkbox" checked={status.extension_account} disabled={busy} onChange={(e) => void toggleExtensionAccount(e.target.checked)} />
      브라우저 확장 계정으로 자동 로그인
    </label>
    <div style={{ marginTop: 6, color: failed ? '#ff9d9d' : '#9fb0a9' }}>
      상태: {stateLabel} · {mapLabel} · 지도 창 계정: {mapAccount} · 마지막 중심 이동: {lastCenter}
      {status.interaction ? ' · 조작 모드' : ''}
    </div>
    <div style={{ marginTop: 2, color: '#9fb0a9' }}>
      브라우저 확장 계정: {extensionAccount}
    </div>
    {status.last_error && <div style={{ color: '#ffcf9a', marginTop: 4 }}>{status.last_error}</div>}
    <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
      <button disabled={busy || !status.open || !status.visible} onClick={() => void interaction()} style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: status.interaction ? '#3b1d1d' : '#1d3b31', color: '#e7f2ee', border: `1px solid ${status.interaction ? '#f5ce71' : 'rgba(125,238,192,0.4)'}` }}>
        {status.interaction ? '플레이 모드로' : '조작 모드 (로그인·검색)'}
      </button>
      <button disabled={busy || !status.open} onClick={() => void importSession()} style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#1d3b31', color: '#e7f2ee', border: '1px solid rgba(125,238,192,0.4)' }}>확장 계정으로 지금 로그인</button>
      <button disabled={busy || !status.open || !status.visible} onClick={() => void focusNow()} style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#1d3b31', color: '#e7f2ee', border: '1px solid rgba(125,238,192,0.4)' }}>현재 위치로 이동</button>
      <button disabled={busy || !status.open} onClick={() => void account()} style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#1d3b31', color: '#e7f2ee', border: '1px solid rgba(125,238,192,0.4)' }}>로그인 확인</button>
      <button disabled={busy || !status.open} onClick={() => void reload()} style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#1d3b31', color: '#e7f2ee', border: '1px solid rgba(125,238,192,0.4)' }}>페이지 새로고침</button>
      <button disabled={busy} onClick={() => void resetBounds()} style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#1d3b31', color: '#e7f2ee', border: '1px solid rgba(125,238,192,0.4)' }}>창 위치·크기 초기화</button>
    </div>
    <p style={{ color: '#9fb0a9', margin: '8px 0 0' }}>
      지도 창은 실제 HoYoLAB 인터랙티브 맵을 임베드합니다. <b>브라우저 확장 계정으로 자동 로그인</b>이 켜져 있고
      확장이 연결되어 있으면, 확장이 로그인된 HoYoLAB 계정의 최소 인증 쿠키만 받아 지도 창 세션에 넣습니다.
      쿠키 값은 앱 로그/DB에 저장하지 않습니다. 자동 로그인이 안 되면 <b>확장 계정으로 지금 로그인</b>을 누르거나
      <b>조작 모드</b>에서 직접 로그인하세요.
    </p>
    <p style={{ color: '#9fb0a9', margin: '4px 0 0' }}>
      지도 중앙에는 캐릭터 위치와 이동 방향 화살표가 표시됩니다. 게임에서 큰 지도를 열면 지도 창은 자동으로
      숨겨지고, 지도를 닫으면 왼쪽에 다시 나타납니다. 캡처를 중지하면 지도 창도 함께 숨겨지고, 다시 캡처를
      시작하면 같은 페이지 세션으로 나타납니다(페이지를 새로 로드하지 않음). 지도창이 켜져 있는 동안 5초마다
      미니맵 지형을 지도 이미지와 대조해 위치 오차를 자동 보정합니다. 창은 타이틀 표시줄 없이 표시되며, 위
      슬라이더로 불투명도와 창 크기를 바꿀 수 있습니다(기본 80%, 432×600). 크기 슬라이더는 432:600 비율을
      유지하며, 조절하는 동안에는 캡처/지도 화면 상태와 무관하게 지도 창을 잠시 보여 줍니다.
      플레이 중에는 창을 클릭해도 게임 포커스를 빼앗지 않으며, 마커 호버 툴팁과 HoYoLAB 수집/해제는 페이지 그대로
      동작합니다. 앱 즐겨찾기는 마커 <b>우클릭</b>으로 토글됩니다. 좁은 창에서도 마커 설명 팝업이 창 안에
      맞춰 표시되며, 클릭해도 지도 중심이 밀리지 않습니다. 팝업 이미지를 클릭하면 창 크기에 맞춰 크게 볼 수
      있습니다. 지도 창을 열면 왼쪽 마커 표시 선택 패널은 접힌 상태로 시작하고, 필요할 때 직접 펼칠 수
      있습니다. 지도 창의 수집/해제는 HoYoLAB 계정 상태이며, 앱 프로필 기록과는 별도입니다. 필요하면 기존
      동기화 구역의 <b>HoYoLAB → 앱</b>으로 맞출 수 있습니다.
    </p>
    {message && <span role="status" style={{ display: 'block', marginTop: 6, color: failed ? '#ff8f8f' : '#7deec0' }}>{message}</span>}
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
      setMessage(value ? '지도 아이콘 보정을 켰습니다.' : '지도 아이콘 보정을 껐습니다. 저장된 페어는 유지됩니다.');
      await onRefresh();
    } catch (e) {
      setFailed(true); setMessage('설정 실패: ' + String(e)); setEnabled(!value);
    } finally { setBusy(false); }
  };

  const reset = async (mapId?: number): Promise<void> => {
    const scope = mapId === undefined ? '모든 지도' : `지도 ${mapId}`;
    if (!window.confirm(`${scope}의 저장된 지도 보정 페어를 삭제할까요?\n삭제 후 다음 지도 프레임에서 다시 수집됩니다.`)) return;
    setFailed(false);
    setBusy(true);
    try {
      const r = await bridge.invoke<{ ok?: boolean; removed?: number; error?: string }>('map_calibration:clear', mapId === undefined ? {} : { mapId });
      if (r?.error) { setFailed(true); setMessage(r.error); return; }
      setMessage(`${scope} 보정 초기화 완료 · 페어 ${Number(r?.removed ?? 0)}개 삭제`);
      await onRefresh();
    } catch (e) {
      setFailed(true); setMessage('초기화 실패: ' + String(e));
    } finally { setBusy(false); }
  };

  const current = cal?.current ?? null;
  const currentStatus = current
    ? `현재 map ${current.mapId} · floor ${current.floorId ?? '지상'} · 페어 ${current.pairs}개 · 필드 ${current.mode ?? '없음'} · coverage ${Math.round((current.coverage ?? 0) * 100)}%`
    : '현재 지도/층 없음 · 큰 지도를 열고 위치가 확인되면 표시됩니다.';
  const iconKinds = cal?.lastIcons ? Object.entries(cal.lastIcons.kinds).map(([kind, count]) => `${kind} ${count}`).join(' · ') : '';
  const iconStatus = cal?.lastIcons
    ? `최근 아이콘 ${cal.lastIcons.count}개 (${iconKinds || '-'}) · ${new Date(cal.lastIcons.at).toLocaleTimeString()}`
    : '아직 게임 아이콘을 검출하지 않았습니다.';
  const rejectLabel = cal?.lastReject === 'low_confidence' ? '저신뢰 아이콘만 검출됨'
    : cal?.lastReject === 'no_match' ? '같은 종류의 HoYoLAB 점을 찾지 못함'
    : cal?.lastReject ? cal.lastReject : '없음';
  const savedMaps = cal?.maps?.length ?? 0;

  return (
    <section style={{ padding: 16, border: '1px solid #6f8f84', borderRadius: 10, background: '#171e27', marginBottom: 20 }}>
      <h2 style={{ fontSize: 15, margin: '0 0 8px' }}>지도 아이콘 보정</h2>
      <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
        <input
          type="checkbox"
          checked={enabled === true}
          disabled={enabled === null || busy}
          onChange={(e) => void toggle(e.target.checked)}
        />
        지도 아이콘 보정
      </label>
      <p style={{ fontSize: 12, color: failed ? '#ff9d9d' : '#9fb0a9', margin: '8px 0' }}>
        저장된 페어 {cal?.pairs ?? 0}개 · {savedMaps}개 지도/층 · {currentStatus}
      </p>
      <p style={{ fontSize: 12, color: '#9fb0a9', margin: '0 0 8px' }}>
        {iconStatus} · 마지막 거부: {rejectLabel}
      </p>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button
          type="button"
          disabled={busy}
          onClick={() => void reset()}
          style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#3a1d1d', color: '#ffd7d7', border: '1px solid rgba(255,157,157,0.45)', fontSize: 12 }}
        >지도 보정 초기화</button>
        {current && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void reset(current.mapId)}
            style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#2b2313', color: '#ffcf9a', border: '1px solid rgba(255,207,154,0.45)', fontSize: 12 }}
          >현재 지도만 초기화</button>
        )}
      </div>
      <p style={{ fontSize: 11, lineHeight: 1.55, color: '#9fb0a9', margin: '8px 0 0' }}>
        게임 지도에 보이는 워프·신상·도메인 아이콘을 기준으로 같은 종류의 HoYoLAB 마커를 맞춥니다.
        구조물은 아이콘 위치로 스냅하고, HoYoLAB에 없는 아이콘은 임시 구조물 마커로 표시합니다.
        주변 수집품은 저장된 페어의 국소 오프셋으로만 보정하며, 앵커가 부족하거나 coverage 밖이면 원래 좌표를 그대로 씁니다.
        보정 데이터는 로컬 DB에만 저장되고 서버로 전송되지 않습니다. 개발 빌드는 기본 켜짐, 패키지 빌드는 기본 꺼짐입니다.
      </p>
      <div role="status" style={{ fontSize: 12, marginTop: 6, color: failed ? '#ff9d9d' : '#7deec0' }}>{message}</div>
    </section>
  );
}

function SyncSection(): React.ReactElement {
  const sync = useApp((s) => s.sync);
  const profile = useApp((s) => s.profile);
  const map = useApp((s) => s.map);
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
      setMessage('확인 대기 시간이 지나 덮어쓰기를 취소했습니다. 다시 시도해 주세요.');
    }, 60000);
    return () => clearTimeout(t);
  }, [pending]);

  const refreshState = async (): Promise<void> => {
    const state = await bridge.invoke<{ sync?: unknown }>('state:get');
    if (state?.sync) setSync(state.sync as never);
  };
  const run = async (channel: string, payload?: unknown): Promise<Record<string, unknown> | null> => {
    setBusy(true); setFailed(false); setBusyAt(Date.now()); setMessage('브라우저 확장 응답 대기 중…');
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
      setMessage(`HoYoLAB 계정에 연결했습니다: ${name}. 기존 기록은 자동으로 덮어쓰지 않았습니다.`);
    }
  };
  const refresh = async (): Promise<void> => {
    const result = await run('sync:refresh');
    if (result) {
      const count = typeof result.collected === 'number' ? ` (${result.collected}개 표시)` : '';
      const mapId = typeof result.mapId === 'number' ? ` · 지도 ${result.mapId}` : '';
      setMessage(`원격 수집 상태를 읽었습니다${mapId}${count}.`);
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
      ? `HoYoLAB 기록을 앱에 반영했습니다: ${String(result.changed ?? 0)}개 변경. 백업: ${String(result.backup ?? '')}`
      : `원격 반영 작업을 큐에 넣었습니다: ${String(result.queued ?? 0)}개. 연결이 유지되면 자동 전송·재조회합니다.`);
  };
  const cancelPending = (): void => {
    setPending(null);
    setMessage('덮어쓰기를 취소했습니다.');
  };
  const toggleFollow = async (enabled: boolean): Promise<void> => {
    setBusy(true); setFailed(false);
    try {
      const result = await bridge.invoke<{ ok: boolean; enabled: boolean }>('sync:follow', { enabled });
      setFollow(Boolean(result.enabled));
      setMessage(result.enabled ? '게임 지도 위치를 HoYoLAB 지도에 자동 반영합니다.' : '자동 지도 이동을 껐습니다.');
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
    const mapLabel = typeof result.mapId === 'number' ? `지도 ${String(result.mapId)}의 ` : '';
    setMessage(`${mapLabel}표시 항목을 앱 마커 종류에 반영했습니다: 항목 ${String(result.total)}개 (켜짐 ${String(result.on)} · 꺼짐 ${String(result.off)}). 다른 지역은 그 지역을 지도 탭에 열고 다시 눌러 주세요.`);
  };
  const pushFilters = async (): Promise<void> => {
    const result = await run('sync:filters_push');
    if (!result) return;
    const mapLabel = typeof result.mapId === 'number' ? `지도 ${String(result.mapId)}` : '지도 탭';
    setMessage(`${mapLabel}의 표시 항목을 앱 마커 종류에 맞췄습니다: ${String(result.changed ?? 0)}개 변경 (대상 ${String(result.considered ?? 0)}개).`);
  };
  const installExtension = async (): Promise<void> => {
    setBusy(true); setFailed(false); setMessage('브라우저 확장 Native Host 등록 중…');
    try {
      const result = await bridge.invoke<{ ok: boolean; message?: string; error?: string }>('extension:install');
      if (result.ok) setMessage(result.message ?? 'Native Host를 등록했습니다. 확장 폴더를 브라우저에 로드하세요.');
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
    setBusy(true); setFailed(false); setMessage('대기 변경 전송 중…');
    try {
      const result = await bridge.invoke<number | { error: string }>('sync:flush');
      if (typeof result === 'number') {
        await refreshState();
        setMessage(`대기 변경 전송 시도: ${result}개`);
      } else {
        setFailed(true); setMessage(String(result?.error ?? '대기 변경 전송 실패'));
      }
    } catch (error) {
      setFailed(true); setMessage('실패: ' + String(error));
    } finally { setBusy(false); }
  };

  return <section style={{ fontSize: 12, marginBottom: 16 }}>
    <div>
      확장: <span style={{ color: sync.state === 'disconnected' ? '#ffcf9a' : '#7deec0' }}>{sync.state === 'disconnected' ? '연결 안 됨' : '연결됨'}</span>
      {' · '}상태: {sync.state} · 계정: {sync.account_name ? `${sync.account_name} (${sync.account ?? ''})` : (sync.account ?? '확인 안 됨')} · 대기: {sync.pending_writes}
      {' · '}HoYoLAB 지도: {sync.page_map_id ?? '확인 안 됨'} · 게임 지도: {map.map_id ?? '-'}
      {linked ? <span style={{ color: '#7deec0' }}> · 현재 프로필 연결됨</span> : <span style={{ color: '#ffcf9a' }}> · 현재 프로필 미연결</span>}
    </div>
    {sync.last_error && <div style={{ color: '#ffcf9a' }}>{sync.last_error}</div>}
    {sync.interval_missing && <div style={{ color: '#ffcf9a' }}>{sync.interval_missing}</div>}
    {!sync.account_known && <div style={{ color: '#ffcf9a' }}>{ko.status.accountUnknown}</div>}
    <label style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 8, color: '#d7e5df' }}>
      <input type="checkbox" checked={follow} disabled={busy} onChange={(e) => void toggleFollow(e.target.checked)} />
      게임 지도 위치를 HoYoLAB 지도에 자동 반영
    </label>
    <div style={{ display: 'flex', gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
      <button disabled={busy || linked} onClick={() => void connect()} style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#1d3b31', color: '#e7f2ee', border: '1px solid rgba(125,238,192,0.4)' }}>HoYoLAB 계정 연결</button>
      <button disabled={busy} onClick={() => void refresh()} style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#1d3b31', color: '#e7f2ee', border: '1px solid rgba(125,238,192,0.4)' }}>{ko.settings.syncRefresh}</button>
      <button disabled={busy} onClick={() => void focusNow()} style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#1d3b31', color: '#e7f2ee', border: '1px solid rgba(125,238,192,0.4)' }}>현재 게임 위치로 지도 이동</button>
      <button disabled={busy || !linked || pending !== null} onClick={() => void pull()} style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#1d3b31', color: '#e7f2ee', border: '1px solid rgba(125,238,192,0.4)' }}>HoYoLAB → 앱</button>
      <button disabled={busy || !linked || pending !== null} onClick={() => void push()} style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#1d3b31', color: '#e7f2ee', border: '1px solid rgba(125,238,192,0.4)' }}>앱 → HoYoLAB</button>
      <button disabled={busy || !linked || sync.pending_writes === 0} title={sync.pending_writes === 0 ? '대기 중인 변경이 없습니다.' : '대기 중인 변경을 HoYoLAB에 전송합니다.'} onClick={() => void flush()} style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#1d3b31', color: '#e7f2ee', border: '1px solid rgba(125,238,192,0.4)' }}>{ko.settings.syncFlush}</button>
      <button disabled={busy} onClick={() => void pullFilters()} title="HoYoLAB 지도 탭에서 '표시하기'로 체크한 마커 종류만 앱 오버레이에 표시합니다. 지도 탭에 열린 지역 기준이며, 다른 지역은 그 지역을 열고 다시 눌러 주세요." style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#1d3b31', color: '#e7f2ee', border: '1px solid rgba(125,238,192,0.4)' }}>지도 표시 → 앱 필터</button>
      <button disabled={busy} onClick={() => void pushFilters()} title="앱의 마커 종류 체크 상태를 HoYoLAB 지도 탭의 '표시하기' 항목에 적용합니다. 지도 탭에 열린 지역 기준입니다." style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#1d3b31', color: '#e7f2ee', border: '1px solid rgba(125,238,192,0.4)' }}>앱 필터 → 지도 표시</button>
    </div>
    {pending && (
      <div style={{ marginTop: 8, padding: '8px 10px', borderRadius: 6, border: '1px solid rgba(255,207,154,0.5)', background: '#2b2313' }}>
        <div style={{ color: '#ffcf9a', fontWeight: 600 }}>
          {pending.direction === 'pull' ? 'HoYoLAB → 앱 덮어쓰기' : '앱 → HoYoLAB 덮어쓰기'}
        </div>
        <div style={{ marginTop: 4, color: '#e7f2ee' }}>
          대상 계정: {String(pending.diff.account)} · 지도: {String(pending.diff.mapId)} ·
          변경 {Number(pending.diff.changed ?? 0)}개 (표시 {Number(pending.diff.mark ?? 0)} / 해제 {Number(pending.diff.unmark ?? 0)})
        </div>
        <div style={{ marginTop: 4, color: '#9fb0a9' }}>진행 전 현재 프로필을 JSON으로 자동 백업합니다. 60초 안에 확인하지 않으면 자동 취소됩니다.</div>
        <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
          <button onClick={() => void confirmPending()} style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#7a3b1d', color: '#f2e7e7', border: '1px solid rgba(255,207,154,0.6)' }}>덮어쓰기 실행</button>
          <button onClick={cancelPending} style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#1d3b31', color: '#e7f2ee', border: '1px solid rgba(125,238,192,0.4)' }}>취소</button>
        </div>
      </div>
    )}
    <details style={{ marginTop: 8, color: '#9fb0a9' }}>
      <summary style={{ cursor: 'pointer' }}>브라우저 확장 (Chrome / Edge) — 선택 설치</summary>
      <div style={{ display: 'flex', gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
        <button disabled={busy} onClick={() => void installExtension()} style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#1d3b31', color: '#e7f2ee', border: '1px solid rgba(125,238,192,0.4)' }}>Native Host 등록 + 폴더 열기</button>
        <button disabled={busy} onClick={() => void openExtensionFolder()} style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#1d3b31', color: '#e7f2ee', border: '1px solid rgba(125,238,192,0.4)' }}>확장 폴더 열기</button>
      </div>
      <p style={{ color: '#9fb0a9', marginBottom: 0 }}>
        자동으로 설치하지 않습니다. 버튼을 누른 뒤 Chrome은 chrome://extensions, Edge는 edge://extensions에서
        표시된 폴더를 <b>압축해제된 확장 프로그램</b>으로 로드하세요.
      </p>
    </details>
    <details style={{ marginTop: 8, color: '#9fb0a9' }}>
      <summary style={{ cursor: 'pointer' }}>진단 로그 — 문제 보고용</summary>
      <DiagnosticsSection />
    </details>
    <p style={{ color: '#9fb0a9' }}>연결은 현재 로컬 프로필에만 적용되며, 기록 덮어쓰기는 버튼을 누를 때만 실행됩니다. 백업은 앱 사용자 폴더의 backups 폴더에 저장됩니다.</p>
    <span role="status" style={{ color: failed ? '#ff8f8f' : '#7deec0' }}>{message}{busy ? (busySeconds > 0 ? ` (${busySeconds}초 경과${busySeconds >= 75 ? ' · 예상보다 오래 걸립니다. 끝나면 아래 진단 로그를 복사해 알려 주세요.' : ''})` : '') : ''}</span>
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
      <button disabled={loading} onClick={() => void load()} style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#1d3b31', color: '#e7f2ee', border: '1px solid rgba(125,238,192,0.4)' }}>{loading ? '불러오는 중…' : '최근 로그 불러오기'}</button>
      <button onClick={() => void copy()} style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#1d3b31', color: '#e7f2ee', border: '1px solid rgba(125,238,192,0.4)' }}>클립보드로 복사</button>
    </div>
    {note && <div style={{ marginTop: 4, color: '#ffcf9a' }}>{note}</div>}
    <pre style={{ marginTop: 6, marginBottom: 0, maxHeight: 180, overflow: 'auto', fontSize: 11, lineHeight: 1.5, whiteSpace: 'pre-wrap', wordBreak: 'break-all', color: '#d7e5df', background: 'rgba(0,0,0,0.25)', padding: '6px 8px', borderRadius: 6 }}>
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
    <div style={{ marginBottom: 12 }}>
      <input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={ko.settings.searchPlaceholder}
        style={{ width: 300, padding: 6, borderRadius: 6, border: '1px solid rgba(255,255,255,0.15)', background: '#171c24', color: '#e7f2ee' }}
      />
      {labels.length === 0 && <div style={{ fontSize: 12, color: '#9fb0a9', marginTop: 6 }}>종류 목록을 불러오는 중… (snapshot 대기)</div>}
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
      {visible.length === 0 && query.trim() !== '' && <div style={{ fontSize: 12, color: '#9fb0a9' }}>일치하는 종류가 없다.</div>}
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
  const helperLabel = inputStatus?.healthy ? '정상' : '끊김/대기';
  const receivingLabel = inputStatus?.receiving ? '켜짐 (조작 대상 위)' : '통과';
  const protectionLabel = protection?.ok ? (protection.error ? '보조 실패(입력 계속)' : '정상') : '실패';
  const modeLabel = inputStatus?.mode === 'minimap' ? ko.settings.inputModeMinimap : ko.settings.inputModeMap;

  return (
    <div style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 12 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <span>{ko.settings.shortcutToggle}</span>
        <input value={toggle} onChange={(e) => setToggle(e.target.value)} placeholder="CommandOrControl+Alt+O"
          style={{ width: 220, padding: 6, borderRadius: 6, border: '1px solid rgba(255,255,255,0.15)', background: '#171c24', color: '#e7f2ee' }} />
        <span>{ko.settings.shortcutQuit}</span>
        <input value={quit} onChange={(e) => setQuit(e.target.value)} placeholder="CommandOrControl+Alt+Shift+O"
          style={{ width: 220, padding: 6, borderRadius: 6, border: '1px solid rgba(255,255,255,0.15)', background: '#171c24', color: '#e7f2ee' }} />
      </div>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <span>{ko.settings.clickChord}</span>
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
        <span style={{ color: '#9fb0a9' }}>선택: {clickChordLabel(mask, platform)}</span>
        <button onClick={() => void apply()} style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: '#1d3b31', color: '#e7f2ee', border: '1px solid rgba(125,238,192,0.4)' }}>
          {ko.settings.shortcutApply}
        </button>
      </div>
      <div style={{ color: '#9fb0a9' }}>{ko.settings.clickChordNote}</div>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <button onClick={() => void toggleClickMode()} style={{ cursor: 'pointer', padding: '5px 10px', borderRadius: 6, background: inputStatus?.clickMode ? '#3b1d1d' : '#1d3b31', color: '#e7f2ee', border: `1px solid ${inputStatus?.clickMode ? '#f5ce71' : 'rgba(125,238,192,0.4)'}` }}>
          {ko.settings.clickMode}: {inputStatus?.clickMode ? '켜짐' : '꺼짐'} — {inputStatus?.clickMode ? ko.settings.clickModeOff : ko.settings.clickModeOn}
        </button>
        <span style={{ color: '#9fb0a9', maxWidth: 640 }}>{ko.settings.clickModeNote}</span>
      </div>
      {message && <span style={{ color: failed ? '#ff8f8f' : '#7deec0' }}>{message}</span>}
      {state && <span style={{ color: '#9fb0a9' }}>(현재 적용: {state.toggle} / {state.quit} / 클릭 {state.clickChord})</span>}
      {inputStatus && <span style={{ color: inputStatus.healthy && protection?.ok ? '#9fb0a9' : '#ffb27a' }}>
        {ko.settings.inputDiagnostics}: {ko.settings.inputChord}={inputStatus.clickChord ?? '-'} · {ko.settings.inputState}={inputStatus.state ?? 0} · {ko.settings.inputMode}={modeLabel} · {ko.settings.inputHelper}={helperLabel} · {ko.settings.inputReceiving}={receivingLabel} · {ko.settings.inputProtection}={protectionLabel}
      </span>}
      {elevation?.game === true && elevation?.self === false && (
        <span style={{ color: '#ffb27a' }}>{ko.settings.elevationWarning}</span>
      )}
      {protection?.error && <span style={{ color: '#ff8f8f' }}>{protection.error}</span>}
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
  return <section style={{fontSize:12,marginBottom:16}}>
    <select aria-label="현재 프로필" value={profile?.id ?? ''} onChange={e => void run('profiles:switch',{id:e.target.value})}>
      {profiles.map(p => <option key={p.id} value={p.id}>{p.name} ({p.kind === 'local' ? '로컬 전용':'HoYoLAB 연결'})</option>)}
    </select>
    <input aria-label="프로필 이름" placeholder="새 이름 (1~80자)" maxLength={80} value={name} onChange={e => setName(e.target.value)} />
    <button disabled={!name.trim()} onClick={() => void run('profiles:create',{name})}>새 로컬 프로필</button>
    <button disabled={!profile || !name.trim()} onClick={() => void run('profiles:rename',{name})}>현재 이름 변경</button>
    <button onClick={() => void run('undo')}>마지막 변경 취소</button>
    <p>수집·즐겨찾기·종류 필터·표시 설정은 프로필마다 보관됩니다. 캡처 대상과 단축키는 공통입니다.</p>
    <p>HoYoLAB 계정 연결과 기록 덮어쓰기는 아래 동기화 구역에서 실행합니다.</p>
    <span role="status">{message}</span>
  </section>;
}

function ImportExportSection(): React.ReactElement {
  const [message,setMessage] = useState('');
  const run = async (channel:string):Promise<void> => {
    const r = await bridge.invoke<{ok?:boolean;error?:string;reason?:string;profile_id?:string}>(channel);
    setMessage(r.error ?? r.reason ?? (r.ok ? (r.profile_id ? '새 로컬 프로필에 가져왔습니다. 위 목록에서 선택해 주세요.':'저장했습니다.') : '실패'));
  };
  return <section style={{fontSize:12,marginBottom:12}}>
    <button onClick={() => void run('profiles:import_file')}>새 로컬 프로필로 가져오기</button>
    <button onClick={() => void run('profiles:export_file')}>현재 프로필 내보내기</button>
    <button onClick={() => void run('profiles:backup')}>전체 DB 백업</button>
    <p>JSON에는 수집·즐겨찾기·필터·표시 설정이 포함됩니다. 가져오기는 기존 프로필을 변경하지 않습니다.</p>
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
      setMessage(r?.error ?? '인식 설정 적용 완료 · 다음 프레임부터 새 설정으로 확인합니다.');
    }catch(e){setMessage('적용 실패: '+String(e));}
    finally{setApplying(false);}
  };
  useEffect(() => { void bridge.invoke<typeof catalog>('recognition:catalog').then(setCatalog); }, []);
  return <section style={{ marginTop: 16 }}>
    <h2 style={{ fontSize: 14 }}>지도·층 인식</h2>
    <select value={mid} onChange={e => setMid(e.target.value)}><option value="">지도 자동</option>{catalog.maps.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}</select>
    <select value={mode} onChange={e => setMode(e.target.value as typeof mode)}><option value="auto">층 자동</option><option value="surface">지상</option><option value="floor">층 수동 선택</option></select>
    {mode === 'floor' && <select value={fid} onChange={e => setFid(e.target.value)}><option value="">층 선택</option>{catalog.floors.map(f => <option key={f.id} value={f.id}>{f.name} ({f.group_id}/{f.id})</option>)}</select>}
    <button disabled={applying || (mode === 'floor' && !fid)} onClick={()=>void apply()}>{applying?'적용 중…':'적용'}</button>
    <p role="status">{message}</p>
    <p style={{ fontSize: 12 }}>자동 인식이 불확실하면 마커를 숨깁니다. 수동 층도 해당 층 이미지와의 일치를 확인한 후 표시합니다.</p>
  </section>;
}
