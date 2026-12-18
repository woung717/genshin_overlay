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
import { useApp, type LabelMeta, type OverlayPanelState, type PanelTab } from '../store';
import { ko } from '../i18n.ko';
import { recordPress, pressOf, pressDragged } from './model/press';
import { regionGroups, type RegionGroup } from './panelFilter';
import { regionLabelEnabled } from '../../electron/map/region-filters';
import { markerIconPath } from './iconAssets';
import { overlayColors } from './model/overlayTheme';
import { invokeFailureMessage } from '../control/model/controlActions';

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
      data-input-target="1"
      data-press-action="panel:tree"
      data-tree-key={props.treeKey}
      aria-expanded={props.open}
      {...panelPressRoute('panel:tree', { key: props.treeKey, value: !props.open })}
      style={{ flex: 1, textAlign: 'left', border: 0, background: 'transparent', color: 'inherit', padding: '8px 4px', cursor: 'pointer', fontSize: 13 }}
    >{props.open ? '▾' : '▸'} {props.name}</button>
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
    <div style={{ marginLeft: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <RegionCheckbox ids={itemIds} role={category.label.name} regionGroup={regionGroup} regionKey={regionGroup.key} mapId={regionGroup.map_id} areaId={regionGroup.area_id} filters={filters} panel={panel} />
        <DisclosureButton treeKey={key} name={category.label.name} open={open} />
      </div>
      {open && category.items.map((label) => (
        <label key={label.label_id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px', marginLeft: 16, fontSize: 12, borderRadius: 5, background: regionEnabled(filters, panel, regionGroup, label.label_id) ? overlayColors.panelRowHighlight : 'transparent' }}>
          <RegionCheckbox ids={[label.label_id]} role="child" regionGroup={regionGroup} regionKey={regionGroup.key} mapId={regionGroup.map_id} areaId={regionGroup.area_id} filters={filters} panel={panel} labelId={label.label_id} />
          <span style={{ display: 'inline-flex', width: 20, height: 20, alignItems: 'center', justifyContent: 'center', flex: 'none' }}>
            {markerIconPath(label.label_id) ? <img src={markerIconPath(label.label_id)} alt="" width={20} height={20} loading="lazy" draggable={false} style={{ objectFit: 'contain' }} /> : label.name.slice(0, 1)}
          </span>
          <span>{label.name}</span>
        </label>
      ))}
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
    <section data-region-group={region.key} style={{ borderBottom: `1px solid ${overlayColors.panelRegionDivider}`, paddingBottom: 4 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: overlayColors.panelAccent }}>
        <RegionCheckbox ids={allIds} role="region" regionGroup={region} regionKey={region.key} mapId={region.map_id} areaId={region.area_id} filters={filters} panel={panel} />
        <DisclosureButton treeKey={region.key} name={region.name} open={expanded} />
        <span style={{ fontSize: 11, color: overlayColors.panelMutedText }}>{enabledCount}/{allItems.length}</span>
      </div>
      {expanded && region.categories.map((category) => (
        <CategoryBlock key={`${region.key}:${category.label.label_id}`} regionGroup={region} category={category} panel={panel} filters={filters} />
      ))}
    </section>
  );
}

function PanelFooter(props: { counts: { total: number; collected: number } | null; clickMode: boolean; clickChord: string }): React.ReactElement {
  return (
    <div style={{ padding: '8px 10px', borderTop: `1px solid ${overlayColors.panelFooterDivider}`, fontSize: 12, color: overlayColors.panelMutedText }}>
      {formatPanelCounts(props.counts)}
      <div style={{ marginTop: 2 }}>{ko.panel.collectedBlockedFilter}</div>
      <div style={{ marginTop: 2 }}>{panelInputHint(props.clickMode, props.clickChord)}</div>
    </div>
  );
}

const btnStyle: React.CSSProperties = {
  padding: '5px 8px', borderRadius: 6, background: overlayColors.panelButtonBg, color: overlayColors.panelButtonText,
  border: `1px solid ${overlayColors.panelButtonBorder}`, fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap',
};

function CollapsedPanel(): React.ReactElement {
  return (
    <div
      style={{
        position: 'absolute', right: 0, top: '50%', transform: 'translateY(-50%)',
        width: 26, padding: '16px 4px', borderRadius: '6px 0 0 6px',
        background: overlayColors.panelCollapsedBg, border: `1px solid ${overlayColors.panelCollapsedBorder}`, borderRight: 'none',
        color: overlayColors.panelAccent, writingMode: 'vertical-rl', textAlign: 'center',
        fontFamily: 'system-ui', fontSize: 12, cursor: 'pointer',
      }}
      data-input-target="1"
      data-panel-root="1"
      data-press-action="panel:collapse"
      {...panelPressRoute('panel:collapse', { value: false })}
      title={ko.panel.expand}
    >{ko.panel.expand} ▸</div>
  );
}

function PanelTabs({ tab, onSelect }: { tab: Tab; onSelect: (tab: Tab) => void }): React.ReactElement {
  const tabs: Tab[] = ['markers', 'settings'];
  return (
    <div style={{ display: 'flex', gap: 6, padding: 10, borderBottom: `1px solid ${overlayColors.panelTabDivider}` }}>
      {tabs.map((name) => (
        <button
          key={name}
          data-input-target="1"
          data-press-action="panel:tab"
          data-tab={name}
          {...panelPressRoute('panel:tab', { tab: name })}
          style={{
            flex: 1, padding: '7px 0', borderRadius: 6, cursor: 'pointer',
            background: tab === name ? overlayColors.panelTabActiveBg : overlayColors.panelTabInactiveBg, border: '1px solid',
            borderColor: tab === name ? overlayColors.panelTabActiveBorder : 'transparent', color: tab === name ? overlayColors.panelTabActiveText : overlayColors.panelTabInactiveText,
          }}
        >{name === 'markers' ? ko.panel.markers : ko.panel.settings}</button>
      ))}
      <button
        data-input-target="1"
        data-press-action="panel:collapse"
        {...panelPressRoute('panel:collapse', { value: true })}
        style={{ width: 56, padding: 0, borderRadius: 6, cursor: 'pointer', background: overlayColors.panelTabInactiveBg, color: overlayColors.panelCollapseText, border: '1px solid transparent' }}
        title={ko.panel.collapse}
      >◂ {ko.panel.collapse}</button>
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
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      <div style={{ display: 'flex', gap: 6, padding: '8px 10px' }}>
        <button data-input-target="1" data-press-action="filters:set_all_on" {...panelPressRoute('filters:set_all_on')} style={btnStyle}>{ko.panel.allOn}</button>
        <button data-input-target="1" data-press-action="filters:set_all_off" {...panelPressRoute('filters:set_all_off')} style={btnStyle}>{ko.panel.allOff}</button>
      </div>
      <label data-input-target="1" style={{ padding: '2px 12px 8px', fontSize: 12, display: 'flex', alignItems: 'center', gap: 6 }}>
        <input
          type="checkbox"
          data-input-target="1"
          data-press-action="panel:hide_collected"
          checked={props.panel.hideCollected}
          {...panelPressRoute('panel:hide_collected', { value: !props.panel.hideCollected })}
        />
        {ko.panel.hideCollected}
      </label>
      <div style={{ flex: 1, overflowY: 'auto', padding: '0 10px 12px' }} data-input-target="1" data-panel-scroll="1">
        {props.groups.map((region) => <RegionSection key={region.key} region={region} panel={props.panel} filters={props.filters} />)}
        {props.groups.length === 0 && <div style={{ padding: 12, fontSize: 12, color: overlayColors.panelMutedText }}>지역별 마커 목록을 불러오는 중…</div>}
      </div>
      <PanelFooter counts={props.counts} clickMode={props.clickMode} clickChord={props.clickChord} />
    </div>
  );
}

export default function Panel(): React.ReactElement {
  const collapsed = useApp((s) => s.collapsed);
  const panelTab = useApp((s) => s.panelTab);
  const filters = useApp((s) => s.filters);
  const labels = useApp((s) => s.labels);
  const setPanelTab = useApp((s) => s.setPanelTab);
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
    <div style={{
      position: 'absolute', right: 0, top: 0, bottom: 0, width: 340,
      background: overlayColors.panelBg, borderLeft: `1px solid ${overlayColors.panelBorderLeft}`,
      display: 'flex', flexDirection: 'column',
      fontFamily: 'system-ui, -apple-system, sans-serif', color: overlayColors.panelText,
    }} data-panel-root="1">
      <PanelTabs tab={tab} onSelect={setPanelTab} />
      {actionError && (
        <div role="alert" data-panel-error="1" style={{ padding: '6px 10px', fontSize: 11, color: overlayColors.panelErrorText }}>
          {actionError}
        </div>
      )}
      {tab === 'markers' && (
        <MarkersTab groups={groups} filters={filters} panel={panel} counts={counts} clickMode={clickMode} clickChord={clickChord} />
      )}
      {tab === 'settings' && <SettingsSection panel={panel} onUpdate={updatePanelSettings} sync={sync} />}
      {/* 하단: 패널 위치는 게임 콘텐츠에 맞춤 */}
      <div style={{ height: 6 }} />
    </div>
  );
}

function SettingsSection(props: {
  panel: Pick<OverlayPanelState, 'opacity' | 'markerSize' | 'hideCollected'>;
  onUpdate: (p: PanelPatch) => void;
  sync: { state: string; account: string | null; account_known: boolean; last_error: string | null };
}): React.ReactElement {
  return (
    <div style={{ flex: 1, overflowY: 'auto', padding: '10px 12px', minHeight: 0 }}>
      <SectionTitle>{ko.panel.markerSize} / {ko.panel.markerOpacity}</SectionTitle>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 10 }}>
        <input data-input-target="1" data-panel-slider="markerSize" type="range" min={0.6} max={2} step={0.1} value={props.panel.markerSize}
          onChange={(e) => props.onUpdate({ markerSize: Number(e.target.value) })} />
        <input data-input-target="1" data-panel-slider="opacity" type="range" min={0.3} max={1} step={0.05} value={props.panel.opacity}
          onChange={(e) => props.onUpdate({ opacity: Number(e.target.value) })} />
      </div>

      <SectionTitle>설정 창</SectionTitle>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
        <button data-input-target="1" data-press-action="app:open_settings" {...settingsPressRoute('app:open_settings')} style={btnStyle}>
          {ko.panel.openSettings}
        </button>
      </div>
      <div style={{ fontSize: 12, lineHeight: 1.55, color: overlayColors.panelMutedText }}>
        검색·단축키 지정·가져오기·창 선택 등 키보드 포커스가 필요한 조작은 설정 창에서 한다.
      </div>

      <SectionTitle>{ko.settings.sync}</SectionTitle>
      <div style={{ fontSize: 12, lineHeight: 1.55 }}>
        상태: {props.sync.state}
        {props.sync.last_error && <div style={{ color: overlayColors.panelErrorText }}>{props.sync.last_error}</div>}
      </div>
    </div>
  );
}

function SectionTitle(props: { children: React.ReactNode }): React.ReactElement {
  return <div style={{
    fontSize: 11, letterSpacing: 0.4, textTransform: 'uppercase', color: overlayColors.panelAccent,
    margin: '10px 0 6px', borderBottom: `1px solid ${overlayColors.panelSectionDividerLine}`, paddingBottom: 4,
  }}>{props.children}</div>;
}
