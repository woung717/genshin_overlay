// MarkerCanvas의 DOM 히트 레이어와 호버 말풍선/큰 이미지 포털.
import React from 'react';
import { createPortal } from 'react-dom';
import { bridge } from '../../bridge';
import { useApp, type MarkerItem } from '../../store';
import { recordPress, pressOf, pressDragged } from '../model/press';
import { markerIconPath } from '../iconAssets';
import { placeDetailTooltip } from '../model/detailTooltip';
import { overlayColors } from '../model/overlayTheme';
import { invokeFailureMessage } from '../../control/model/controlActions';
import {
  markerHitLayout, markerKey, tooltipImageUrl, tooltipLabel,
  type DetailState, type HoverMarker, type LargeImage,
} from '../model/markerCanvasModel';

async function sendMarkerInput(kind: 'click' | 'contextmenu', target: MarkerItem, el: HTMLElement): Promise<void> {
  useApp.getState().setActionError(null);
  const failure = await invokeFailureMessage(
    bridge.invoke,
    'markers:input',
    { kind, map_id: target.map_id, point_id: target.point_id, press: pressOf(el) },
    '마커 조작을 적용하지 못했습니다.',
  );
  if (failure) useApp.getState().setActionError(failure);
}

function MarkerHitTarget(props: {
  marker: MarkerItem;
  minimap: boolean;
  markerSize: number;
  zoomScale: number;
  mapAnchorRadius: number;
  hitEls: Map<string, HTMLDivElement>;
  enterMarker: (m: MarkerItem) => void;
  clearHover: () => void;
  chordHeld: boolean;
  clickedMarker: (m: MarkerItem, e: { clientX: number; clientY: number }) => MarkerItem;
}): React.ReactElement {
  const { marker: m, minimap, markerSize, zoomScale, mapAnchorRadius, hitEls, enterMarker, clearHover, chordHeld, clickedMarker } = props;
  const key = markerKey(m);
  const layout = markerHitLayout(m, minimap, markerSize, zoomScale, mapAnchorRadius);
  const handleClick = (e: React.MouseEvent<HTMLDivElement>): void => {
    e.preventDefault();
    // 물리 버튼 좌/우 분류는 메인 제스처 트래커(NATIVE 비트)가 한다.
    // press 식별자로 DOM down 시점과 물리 제스처를 상관시켜 중복·오래된 제스처 재사용을 막는다.
    // 클릭 모드 드래그 보호: 마커 위에서 지도를 끌면 클릭으로 취급하지 않는다.
    if (pressDragged(e.currentTarget, e)) return;
    void sendMarkerInput('click', clickedMarker(m, e), e.currentTarget);
  };
  const handleContextMenu = (e: React.MouseEvent<HTMLDivElement>): void => {
    e.preventDefault();
    if (pressDragged(e.currentTarget, e)) return;
    void sendMarkerInput('contextmenu', clickedMarker(m, e), e.currentTarget);
  };
  return (
    <div
      ref={(el) => {
        if (el) hitEls.set(key, el);
        else hitEls.delete(key);
      }}
      data-input-target="1"
      data-marker-hit="1"
      data-map-id={m.map_id}
      data-point-id={m.point_id}
      style={{
        position: 'absolute',
        left: layout.left, top: layout.top,
        width: layout.width, height: layout.height,
        pointerEvents: 'auto', background: 'transparent',
      }}
      onMouseEnter={() => enterMarker(m)}
      // 창이 클릭 통과에서 수신으로 바뀐 직후 mouseenter가 생략되는 경우의 폴백.
      onMouseMove={() => enterMarker(m)}
      // 조합키를 누른 동안에는 마커를 벗어나도 말풍선을 유지해 이미지를 클릭할 수 있다.
      onMouseLeave={() => { if (!chordHeld) clearHover(); }}
      onMouseDown={(e) => {
        // press 시작 기록(DOM down→up/제스처 ID 상관). 여기서 preventDefault하지 않는다.
        recordPress(e.currentTarget, e);
      }}
      onClick={handleClick}
      onContextMenu={handleContextMenu}
    />
  );
}

export function MarkerHitLayer(props: {
  layerRef: React.MutableRefObject<HTMLDivElement | null>;
  markers: MarkerItem[];
  minimap: boolean;
  markerSize: number;
  zoomScale: number;
  mapAnchorRadius: number;
  hitEls: Map<string, HTMLDivElement>;
  enterMarker: (m: MarkerItem) => void;
  clearHover: () => void;
  chordHeld: boolean;
  clickedMarker: (m: MarkerItem, e: { clientX: number; clientY: number }) => MarkerItem;
}): React.ReactElement {
  return (
    <div
      ref={props.layerRef}
      data-marker-shift-layer="1"
      style={{ position: 'absolute', inset: 0, transform: 'translate3d(0px, 0px, 0)', willChange: 'transform' }}
    >
      {props.markers.map((m) => (
        <MarkerHitTarget
          key={markerKey(m)}
          marker={m}
          minimap={props.minimap}
          markerSize={props.markerSize}
          zoomScale={props.zoomScale}
          mapAnchorRadius={props.mapAnchorRadius}
          hitEls={props.hitEls}
          enterMarker={props.enterMarker}
          clearHover={props.clearHover}
          chordHeld={props.chordHeld}
          clickedMarker={props.clickedMarker}
        />
      ))}
    </div>
  );
}

export function MarkerTooltip(props: {
  hover: HoverMarker;
  detail: DetailState | null;
  labelNames: ReadonlyMap<number, string>;
  brokenImages: Record<string, boolean>;
  chordHeld: boolean;
  onOpenLarge: (image: LargeImage) => void;
  onImageError: (url: string) => void;
}): React.ReactElement {
  const { hover, detail, labelNames, brokenImages, chordHeld, onOpenLarge, onImageError } = props;
  const placement = placeDetailTooltip(hover.anchor, { width: window.innerWidth, height: window.innerHeight });
  const current = detail && detail.point_id === hover.marker.point_id ? detail : null;
  const ready = current?.state === 'ready' ? current.detail : null;
  const label = tooltipLabel(ready, labelNames, hover.marker);
  const image = tooltipImageUrl(ready, brokenImages);
  const icon = markerIconPath(hover.marker.label_id);
  const openLarge = (): void => { if (image) onOpenLarge({ url: image, alt: label }); };
  // 오버레이 루트의 공통 불투명도(88%) 밖(body)에 그려서 HoYoLAB 이미지를
  // 원본 그대로 불투명하게 보여 준다.
  return createPortal(
    <div
      role="tooltip"
      data-marker-tooltip="1"
      data-input-target="1"
      data-point-id={hover.marker.point_id}
      style={{
        position: 'fixed',
        left: placement.left, top: placement.top,
        width: placement.width, maxWidth: 'calc(100vw - 16px)', maxHeight: placement.maxHeight,
        transform: placement.transform,
        boxSizing: 'border-box', userSelect: 'none',
        display: 'flex', flexDirection: 'column', gap: 8,
        padding: 10, overflow: 'hidden', pointerEvents: 'auto', zIndex: 20,
        background: overlayColors.tooltipBg, border: `1px solid ${overlayColors.tooltipBorder}`, borderRadius: 10,
        boxShadow: overlayColors.tooltipShadow, color: overlayColors.tooltipText,
        fontFamily: 'system-ui, -apple-system, sans-serif', fontSize: 12, lineHeight: 1.45,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 7, minHeight: 20 }}>
        {icon && <img src={icon} alt="" style={{ width: 20, height: 20, objectFit: 'contain', flex: '0 0 auto' }} />}
        <div style={{ fontSize: 13, fontWeight: 600, color: overlayColors.tooltipTitle, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {label}
        </div>
      </div>
      {image && (
        // 이미지 영역 높이를 고정해 로딩 중에도 히트 rect가 흔들리지 않게 한다.
        <div style={{
          position: 'relative', width: '100%', height: 160, display: 'flex', alignItems: 'center', justifyContent: 'center',
          overflow: 'hidden', borderRadius: 7, background: overlayColors.tooltipImageBg,
        }}>
          <img
            src={image}
            alt=""
            referrerPolicy="no-referrer"
            decoding="async"
            onClick={(e) => {
              if (!chordHeld) return;
              e.preventDefault();
              e.stopPropagation();
              openLarge();
            }}
            // macOS에서 Control을 누른 채 클릭하면 click 대신 contextmenu가 온다.
            onContextMenu={(e) => {
              if (!chordHeld) return;
              e.preventDefault();
              e.stopPropagation();
              openLarge();
            }}
            onError={() => onImageError(image)}
            style={{
              display: 'block', maxWidth: '100%', maxHeight: '100%', objectFit: 'contain',
              cursor: chordHeld ? 'zoom-in' : 'default',
            }}
          />
          {chordHeld && (
            <div style={{
              position: 'absolute', right: 6, bottom: 6, padding: '2px 6px',
              borderRadius: 4, background: overlayColors.tooltipBadgeBg,
              border: `1px solid ${overlayColors.tooltipBadgeBorder}`, color: overlayColors.tooltipBadgeText,
              fontSize: 10, pointerEvents: 'none',
            }}>
              클릭해 크게 보기
            </div>
          )}
        </div>
      )}
      <div style={{ minHeight: 0, overflow: 'hidden', color: overlayColors.tooltipBodyText, whiteSpace: 'pre-wrap' }}>
        {current?.state === 'loading' && <span style={{ color: overlayColors.tooltipMutedText }}>HoYoLAB 지도에서 설명을 불러오는 중…</span>}
        {current?.state === 'error' && <span style={{ color: overlayColors.tooltipErrorText }}>{current.error}</span>}
        {current?.state === 'ready' && (current.detail.content
          ? current.detail.content
          : (!image ? <span style={{ color: overlayColors.tooltipMutedText }}>HoYoLAB 지도에 등록된 이미지나 설명이 없습니다.</span> : null))}
        {!current && <span style={{ color: overlayColors.tooltipMutedText }}>마커 정보를 불러오는 중…</span>}
      </div>
      {current?.state === 'ready' && (
        <div style={{ fontSize: 10, color: overlayColors.tooltipFooterText, borderTop: `1px solid ${overlayColors.tooltipDivider}`, paddingTop: 5 }}>
          HoYoLAB 인터랙티브 지도 · {hover.marker.point_id}
        </div>
      )}
    </div>,
    document.body,
  );
}

export function MarkerLargeImageOverlay(props: {
  largeImage: LargeImage;
  clickChord: string;
  onError: (url: string) => void;
}): React.ReactElement {
  const { largeImage, clickChord, onError } = props;
  return createPortal(
    <div
      data-marker-large-image="1"
      style={{
        position: 'fixed', inset: 0, zIndex: 30, userSelect: 'none',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        background: overlayColors.largeImageBackdrop, pointerEvents: 'none',
      }}
    >
      <img
        src={largeImage.url}
        alt={largeImage.alt}
        referrerPolicy="no-referrer"
        decoding="async"
        onError={() => onError(largeImage.url)}
        style={{
          maxWidth: '94vw', maxHeight: '88vh', objectFit: 'contain',
          borderRadius: 8, background: overlayColors.tooltipImageBg,
          boxShadow: overlayColors.largeImageShadow,
        }}
      />
      <div style={{
        position: 'absolute', left: '50%', bottom: 18, transform: 'translateX(-50%)',
        padding: '5px 10px', borderRadius: 6, fontSize: 11, color: overlayColors.tooltipBodyText,
        background: overlayColors.largeImageCaptionBg, border: `1px solid ${overlayColors.largeImageCaptionBorder}`,
        fontFamily: 'system-ui, -apple-system, sans-serif', whiteSpace: 'nowrap',
      }}>
        {clickChord} 조합키를 떼면 닫힙니다
      </div>
    </div>,
    document.body,
  );
}
