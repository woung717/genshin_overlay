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
    <span className="window-preview">
      {enabled && preview?.image ? (
        <img
          data-window-thumbnail="1"
          src={preview.image}
          alt="이 창의 화면 미리보기"
          className="window-thumb"
        />
      ) : (
        <span
          data-window-preview-placeholder="1"
          title={preview?.detail ?? preview?.reason ?? undefined}
          className="window-thumb window-thumb-empty"
        >
          {enabled ? (preview?.reason ?? '미리보기 불러오는 중…') : '미리보기 꺼짐'}
        </span>
      )}
      {enabled && preview?.image && (
        <small
          data-thumbnail-timestamp="1"
          className="window-thumb-meta"
          style={{ color: age > 10 ? colors.warning : colors.textMuted }}
        >
          {new Date(preview.capturedAt).toLocaleTimeString()} 갱신
          {preview.stale ? ' · 최근 정상 화면' : age > 10 ? ` · ${age}초 전` : ''}
        </small>
      )}
    </span>
  );
}
