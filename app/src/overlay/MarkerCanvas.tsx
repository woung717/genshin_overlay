// PixiJS 마커 렌더링 + DOM 히트 오버레이(클릭 대상 등록).
// - Pixi canvas는 pointer-events: none. 시각 전용.
// - 표시 크기·클릭 영역·HUD 클리핑은 공통 markerMetrics로 줌/수동 배율을 적용한다.
// - 입력 분류는 메인의 제스처 트래커(native 물리 버튼 비트 기반)가 결정한다.
//   renderer는 DOM 이벤트 종류만 전달하고 자체 추정(cb/ctrl 소스)으로는 변형하지 않는다.
//   → mac에서 Control+좌클릭이 contextmenu로 도착하는 경우에도 물리 좌클릭으로 올바르게 분류된다.
// - 좌클릭 = 수집(collected) 토글, 우클릭 = 로컬 즐겨찾기(favorite) 토글(같은 상호작용 1회 mutation).
import React, { useRef } from 'react';
import { useApp } from '../store';
import { matchesClickChord } from '../../electron/input/click-chord';
import { useMarkerEngine } from './hooks/useMarkerEngine';
import { useMarkerHover } from './hooks/useMarkerHover';
import type { Shift } from './model/markerCanvasModel';
import { MarkerHitLayer, MarkerLargeImageOverlay, MarkerTooltip } from './canvas/MarkerCanvasViews';

export default function MarkerCanvas(): React.ReactElement {
  const markers = useApp((s) => s.markers);
  const panel = useApp((s) => s.panel);
  const zoomScale = useApp((s) => s.map.marker_zoom_scale ?? 1);
  const minimap = useApp((s) => s.minimap.active);
  const labels = useApp((s) => s.labels);
  const mapOpen = useApp((s) => s.map.open);
  const mapLocated = useApp((s) => s.map.located);
  const inputState = useApp((s) => s.inputState);
  const chordMask = useApp((s) => s.chordMask);
  const clickChord = useApp((s) => s.clickChord);
  const chordHeld = matchesClickChord(inputState, chordMask);
  const shiftRef = useRef<Shift>({ x: 0, y: 0 });
  const markerSize = panel.markerSize;
  const hover = useMarkerHover({ markers, labels, markerSize, zoomScale, minimap, mapOpen, chordHeld, shiftRef });
  const engine = useMarkerEngine({ markers, panel, zoomScale, minimap, located: mapLocated, shiftRef, onShiftChanged: hover.clearHover });

  return (
    <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
      <div ref={engine.pixiHostRef} style={{ position: 'absolute', inset: 0 }} />
      {/* 마커별 DOM 히트박스 없이 전체 화면 투명 레이어 하나로 기하 히트 테스트한다. */}
      <MarkerHitLayer
        layerRef={engine.hitLayerRef}
        resolveMarker={engine.resolveMarkerAtPoint}
        enterMarker={hover.enterMarker}
        leaveHover={hover.leaveHover}
        chordHeld={chordHeld}
      />
      {!minimap && hover.hover && (
        <MarkerTooltip
          hover={hover.hover}
          detail={hover.detail}
          labelNames={hover.labelNames}
          brokenImages={hover.brokenImages}
          markerSize={markerSize}
          zoomScale={zoomScale}
          chordHeld={chordHeld}
          onOpenLarge={hover.openLargeImage}
          onImageError={hover.markBrokenImage}
        />
      )}
      {!minimap && hover.largeImage && (
        <MarkerLargeImageOverlay
          largeImage={hover.largeImage}
          clickChord={clickChord}
          onError={hover.failLargeImage}
        />
      )}
    </div>
  );
}
