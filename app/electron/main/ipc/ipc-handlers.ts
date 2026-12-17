// IPC 채널 핸들러 맵 합성.
import { buildAppUpdateHandlers } from './ipc-handlers-app-update';
import { buildCaptureInputHandlers } from './ipc-handlers-capture';
import { buildHoyolabMapHandlers } from './ipc-handlers-hoyolab-map';
import { buildLabelsLogsHandlers } from './ipc-handlers-labels-logs';
import { buildMarkerCalibrationHandlers } from './ipc-handlers-markers';
import { buildMinimapSettingsHandlers } from './ipc-handlers-minimap-settings';
import { buildStateProfileHandlers } from './ipc-handlers-state-profiles';
import { buildSyncFilterHandlers } from './ipc-handlers-sync-filters';
import { buildSyncHandlers } from './ipc-handlers-sync';
import { buildWindowOverlayHandlers } from './ipc-handlers-overlay-window';

export function buildIpcHandlerMap(): Record<string, (payload: unknown, sender?: Electron.WebContents) => Promise<unknown> | unknown> {
  return {
    ...buildAppUpdateHandlers(),
    ...buildHoyolabMapHandlers(),
    ...buildStateProfileHandlers(),
    ...buildMinimapSettingsHandlers(),
    ...buildMarkerCalibrationHandlers(),
    ...buildWindowOverlayHandlers(),
    ...buildCaptureInputHandlers(),
    ...buildLabelsLogsHandlers(),
    ...buildSyncHandlers(),
    ...buildSyncFilterHandlers(),
  };
}
