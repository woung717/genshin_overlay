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
  | 'close';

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
