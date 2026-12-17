// Direct coverage for the split HoYoLAB map helper and bridge-script modules.
import { describe, expect, it } from 'vitest';
import * as constants from '../../../electron/hoyolab/map/constants';
import * as geometry from '../../../electron/hoyolab/map/geometry';
import * as urls from '../../../electron/hoyolab/map/urls';
import * as windowModule from '../../../electron/hoyolab/map/window';
import { BRIDGE_API_SCRIPT } from '../../../electron/hoyolab/map/bridge/api';
import { BRIDGE_AREAS_SCRIPT } from '../../../electron/hoyolab/map/bridge/areas';
import { BRIDGE_CORE_SCRIPT } from '../../../electron/hoyolab/map/bridge/core';
import { BRIDGE_EVENTS_SCRIPT } from '../../../electron/hoyolab/map/bridge/events';
import { BRIDGE_FILTER_SCRIPT } from '../../../electron/hoyolab/map/bridge/filter';
import { BRIDGE_FINDERS_SCRIPT } from '../../../electron/hoyolab/map/bridge/finders';
import { BRIDGE_MARKER_SCRIPT } from '../../../electron/hoyolab/map/bridge/marker';
import { BRIDGE_PANELS_SCRIPT } from '../../../electron/hoyolab/map/bridge/panels';
import { BRIDGE_POPUP_SCRIPT } from '../../../electron/hoyolab/map/bridge/popup';
import { BRIDGE_UI_BASE_SCRIPT } from '../../../electron/hoyolab/map/bridge/ui-base';

const ALLOWED_MAP_URL = 'https://act.hoyolab.com/ys/app/interactive-map/index.html';
const EVIL_URL = 'https://evil.example/x';

describe('HoYoLAB map split modules', () => {
  it('keeps map settings/window helpers and URL allowlists consistent', () => {
    expect(constants.HOYOLAB_MAP_SETTING).toBe('hoyolab.map_window');
    expect(constants.HOYOLAB_MAP_PARTITION).toBe('persist:hoyolab-map');
    expect(geometry.sanitizeHoyolabMapOpacity(2)).toBe(1);
    expect(geometry.sanitizeHoyolabMapOpacity('bad')).toBe(0.8);
    expect(geometry.shouldShowHoyolabMapWindow({
      enabled: true, captureStarted: false, explicitOpen: true, mapOpen: false, preview: false,
    })).toBe(true);
    expect(urls.isAllowedHoyolabUrl(ALLOWED_MAP_URL)).toBe(true);
    expect(urls.isAllowedHoyolabUrl(EVIL_URL)).toBe(false);
    expect(windowModule.hoyolabMapSizeForWidth(432).width).toBe(432);
  });

  it('provides all bridge script sections as non-empty readable fragments', () => {
    const fragments = [
      BRIDGE_API_SCRIPT, BRIDGE_AREAS_SCRIPT, BRIDGE_CORE_SCRIPT, BRIDGE_EVENTS_SCRIPT,
      BRIDGE_FILTER_SCRIPT, BRIDGE_FINDERS_SCRIPT, BRIDGE_MARKER_SCRIPT, BRIDGE_PANELS_SCRIPT,
      BRIDGE_POPUP_SCRIPT, BRIDGE_UI_BASE_SCRIPT,
    ];
    expect(fragments.every((fragment) => fragment.length > 50)).toBe(true);
    expect(BRIDGE_CORE_SCRIPT).toContain('__genshinOverlayHoyolab');
    expect(BRIDGE_MARKER_SCRIPT).toContain('SVG_NS');
  });
});
