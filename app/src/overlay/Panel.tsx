// 오른쪽 접이식 패널. 상위 오버레이 레이어의 공통 불투명도(88%)를 따른다.
// - 마커 탭: 지역 → 종류 → 세부종류 접이식 체크 목록 + 전체 켜기/끄기 + 수집 완료 숨기기.
//   모든 조작은 마커 입력과 동등한 press 상관 경로(panel:input)로 처리한다:
//   설정한 조합키(기본 Shift) 동안만 실제 조작 대상이 입력을 받고, mac Control+좌클릭의 contextmenu도
//   물리 좌로 분류되어 동작한다(물리 우 press는 패널 액션을 수행하지 않는다).
// - 설정 탭: 마커 크기/투명도(즉시 반영·저장·재실행 복구)와 설정 창 열기.
//   검색·단축키 지정·가져오기처럼 키보드 포커스가 필요한 작업은 설정 창에서 한다.
// - 종류 표시 필터는 collected/favorite 기록을 변경하지 않는다(누적 카운트도 불변).
import React, { useMemo } from 'react';
import { bridge } from '../bridge';
import { useApp, type OverlayPanelState, type PanelTab } from '../store';
import { ko } from '../i18n.ko';
import { recordPress, pressOf, pressDragged } from './model/press';
import { regionGroups, type RegionGroup } from './panelFilter';
import { regionLabelEnabled } from '../../electron/map/region-filters';
import { markerIconPath } from './iconAssets';
import { overlayColors, overlayCss } from './model/overlayTheme';
import { invokeFailureMessage } from '../control/model/controlActions';
import { Icon } from '../ui/Icon';

type Tab = PanelTab;
type PanelPatch = Partial<Pick<OverlayPanelState, 'opacity' | 'markerSize' | 'hideCollected'>>;

function handlePressMouseDown(e: React.MouseEvent<HTMLElement>): void {
  recordPress(e.currentTarget, e);
}

async function runPanelInput(payload: Record<string, unknown>): Promise<void> {
  const failure = await invokeFailureMessage(
    bridge.invoke, 'panel:input', payload, '패널 조작을 적용하지 못했습니다.',
  );
  if (failure) useApp.getState().setActionError(failure);
}

function sendPanelPress(
  e: React.MouseEvent<HTMLElement>,
  action: string,
  payload: Record<string, unknown> | undefined,
  guardDrag: boolean,
  domEvent: 'click' | 'contextmenu',
): void {
  e.preventDefault();
  if (guardDrag && pressDragged(e.currentTarget, e)) return;
  useApp.getState().setActionError(null);
  void runPanelInput({ action, domEvent, press: pressOf(e.currentTarget), payload });
}

/** press 상관 경로 조작: click과 contextmenu 모두 동일 액션을 하나의 press로 청구한다. */
function buildPressRoute(action: string, payload: Record<string, unknown> | undefined, guardDrag: boolean): React.HTMLAttributes<HTMLElement> {
  return {
    onMouseDown: handlePressMouseDown,
    onClick: (e) => sendPanelPress(e, action, payload, guardDrag, 'click'),
    onContextMenu: (e) => sendPanelPress(e, action, payload, guardDrag, 'contextmenu'),
  };
}

export function panelPressRoute(action: string, payload?: Record<string, unknown>): React.HTMLAttributes<HTMLElement> {
  return buildPressRoute(action, payload, true);
}

function settingsPressRoute(action: string, payload?: Record<string, unknown>): React.HTMLAttributes<HTMLElement> {
  return buildPressRoute(action, payload, false);
}

/** 패널의 수집 카운트 표시 문자열(값이 없으면 빈 문자열). */
export function formatPanelCounts(counts: { total: number; collected: number } | null): string {
  if (!counts) return '';
  return (ko.panel.counts as string).replace('{collected}', String(counts.collected)).replace('{total}', String(counts.total));
}

/** 패널 하단 입력 안내 문구. 클릭 모드면 조합키 없이 조작한다고 안내한다. */
export function panelInputHint(clickMode: boolean, clickChord: string): string {
  return clickMode ? ko.panel.clickModeHint : ko.panel.inputHint.replace('{chord}', clickChord);
}

async function persistPanelSettings(next: OverlayPanelState, previous: OverlayPanelState): Promise<void> {
  const failure = await invokeFailureMessage(
    bridge.invoke, 'panel:settings', next, '패널 설정을 저장하지 못했습니다.',
  );
  if (!failure) return;
  const state = useApp.getState();
  state.setPanel(previous);
  state.setActionError(failure);
}

/** 슬라이더 조작을 store와 main에 즉시 반영한다(press claim 없이 전용 채널 사용). */
export function updatePanelSettings(patch: PanelPatch): void {
  const state = useApp.getState();
  const previous = state.panel;
  const next = { ...previous, ...patch };
  state.setPanel(next);
  state.setActionError(null);
  void persistPanelSettings(next, previous);
}

function regionEnabled(filters: Record<string, boolean>, panel: OverlayPanelState, region: RegionGroup, labelId: number): boolean {
  return regionLabelEnabled(filters, panel.regionFilters ?? {}, { ...region, label_id: labelId });
}

function RegionCheckbox(props: {
  ids: number[];
  role: string;
  regionGroup: RegionGroup;
  regionKey: string;
  mapId: number;
  areaId: number;
  filters: Record<string, boolean>;
  panel: OverlayPanelState;
  labelId?: number;
}): React.ReactElement {
  const { ids, role, regionGroup, regionKey, mapId, areaId, filters, panel, labelId } = props;
  const enabledFlags = ids.map((id) => regionEnabled(filters, panel, regionGroup, id));
  const checked = enabledFlags.every(Boolean);
  const indeterminate = enabledFlags.some(Boolean) && !checked;
  const route = panelPressRoute('filters:region', { map_id: mapId, area_id: areaId, label_ids: ids, enabled: !checked });
  const attrs: Record<string, unknown> = { 'data-role': role, 'data-region': regionKey };
  if (labelId !== undefined) attrs['data-label-id'] = labelId;
  return (
    <input
      type="checkbox"
      className="ov-check"
      data-input-target="1"
      data-press-action="filters:region"
      {...attrs}
      checked={checked}
      ref={(el) => { if (el) el.indeterminate = indeterminate; }}
      aria-label={`${regionGroup.name} ${role === 'region' ? '전체' : role} 표시`}
      {...route}
    />
  );
}

function DisclosureButton(props: { treeKey: string; name: string; open: boolean }): React.ReactElement {
  return (
    <button
      type="button"
      className="ov-disclosure"
      data-input-target="1"
      data-press-action="panel:tree"
      data-tree-key={props.treeKey}
      aria-expanded={props.open}
      {...panelPressRoute('panel:tree', { key: props.treeKey, value: !props.open })}
    >
      <Icon name={props.open ? 'chevronDown' : 'chevronRight'} size={13} strokeWidth={2} />
      <span>{props.name}</span>
    </button>
  );
}

function CategoryBlock(props: {
  regionGroup: RegionGroup;
  category: RegionGroup['categories'][number];
  panel: OverlayPanelState;
  filters: Record<string, boolean>;
}): React.ReactElement {
  const { regionGroup, category, panel, filters } = props;
  const key = `${regionGroup.key}:${category.label.label_id}`;
  const open = panel.treeExpanded?.[key] ?? false;
  const itemIds = category.items.map((label) => label.label_id);
  return (
    <div className="ov-cat">
      <div className="ov-row ov-cat-row">
        <RegionCheckbox ids={itemIds} role={category.label.name} regionGroup={regionGroup} regionKey={regionGroup.key} mapId={regionGroup.map_id} areaId={regionGroup.area_id} filters={filters} panel={panel} />
        <DisclosureButton treeKey={key} name={category.label.name} open={open} />
      </div>
      {open && (
        <div className="ov-leaves">
          {category.items.map((label) => {
            const on = regionEnabled(filters, panel, regionGroup, label.label_id);
            const icon = markerIconPath(label.label_id);
            return (
              <label key={label.label_id} className={`ov-leaf${on ? ' is-on' : ''}`}>
                <RegionCheckbox ids={[label.label_id]} role="child" regionGroup={regionGroup} regionKey={regionGroup.key} mapId={regionGroup.map_id} areaId={regionGroup.area_id} filters={filters} panel={panel} labelId={label.label_id} />
                <span className="ov-leaf-icon">
                  {icon ? <img src={icon} alt="" width={18} height={18} loading="lazy" draggable={false} /> : <span className="ov-leaf-initial">{label.name.slice(0, 1)}</span>}
                </span>
                <span className="ov-leaf-name">{label.name}</span>
              </label>
            );
          })}
        </div>
      )}
    </div>
  );
}

function RegionSection(props: { region: RegionGroup; panel: OverlayPanelState; filters: Record<string, boolean> }): React.ReactElement {
  const { region, panel, filters } = props;
  const expanded = panel.treeExpanded?.[region.key] ?? true;
  const allItems = region.categories.flatMap((category) => category.items);
  const allIds = allItems.map((label) => label.label_id);
  const enabledCount = allItems.filter((label) => regionEnabled(filters, panel, region, label.label_id)).length;
  return (
    <section data-region-group={region.key} className="ov-region">
      <div className="ov-row ov-region-row">
        <RegionCheckbox ids={allIds} role="region" regionGroup={region} regionKey={region.key} mapId={region.map_id} areaId={region.area_id} filters={filters} panel={panel} />
        <DisclosureButton treeKey={region.key} name={region.name} open={expanded} />
        <span className="ov-count">{enabledCount}/{allItems.length}</span>
      </div>
      {expanded && region.categories.map((category) => (
        <CategoryBlock key={`${region.key}:${category.label.label_id}`} regionGroup={region} category={category} panel={panel} filters={filters} />
      ))}
    </section>
  );
}

function PanelFooter(props: { counts: { total: number; collected: number } | null; clickMode: boolean; clickChord: string }): React.ReactElement {
  return (
    <div className="ov-foot">
      <div className="ov-foot-row">
        <span className="ov-counts">{formatPanelCounts(props.counts)}</span>
        {props.clickMode && <span className="ov-pill is-ok">클릭 모드</span>}
      </div>
      <div className="ov-foot-hint">{panelInputHint(props.clickMode, props.clickChord)}</div>
    </div>
  );
}

function CollapsedPanel(): React.ReactElement {
  return (
    <>
      <style>{overlayCss}</style>
      <div
        className="ov-collapsed"
        data-input-target="1"
        data-panel-root="1"
        data-press-action="panel:collapse"
        {...panelPressRoute('panel:collapse', { value: false })}
        title={ko.panel.expand}
      >
        <Icon name="chevronLeft" size={12} strokeWidth={2} />
        <span>{ko.panel.expand}</span>
      </div>
    </>
  );
}

function PanelTabs({ tab }: { tab: Tab }): React.ReactElement {
  const tabs: Tab[] = ['markers', 'settings'];
  return (
    <div className="ov-head">
      <div className="ov-tabs" role="tablist" aria-label="패널 메뉴">
        {tabs.map((name) => (
          <button
            type="button"
            key={name}
            className={`ov-tab${tab === name ? ' is-active' : ''}`}
            role="tab"
            aria-selected={tab === name}
            data-input-target="1"
            data-press-action="panel:tab"
            data-tab={name}
            {...panelPressRoute('panel:tab', { tab: name })}
          >
            {name === 'markers' ? ko.panel.markers : ko.panel.settings}
          </button>
        ))}
      </div>
      <button
        type="button"
        className="ov-collapse-btn"
        data-input-target="1"
        data-press-action="panel:collapse"
        {...panelPressRoute('panel:collapse', { value: true })}
        aria-label={ko.panel.collapse}
        title={ko.panel.collapse}
      >
        <Icon name="chevronRight" size={16} strokeWidth={2} />
      </button>
    </div>
  );
}

function MarkersTab(props: {
  groups: RegionGroup[];
  filters: Record<string, boolean>;
  panel: OverlayPanelState;
  counts: { total: number; collected: number } | null;
  clickMode: boolean;
  clickChord: string;
}): React.ReactElement {
  return (
    <div className="ov-markers-body">
      <div className="ov-toolbar">
        <button type="button" className="ov-btn ov-btn-toolbar" data-input-target="1" data-press-action="filters:set_all_on" {...panelPressRoute('filters:set_all_on')}>{ko.panel.allOn}</button>
        <button type="button" className="ov-btn ov-btn-toolbar" data-input-target="1" data-press-action="filters:set_all_off" {...panelPressRoute('filters:set_all_off')}>{ko.panel.allOff}</button>
      </div>
      <label className="ov-toggle" data-input-target="1">
        <span>{ko.panel.hideCollected}</span>
        <input
          type="checkbox"
          className="ov-check"
          data-input-target="1"
          data-press-action="panel:hide_collected"
          checked={props.panel.hideCollected}
          {...panelPressRoute('panel:hide_collected', { value: !props.panel.hideCollected })}
        />
      </label>
      <div className="ov-tree" data-input-target="1" data-panel-scroll="1">
        {props.groups.map((region) => <RegionSection key={region.key} region={region} panel={props.panel} filters={props.filters} />)}
        {props.groups.length === 0 && <div className="ov-tree-empty">지역별 마커 목록을 불러오는 중…</div>}
      </div>
      <PanelFooter counts={props.counts} clickMode={props.clickMode} clickChord={props.clickChord} />
    </div>
  );
}

function syncStateLabel(state: string): string {
  if (state === 'connected' || state === 'ready') return '연결됨';
  if (state === 'reading' || state === 'writing') return '동기화 중';
  if (state === 'account_unknown') return '로그인 필요';
  if (state === 'error') return '오류';
  return '연결 안 됨';
}

function SettingsSection(props: {
  panel: Pick<OverlayPanelState, 'opacity' | 'markerSize' | 'hideCollected'>;
  onUpdate: (p: PanelPatch) => void;
  sync: { state: string; account: string | null; account_known: boolean; last_error: string | null };
}): React.ReactElement {
  const sizePct = Math.round(props.panel.markerSize * 100);
  const opacityPct = Math.round(props.panel.opacity * 100);
  const syncLabel = syncStateLabel(props.sync.state);
  return (
    <div className="ov-settings">
      <div className="ov-section-label">마커 표시</div>
      <label className="ov-slider">
        <span className="ov-slider-head"><span>{ko.panel.markerSize}</span><span className="ov-value">{sizePct}%</span></span>
        <input
          aria-label={ko.panel.markerSize}
          data-input-target="1" data-panel-slider="markerSize"
          className="ov-range" type="range" min={0.6} max={2} step={0.1}
          value={props.panel.markerSize}
          onChange={(e) => props.onUpdate({ markerSize: Number(e.target.value) })}
        />
      </label>
      <label className="ov-slider">
        <span className="ov-slider-head"><span>{ko.panel.markerOpacity}</span><span className="ov-value">{opacityPct}%</span></span>
        <input
          aria-label={ko.panel.markerOpacity}
          data-input-target="1" data-panel-slider="opacity"
          className="ov-range" type="range" min={0.3} max={1} step={0.05}
          value={props.panel.opacity}
          onChange={(e) => props.onUpdate({ opacity: Number(e.target.value) })}
        />
      </label>

      <div className="ov-divider" />

      <div className="ov-section-label">앱</div>
      <button type="button" className="ov-btn ov-btn-outline ov-btn-block" data-input-target="1" data-press-action="app:open_settings" {...settingsPressRoute('app:open_settings')}>
        {ko.panel.openSettings}
      </button>

      <div className="ov-divider" />

      <div className="ov-section-label">HoYoLAB</div>
      <div className="ov-status-row">
        <span>연결 상태</span>
        <span className={`ov-pill ${props.sync.state === 'connected' || props.sync.state === 'ready' ? 'is-ok' : 'is-warn'}`}>{syncLabel}</span>
      </div>
      <div className="ov-sync-meta">상태: {props.sync.state}</div>
      {props.sync.last_error && <div className="ov-error" role="alert">{props.sync.last_error}</div>}
    </div>
  );
}

export default function Panel(): React.ReactElement {
  const collapsed = useApp((s) => s.collapsed);
  const panelTab = useApp((s) => s.panelTab);
  const filters = useApp((s) => s.filters);
  const labels = useApp((s) => s.labels);
  const panel = useApp((s) => s.panel);
  const sync = useApp((s) => s.sync);
  const counts = useApp((s) => s.counts);
  const clickChord = useApp((s) => s.clickChord);
  const clickMode = useApp((s) => s.clickMode);
  const actionError = useApp((s) => s.actionError);
  const groups = useMemo(() => regionGroups(labels), [labels]);
  const tab: Tab = panelTab;

  if (collapsed) return <CollapsedPanel />;

  return (
    <>
      <style>{overlayCss}</style>
      <div className="ov-panel" data-panel-root="1">
        <PanelTabs tab={tab} />
        {actionError && (
          <div role="alert" data-panel-error="1" className="ov-error-banner">{actionError}</div>
        )}
        {tab === 'markers' && (
          <MarkersTab groups={groups} filters={filters} panel={panel} counts={counts} clickMode={clickMode} clickChord={clickChord} />
        )}
        {tab === 'settings' && <SettingsSection panel={panel} onUpdate={updatePanelSettings} sync={sync} />}
      </div>
    </>
  );
}
