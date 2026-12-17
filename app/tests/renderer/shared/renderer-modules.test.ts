// Direct coverage for the split renderer section/hook modules.
import { describe, expect, it } from 'vitest';


import * as DebugSection from '../../../src/control/DebugSection';
import * as HoyolabMapSection from '../../../src/control/HoyolabMapSection';
import * as ImportExportSection from '../../../src/control/ImportExportSection';
import * as LabelSearchSection from '../../../src/control/LabelSearchSection';
import * as MapCalibrationSection from '../../../src/control/MapCalibrationSection';
import * as MinimapSection from '../../../src/control/MinimapSection';
import * as ProfilesSection from '../../../src/control/ProfilesSection';
import * as RecognitionControls from '../../../src/control/RecognitionControls';
import * as ShortcutsSection from '../../../src/control/ShortcutsSection';
import * as SyncSection from '../../../src/control/SyncSection';
import * as useControlData from '../../../src/control/hooks/useControlData';
import * as useHoyolabMapControls from '../../../src/control/hooks/useHoyolabMapControls';
import * as useSyncSection from '../../../src/control/hooks/useSyncSection';
import * as MarkerCanvasViews from '../../../src/overlay/canvas/MarkerCanvasViews';
import * as markerDrawing from '../../../src/overlay/canvas/markerDrawing';
import * as useMarkerEngine from '../../../src/overlay/hooks/useMarkerEngine';
import * as useMarkerHover from '../../../src/overlay/hooks/useMarkerHover';
import * as useOverlayTargets from '../../../src/overlay/hooks/useOverlayTargets';

describe('renderer split modules', () => {
  it('imports every extracted section, hook and drawing module', () => {
    const modules = [
      DebugSection, HoyolabMapSection, ImportExportSection, LabelSearchSection, MapCalibrationSection,
      MinimapSection, ProfilesSection, RecognitionControls, ShortcutsSection, SyncSection,
      useControlData, useHoyolabMapControls, useSyncSection, MarkerCanvasViews,
      markerDrawing, useMarkerEngine, useMarkerHover, useOverlayTargets,
    ];
    for (const mod of modules) {
      expect(Object.keys(mod).length).toBeGreaterThan(0);
    }
  });
});
