// OS 작업표시줄/Dock에 표시할 앱 아이콘 경로와 macOS Dock 아이콘 적용.
import fs from 'node:fs';
import path from 'node:path';
import { app, nativeImage } from 'electron';
import { S } from '../../main-state';

/** 개발/패키지 실행 모두에서 마커 앱 아이콘 파일 경로를 찾는다. */
export function appIconPath(platform: NodeJS.Platform = process.platform): string {
  const fileName = platform === 'win32' ? 'icon.ico' : 'icon.png';
  const candidates = [
    path.join(S.APP_ROOT, 'assets', fileName),
    path.join(S.APP_ROOT, 'build', fileName),
    path.join(S.APP_ROOT, 'assets', 'icon.png'),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch { /* fall through */ }
  }
  return path.join(S.APP_ROOT, 'assets', fileName);
}

/** macOS Dock/앱 전환기 아이콘을 마커 아이콘으로 맞춘다. */
export function applyDockIcon(platform: NodeJS.Platform = process.platform): void {
  if (platform !== 'darwin') return;
  try {
    const dock = app.dock;
    if (!dock) return;
    const image = nativeImage.createFromPath(appIconPath(platform));
    if (!image.isEmpty()) dock.setIcon(image);
  } catch { /* 아이콘은 표시용이므로 실패해도 앱 시작을 막지 않는다. */ }
}
