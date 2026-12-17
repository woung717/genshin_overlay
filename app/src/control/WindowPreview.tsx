import React from 'react';
import type { WindowThumbnail } from '../../electron/capture/window-thumbnails';
import { colors } from './model/theme';
import { MS_PER_SECOND } from '../time';

export default function WindowPreview({ preview, enabled, now }: {
  preview?: WindowThumbnail;
  enabled: boolean;
  now: number;
}): React.ReactElement {
  const age = preview?.capturedAt ? Math.max(0, Math.floor((now - preview.capturedAt) / MS_PER_SECOND)) : 0;
  return (
    <span style={{ display: 'block', flexShrink: 0, width: 160, minWidth: 0, maxWidth: 160 }}>
      {enabled && preview?.image ? (
        <img
          data-window-thumbnail="1"
          src={preview.image}
          alt="이 창의 화면 미리보기"
          style={{ display: 'block', width: 160, height: 90, objectFit: 'contain', background: colors.previewBg, borderRadius: 4 }}
        />
      ) : (
        <span
          data-window-preview-placeholder="1"
          title={preview?.detail ?? preview?.reason ?? undefined}
          style={{
            display: 'flex', alignItems: 'center', justifyContent: 'center', width: 160, height: 90,
            boxSizing: 'border-box', padding: 8, background: colors.surfaceLog, borderRadius: 4,
            fontSize: 11, color: colors.textMuted, textAlign: 'center', overflow: 'hidden',
            overflowWrap: 'anywhere', wordBreak: 'break-word', whiteSpace: 'normal',
          }}
        >
          {enabled ? (preview?.reason ?? '미리보기 불러오는 중…') : '미리보기 꺼짐'}
        </span>
      )}
      {enabled && preview?.image && (
        <small
          data-thumbnail-timestamp="1"
          style={{ display: 'block', fontSize: 10, color: age > 10 ? colors.warningText : colors.textMuted, marginTop: 4 }}
        >
          {new Date(preview.capturedAt).toLocaleTimeString()} 갱신
          {preview.stale ? ' · 최근 정상 화면 (게임 활성 시 갱신)' : age > 10 ? ` · ${age}초 전 (갱신 대기)` : ''}
        </small>
      )}
    </span>
  );
}
