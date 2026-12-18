// 오버레이 창의 store 구독·수명주기 배선·probe 설치를 한데 모은 훅.
import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import { bridge } from '../../bridge';
import { useApp, type EngineStateName, type MarkerItem } from '../../store';
import { snapshotFailureMessage, wireStoreElectron } from '../storeSync';
import { installOverlayWheelGate } from '../wheel';
import { useOverlayTargets } from './useOverlayTargets';
import {
  buildOverlayProbe, type PixiStateView, type ProbeMarkerRect, type ProbeRect, type PublishStatsView,
} from '../model/overlayProbe';

export interface OverlayRuntimeState {
  rootRef: MutableRefObject<HTMLDivElement | null>;
  ready: boolean;
  markers: MarkerItem[];
  collapsed: boolean;
  engineState: EngineStateName;
  engineDetail: string;
  armed: boolean;
  captureTestUntil: number;
  minimapActive: boolean;
  clickMode: boolean;
  windows: boolean;
  snapshotError: string | null;
  actionError: string | null;
}

const overlayArmed = (): boolean => useApp.getState().armed;
const overlayChordMask = (): number => useApp.getState().chordMask;

function bindStoreReady(applyReady: (ready: boolean) => void, reportError: (message: string) => void): () => void {
  return wireStoreElectron(
    () => applyReady(true),
    (failures) => reportError(snapshotFailureMessage(failures)),
  );
}

function setOverlayInputReady(): void {
  bridge.input.setReady();
}

function overlayProbeEnv(win: Window): {
  rawPixi: PixiStateView | null;
  published: PublishStatsView | null;
  domAll: HTMLElement[];
} {
  const raw = win as unknown as {
    __pixi_state?: () => PixiStateView;
    __publish_stats?: () => PublishStatsView;
  };
  return {
    rawPixi: raw.__pixi_state?.() ?? null,
    published: raw.__publish_stats?.() ?? null,
    domAll: [...document.querySelectorAll<HTMLElement>('[data-input-target="1"]')],
  };
}

function probeMarkerRects(els: HTMLElement[]): ProbeMarkerRect[] {
  const markers: ProbeMarkerRect[] = [];
  for (const el of els) {
    if (!el.hasAttribute('data-marker-hit')) continue;
    const r = el.getBoundingClientRect();
    markers.push({
      x: r.x, y: r.y, w: r.width, h: r.height,
      pointId: Number(el.getAttribute('data-point-id')),
      mapId: Number(el.getAttribute('data-map-id')),
    });
  }
  return markers;
}

function probeTargetRects(els: HTMLElement[]): ProbeRect[] {
  return els.map((el) => {
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  });
}

function installOverlayProbe(): void {
  (window as unknown as Record<string, unknown>).__genshinOverlayProbe = () => {
    const env = overlayProbeEnv(window);
    return buildOverlayProbe(useApp.getState(), {
      domMarkers: probeMarkerRects(env.domAll),
      domTargets: probeTargetRects(env.domAll),
      pixiState: env.rawPixi,
      published: env.published,
      viewport: { width: window.innerWidth, height: window.innerHeight },
    });
  };
}

export function useOverlayRuntime(): OverlayRuntimeState {
  const rootRef = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const [snapshotError, setSnapshotError] = useState<string | null>(null);
  // 미니맵 상태는 dx·dy가 10Hz로 갱신된다. 전체 store를 구독하면 오버레이가
  // 매 프레임 React 리렌더되므로, 실제 렌더에 필요한 값만 개별 구독한다.
  const markers = useApp((s) => s.markers);
  const collapsed = useApp((s) => s.collapsed);
  const engineState = useApp((s) => s.engine.state);
  const engineDetail = useApp((s) => s.engine.detail);
  const armed = useApp((s) => s.armed);
  const captureTestUntil = useApp((s) => s.capture.testUntil);
  const minimapActive = useApp((s) => s.minimap.active);
  const clickMode = useApp((s) => s.clickMode);
  const actionError = useApp((s) => s.actionError);
  const windows = typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent);

  useEffect(() => installOverlayWheelGate(document, overlayArmed, overlayChordMask), []);
  // main 프로세스 → store 배선(구독 + 초기 snapshot). snapshot 적용이 완료되면 ready.
  useEffect(() => bindStoreReady(setReady, setSnapshotError), []);
  // selftest/DOM probe: store + 실제 DOM 히트타깃 + Pixi renderer 상태(화면안 좌표만 유효 마커로 계산).
  useEffect(() => installOverlayProbe(), []);
  useOverlayTargets(ready, collapsed, markers);
  useEffect(() => setOverlayInputReady(), []);

  return {
    rootRef, ready, markers, collapsed, engineState, engineDetail,
    armed, captureTestUntil, minimapActive, clickMode, windows, snapshotError, actionError,
  };
}
