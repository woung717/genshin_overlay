import React from 'react';
import { ko } from '../i18n.ko';
import MarkerCanvas from './MarkerCanvas';
import Panel from './Panel';
import { useOverlayRuntime } from './hooks/useOverlayRuntime';
import { overlayColors } from './model/overlayTheme';

function OverlayTestBanner(): React.ReactElement {
  return (
    <div data-overlay-test="1" style={{ position: 'absolute', top: 50, left: 40, padding: '20px 28px', background: overlayColors.testBannerBg, border: `3px solid ${overlayColors.testBannerBorder}`, color: overlayColors.testBannerText, fontSize: 25, pointerEvents: 'none' }}>
      Genshin Overlay 표시 테스트 ✓
      <div style={{ fontSize: 15, marginTop: 8 }}>5초 후 자동으로 사라집니다 · 클릭은 게임으로 통과합니다</div>
    </div>
  );
}

function EngineFailureBanner({ detail }: { detail: string }): React.ReactElement {
  return (
    <div style={{
      position: 'absolute', left: 12, top: 14, padding: '8px 12px',
      background: overlayColors.engineFailBg, color: overlayColors.engineFailText, borderRadius: 8,
      fontSize: 12, fontFamily: 'system-ui', pointerEvents: 'none',
    }}>
      {ko.status.engineFailed}: {detail}
    </div>
  );
}

function ClickModeBadge(): React.ReactElement {
  return (
    <div data-click-mode-flag="1" style={{ position: 'absolute', left: 8, bottom: 8, padding: '3px 8px', borderRadius: 6, background: overlayColors.clickModeBg, border: `1px solid ${overlayColors.clickModeBorder}`, color: overlayColors.clickModeText, fontSize: 11, fontFamily: 'system-ui', pointerEvents: 'none' }}>
      {ko.panel.clickModeHint}
    </div>
  );
}

// 오버레이 창: Pixi 마커 캔버스(전체) + 오른쪽 불투명 접이식 패널.
// 입력 정책: 창 레벨에서 일반·Alt 단독 클릭 통과. 설정한 조합키(기본 Shift) 동안 실제 조작 대상 rect만 수신.
// 상태: storeSync가 main 브로드캐스트(markers:set/location/status/panel)와
// 초기 snapshot(state:get + markers:current)을 zustand로 연결한다.
export default function OverlayApp(): React.ReactElement {
  const runtime = useOverlayRuntime();
  const { rootRef, ready, engineState, engineDetail, armed, captureTestUntil, minimapActive, clickMode, windows, snapshotError, actionError } = runtime;

  if (!ready) return <div ref={rootRef} />;

  return (
    <>
      {windows && armed && (
        // Windows의 투명 레이어드 창은 alpha 0 픽셀을 OS 히트테스트에서 통과시킨다.
        // 조합키를 누르는 동안 1/255 근투명 바탕을 미리 깔아, 마커 위로 이동한 뒤
        // 클릭이 게임으로 새지 않게 한다(육안으로는 구분되지 않음).
        <div data-overlay-hit-backdrop="1" style={{ position: 'fixed', inset: 0, background: overlayColors.hitBackdrop, pointerEvents: 'none' }} />
      )}
      {/* fixed + inset 0: 브라우저 기본 body margin(8px)이 있는 환경에서도 컨테이너 원점이
          오버레이 창(뷰포트) 원점과 일치해야 마커 store 좌표(DIP) = DOM/Pixi 렌더 좌표가 된다. */}
      <div ref={rootRef} data-overlay-root="1" style={{ position: 'fixed', inset: 0, overflow: 'hidden', userSelect: 'none', opacity: .88 }}>
        {captureTestUntil > Date.now()
          ? <OverlayTestBanner />
          : <><MarkerCanvas />{!minimapActive && <Panel />}</>}
        {engineState === 'failed' && <EngineFailureBanner detail={engineDetail} />}
        {snapshotError && (
          <div data-overlay-snapshot-error="1" role="alert" style={{ position: 'absolute', left: 12, top: 58, padding: '6px 10px', borderRadius: 8, background: overlayColors.engineFailBg, color: overlayColors.engineFailText, fontSize: 11, fontFamily: 'system-ui', pointerEvents: 'none' }}>
            {snapshotError}
          </div>
        )}
        {actionError && (
          <div data-overlay-action-error="1" role="alert" style={{ position: 'absolute', left: 12, top: 98, padding: '6px 10px', borderRadius: 8, background: overlayColors.engineFailBg, color: overlayColors.engineFailText, fontSize: 11, fontFamily: 'system-ui', pointerEvents: 'none' }}>
            {actionError}
          </div>
        )}
        {!armed && (<div style={{ position: 'absolute', width: 0, height: 0 }} data-armed-flag="0" />)}
        {clickMode && <ClickModeBadge />}
      </div>
    </>
  );
}
