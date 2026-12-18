import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  hideOverlay: vi.fn(),
  clearLocation: vi.fn(),
  resetMinimapState: vi.fn(),
  broadcast: vi.fn(),
  publishCaptureDiagnostics: vi.fn(),
  syncHoyolabMapVisibility: vi.fn(),
  clearCalibrationCaches: vi.fn(),
  checkGameElevation: vi.fn(),
  clientStopCapture: vi.fn(),
  clientStartCapture: vi.fn(),
  state: {
    startRequested: false,
    hoyolabMapExplicitlyOpen: false,
    engineStarted: false,
    gameWindowReady: false,
    gameWindowVisible: false,
    gameWindowActive: false,
    gameWindowMinimized: false,
    mapOpen: false,
    fixtureMode: false,
    minimumLocationCapturedAt: 0,
    markerZoomScale: 1,
    markerZoomSizer: { reset: vi.fn() },
    selectedPid: null as number | null,
    engineHandleRef: null as unknown,
  },
}));

vi.mock('../../electron/main/input/input-diagnostics', () => ({ checkGameElevation: mocks.checkGameElevation }));
vi.mock('../../electron/main/runtime/calibration/calibration-apply', () => ({ clearCalibrationCaches: mocks.clearCalibrationCaches }));
vi.mock('../../electron/main/minimap/minimap-state-reset', () => ({ resetMinimapState: mocks.resetMinimapState }));
vi.mock('../../electron/main/hoyolab/window/hoyolab-map-tracking', () => ({ syncHoyolabMapVisibility: mocks.syncHoyolabMapVisibility }));
vi.mock('../../electron/main/runtime/calibration/location-apply', () => ({ clearLocation: mocks.clearLocation }));
vi.mock('../../electron/main/overlay/overlay-visibility', () => ({ hideOverlay: mocks.hideOverlay }));
vi.mock('../../electron/main/overlay/broadcast', () => ({ broadcast: mocks.broadcast }));
vi.mock('../../electron/main/overlay/capture-diagnostics', () => ({ publishCaptureDiagnostics: mocks.publishCaptureDiagnostics }));
vi.mock('../../electron/main-state', () => ({ S: mocks.state }));

import { stopCapture } from '../../electron/main/overlay/capture-start';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.state.engineHandleRef = {
    client: { stopCapture: mocks.clientStopCapture, startCapture: mocks.clientStartCapture },
  };
  mocks.state.startRequested = true;
  mocks.state.hoyolabMapExplicitlyOpen = true;
  mocks.state.engineStarted = true;
  mocks.state.gameWindowReady = true;
  mocks.state.gameWindowVisible = true;
  mocks.state.gameWindowActive = true;
  mocks.state.gameWindowMinimized = true;
  mocks.state.mapOpen = true;
  mocks.state.fixtureMode = false;
});

describe('stopCapture teardown helper', () => {
  it('resets capture state and broadcasts the shared teardown sequence', () => {
    stopCapture('테스트 중지');

    expect(mocks.state).toMatchObject({
      startRequested: false, hoyolabMapExplicitlyOpen: false, engineStarted: false,
      gameWindowReady: false, gameWindowVisible: false, gameWindowActive: false,
      gameWindowMinimized: false, mapOpen: false,
    });
    expect(mocks.hideOverlay).toHaveBeenCalled();
    expect(mocks.clearLocation).toHaveBeenCalledWith('테스트 중지');
    expect(mocks.resetMinimapState).toHaveBeenCalled();
    expect(mocks.broadcast).toHaveBeenCalledWith('engine:map', { open: false, minimap: false });
    expect(mocks.clientStopCapture).toHaveBeenCalled();
    expect(mocks.syncHoyolabMapVisibility).toHaveBeenCalled();
    expect(mocks.publishCaptureDiagnostics).toHaveBeenCalled();
  });

  it('preserves requested capture flags during a source switch', () => {
    stopCapture('캡처 소스 변경', true);

    expect(mocks.state.startRequested).toBe(true);
    expect(mocks.state.hoyolabMapExplicitlyOpen).toBe(true);
    expect(mocks.state.engineStarted).toBe(true);
    expect(mocks.state.gameWindowVisible).toBe(true);
    expect(mocks.state.gameWindowReady).toBe(false);
    expect(mocks.state.mapOpen).toBe(false);
    expect(mocks.clientStopCapture).toHaveBeenCalled();
    expect(mocks.clearLocation).toHaveBeenCalledWith('캡처 소스 변경');
  });
});
