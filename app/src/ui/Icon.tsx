// 앱 UI 공통 아이콘. 외부 이미지 없이 같은 굵기의 선 아이콘으로 그린다.
import React from 'react';

export type IconName =
  | 'chevronRight'
  | 'chevronDown'
  | 'chevronLeft'
  | 'search'
  | 'play'
  | 'stop'
  | 'refresh'
  | 'pin'
  | 'power'
  | 'close'
  | 'pencil'
  | 'home'
  | 'map'
  | 'link'
  | 'layers'
  | 'keyboard'
  | 'user'
  | 'wrench';

const PATHS: Record<IconName, React.ReactNode> = {
  chevronRight: <path d="m9 5 7 7-7 7" />,
  chevronDown: <path d="m5 9 7 7 7-7" />,
  chevronLeft: <path d="m15 5-7 7 7 7" />,
  search: <><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4.5 4.5" /></>,
  play: <path d="M7 4.5v15l12-7.5z" fill="currentColor" stroke="none" />,
  stop: <rect x="6" y="6" width="12" height="12" rx="2.5" fill="currentColor" stroke="none" />,
  refresh: <><path d="M20 11a8 8 0 0 0-14.3-4.9L4 8" /><path d="M4 4v4h4" /><path d="M4 13a8 8 0 0 0 14.3 4.9L20 16" /><path d="M20 20v-4h-4" /></>,
  pin: <><path d="M12 21s7-5.3 7-11a7 7 0 1 0-14 0c0 5.7 7 11 7 11Z" /><circle cx="12" cy="10" r="2.5" /></>,
  power: <><path d="M12 3v9" /><path d="M7.2 6.3a8 8 0 1 0 9.6 0" /></>,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  pencil: <><path d="M4 20h4l11-11-4-4L4 16v4Z" /><path d="m13.5 6.5 4 4" /></>,
  home: <><path d="M4 11 12 4l8 7" /><path d="M6 10v9h12v-9" /></>,
  map: <><path d="M4 6.5 9 4l6 2 5-2.5v13L15 19l-6-2-5 2.5v-13Z" /><path d="M9 4v13M15 6v13" /></>,
  link: <><path d="M10 13a4 4 0 0 0 5.7.1l2.8-2.8a4 4 0 0 0-5.7-5.7L11.5 6" /><path d="M14 11a4 4 0 0 0-5.7-.1l-2.8 2.8a4 4 0 0 0 5.7 5.7L12.5 18" /></>,
  layers: <><path d="m12 4 8 4-8 4-8-4 8-4Z" /><path d="m4 12 8 4 8-4" /><path d="m4 16 8 4 8-4" /></>,
  keyboard: <><rect x="3" y="6" width="18" height="12" rx="2" /><path d="M7 10h.01M11 10h.01M15 10h.01M7 14h10" /></>,
  user: <><circle cx="12" cy="8" r="4" /><path d="M4 20a8 8 0 0 1 16 0" /></>,
  wrench: <path d="M14.5 6.5a4 4 0 0 0-5.6 5.6L4 17v3h3l4.9-4.9a4 4 0 0 0 5.6-5.6l-2.4 2.4-2.5-.5-.5-2.5 2.4-2.4Z" />,
};

export function Icon({ name, size = 16, strokeWidth = 1.8, className }: {
  name: IconName;
  size?: number;
  strokeWidth?: number;
  className?: string;
}): React.ReactElement {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  );
}
