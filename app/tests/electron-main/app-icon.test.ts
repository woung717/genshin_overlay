// Runtime taskbar/Dock icon path and macOS Dock icon application.
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  setIcon: vi.fn(),
  createFromPath: vi.fn((_path: string) => ({ isEmpty: () => false })),
}));

vi.mock('electron', () => ({
  app: { dock: { setIcon: mocks.setIcon } },
  nativeImage: { createFromPath: mocks.createFromPath },
}));
vi.mock('../../electron/main-state', () => ({
  S: { APP_ROOT: path.resolve(__dirname, '..', '..') },
}));

import { appIconPath, applyDockIcon } from '../../electron/main/runtime/app-icon';

describe('app icon paths', () => {
  it('uses the packaged marker icons for Windows and macOS', () => {
    expect(appIconPath('win32')).toBe(path.join(path.resolve(__dirname, '..', '..'), 'assets', 'icon.ico'));
    expect(appIconPath('darwin')).toBe(path.join(path.resolve(__dirname, '..', '..'), 'assets', 'icon.png'));
  });

  it('sets the macOS dock icon to the marker icon', () => {
    mocks.setIcon.mockClear();
    mocks.createFromPath.mockClear();
    applyDockIcon('darwin');
    expect(mocks.createFromPath).toHaveBeenCalledWith(path.join(path.resolve(__dirname, '..', '..'), 'assets', 'icon.png'));
    expect(mocks.setIcon).toHaveBeenCalledTimes(1);

    mocks.setIcon.mockClear();
    applyDockIcon('win32');
    expect(mocks.setIcon).not.toHaveBeenCalled();
  });
});
