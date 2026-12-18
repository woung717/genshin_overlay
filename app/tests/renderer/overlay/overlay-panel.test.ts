// Panel 직접 테스트: 지역 트리 렌더·접힘/설정 탭·press 라우팅·슬라이더 갱신.
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/bridge', () => ({ bridge: { invoke: vi.fn(async () => null) } }));

import Panel, { formatPanelCounts, panelInputHint, panelPressRoute, updatePanelSettings } from '../../../src/overlay/Panel';
import { bridge } from '../../../src/bridge';
import { useApp, type AppState } from '../../../src/store';
import { ko } from '../../../src/i18n.ko';
import { recordPress } from '../../../src/overlay/model/press';

function setStore(patch: Partial<AppState>): void {
  Object.assign(useApp.getInitialState(), patch);
  useApp.setState(patch);
}

const LABELS = [
  { label_id: 1, name: '몬드', parent_id: 0, regions: [{ map_id: 2, area_id: 1, name: '몬드' }] },
  { label_id: 2, name: '신상', parent_id: 1, regions: [{ map_id: 2, area_id: 1, name: '몬드' }] },
  { label_id: 3, name: '워프', parent_id: 1, regions: [{ map_id: 2, area_id: 1, name: '몬드' }] },
];

const baseStore = (): Partial<AppState> => ({
  actionError: null,
  collapsed: false,
  panelTab: 'markers',
  filters: {},
  labels: LABELS,
  counts: { total: 3, collected: 1 },
  clickChord: 'Shift',
  clickMode: false,
  panel: { opacity: 0.9, markerSize: 1, hideCollected: false, regionFilters: {}, treeExpanded: { '2:1:1': true } },
  sync: { state: 'connected', account: null, account_name: null, account_known: true, last_error: null, pending_writes: 0, interval_missing: null },
});

beforeEach(() => {
  vi.mocked(bridge.invoke).mockClear();
  setStore(baseStore());
});

describe('Panel helpers', () => {
  it('formats counts and input hints from store values', () => {
    expect(formatPanelCounts(null)).toBe('');
    expect(formatPanelCounts({ total: 3, collected: 1 })).toBe('1 / 3 수집');
    expect(panelInputHint(false, 'Shift')).toBe(ko.panel.inputHint.replace('{chord}', 'Shift'));
    expect(panelInputHint(true, 'Shift')).toBe(ko.panel.clickModeHint);
  });

  it('routes press-correlated actions and rejects drags', () => {
    const payload = { value: true };
    const route = panelPressRoute('panel:collapse', payload);
    const el = { dataset: {} } as unknown as HTMLElement;
    const mouseDown = { currentTarget: el, clientX: 5, clientY: 5 } as unknown as React.MouseEvent<HTMLElement>;
    const click = { currentTarget: el, clientX: 5, clientY: 5, preventDefault: vi.fn() } as unknown as React.MouseEvent<HTMLElement>;
    route.onMouseDown!(mouseDown);
    route.onClick!(click);
    expect(click.preventDefault).toHaveBeenCalled();
    expect(bridge.invoke).toHaveBeenCalledWith('panel:input', expect.objectContaining({
      action: 'panel:collapse', domEvent: 'click', payload,
    }));

    vi.mocked(bridge.invoke).mockClear();
    recordPress(el, { clientX: 5, clientY: 5 });
    const dragged = { currentTarget: el, clientX: 80, clientY: 80, preventDefault: vi.fn() } as unknown as React.MouseEvent<HTMLElement>;
    route.onClick!(dragged);
    expect(bridge.invoke).not.toHaveBeenCalled();
  });

  it('applies slider patches to the store and persists them', () => {
    updatePanelSettings({ markerSize: 1.5, opacity: 0.6 });
    expect(useApp.getState().panel.markerSize).toBe(1.5);
    expect(useApp.getState().panel.opacity).toBe(0.6);
    expect(bridge.invoke).toHaveBeenCalledWith('panel:settings', expect.objectContaining({ markerSize: 1.5, opacity: 0.6 }));
  });

  it('reverts optimistic slider update and surfaces failure when persistence rejects', async () => {
    const previous = useApp.getState().panel;
    vi.mocked(bridge.invoke).mockRejectedValueOnce(new Error('save down'));
    updatePanelSettings({ markerSize: 1.5 });
    expect(useApp.getState().panel.markerSize).toBe(1.5);
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
    expect(useApp.getState().panel).toEqual(previous);
    expect(useApp.getState().actionError).toContain('Error: save down');
  });
});

describe('Panel rendering', () => {
  it('renders the collapsed tab and expands on press action attributes', () => {
    setStore({ ...baseStore(), collapsed: true });
    const html = renderToStaticMarkup(React.createElement(Panel));
    expect(html).toContain(ko.panel.expand);
    expect(html).toContain('data-press-action="panel:collapse"');
    expect(html).not.toContain('data-region-group');
  });

  it('renders region groups and marker labels in the markers tab', () => {
    const html = renderToStaticMarkup(React.createElement(Panel));
    expect(html).toContain('data-region-group="2:1"');
    expect(html).toContain('몬드');
    expect(html).toContain('신상');
    expect(html).toContain('워프');
    expect(html).toContain('3/3');
    expect(html).toContain('1 / 3 수집');
    expect(html).not.toContain('data-panel-slider');
  });

  it('renders settings sliders and sync status in the settings tab', () => {
    setStore({
      ...baseStore(),
      panelTab: 'settings',
      sync: { ...baseStore().sync!, last_error: '연결 오류' },
    });
    const html = renderToStaticMarkup(React.createElement(Panel));
    expect(html).toContain('data-panel-slider="markerSize"');
    expect(html).toContain('data-panel-slider="opacity"');
    expect(html).toContain(ko.panel.openSettings);
    expect(html).toContain('상태: connected');
    expect(html).toContain('연결 오류');
  });
});
