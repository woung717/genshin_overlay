import React, { useState } from 'react';
import { bridge } from '../bridge';
import { useApp, type LabelMeta } from '../store';
import { ko } from '../i18n.ko';
import { regionGroups, type RegionGroup } from '../overlay/panelFilter';
import { regionLabelEnabled } from '../../electron/map/region-filters';
import { markerIconPath } from '../overlay/iconAssets';
import { invokeFailureMessage } from './model/controlActions';
import { Icon } from '../ui/Icon';

/** 지역별 마커 종류 필터: 오버레이 패널과 같은 지역→종류→마커 트리와 지역별 저장값을 쓴다. */
async function applyRegionToggle(
  mapId: number,
  areaId: number,
  labelIds: number[],
  enabled: boolean,
  onError: (message: string) => void,
): Promise<void> {
  const failure = await invokeFailureMessage(
    bridge.invoke,
    'filters:region',
    { map_id: mapId, area_id: areaId, label_ids: labelIds, enabled },
    '필터 변경 실패',
  );
  if (failure) onError(failure);
}

interface VisibleCategory {
  category: RegionGroup['categories'][number];
  items: LabelMeta[];
}

interface VisibleGroup {
  group: RegionGroup;
  categories: VisibleCategory[];
}

function regionState(
  filters: Record<string, boolean>,
  regionFilters: Record<string, boolean>,
  group: RegionGroup,
  labelIds: number[],
): { checked: boolean; indeterminate: boolean; enabledCount: number } {
  const flags = labelIds.map((labelId) => regionLabelEnabled(
    filters,
    regionFilters,
    { map_id: group.map_id, area_id: group.area_id, label_id: labelId },
  ));
  const enabledCount = flags.filter(Boolean).length;
  return {
    checked: flags.length > 0 && enabledCount === flags.length,
    indeterminate: enabledCount > 0 && enabledCount < flags.length,
    enabledCount,
  };
}

function visibleRegionGroups(groups: RegionGroup[], query: string): VisibleGroup[] {
  return groups.flatMap((group) => {
    const regionMatches = query !== '' && group.name.toLowerCase().includes(query);
    const categories = group.categories.flatMap((category) => {
      const categoryMatches = query === '' || regionMatches || category.label.name.toLowerCase().includes(query);
      const items = categoryMatches
        ? category.items
        : category.items.filter((item) => item.name.toLowerCase().includes(query));
      return items.length > 0 ? [{ category, items }] : [];
    });
    return categories.length > 0 ? [{ group, categories }] : [];
  });
}

function TreeCheckbox({ checked, indeterminate, label, onChange }: {
  checked: boolean;
  indeterminate: boolean;
  label: string;
  onChange: (enabled: boolean) => void;
}): React.ReactElement {
  return (
    <input
      type="checkbox"
      className="tree-check"
      checked={checked}
      aria-label={label}
      ref={(el) => { if (el) el.indeterminate = indeterminate; }}
      onChange={(e) => onChange(e.target.checked)}
    />
  );
}

function MarkerItemRow({ label, enabled, onToggle }: {
  label: LabelMeta;
  enabled: boolean;
  onToggle: (enabled: boolean) => void;
}): React.ReactElement {
  const icon = markerIconPath(label.label_id);
  return (
    <li className="label-row">
      <label className="label-check">
        <input type="checkbox" checked={enabled} onChange={(e) => onToggle(e.target.checked)} />
        <span className="label-icon">
          {icon
            ? <img src={icon} alt="" width={20} height={20} loading="lazy" draggable={false} />
            : <span className="label-initial">{label.name.slice(0, 1)}</span>}
        </span>
        <span className="label-name">{label.name}</span>
      </label>
    </li>
  );
}

export default function LabelSearchSection(): React.ReactElement {
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  // 기본 표시: 국가(지역)는 펼치고, 그 아래 항목 그룹(카테고리)까지만 보이게 하고
  // 개별 마커 목록은 접어 둔다. 검색 중에는 일치하는 항목까지 펼친다.
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const labels = useApp((s) => s.labels);
  const filters = useApp((s) => s.filters);
  const panel = useApp((s) => s.panel);
  const regionFilters = panel?.regionFilters ?? {};

  const q = query.trim().toLowerCase();
  const groups = regionGroups(labels);
  const visible = visibleRegionGroups(groups, q);

  const toggle = (mapId: number, areaId: number, labelIds: number[], enabled: boolean): void => {
    setError('');
    void applyRegionToggle(mapId, areaId, labelIds, enabled, setError);
  };

  const toggleRegion = (key: string): void => {
    setExpanded((prev) => ({ ...prev, [key]: !(prev[key] ?? true) }));
  };

  const toggleCategory = (key: string): void => {
    setExpanded((prev) => ({ ...prev, [key]: !(prev[key] ?? false) }));
  };

  return (
    <section className="card filter-card">
      <div className="search-box">
        <Icon name="search" size={15} className="search-box-icon" />
        <input
          className="input search-input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={ko.settings.searchPlaceholder}
          aria-label="마커 종류 검색"
        />
      </div>
      {error && <div role="alert" data-label-search-error="1" className="status-line status-error">{error}</div>}
      {labels.length === 0 && <div className="empty">마커 종류를 불러오는 중…</div>}
      {labels.length > 0 && groups.length === 0 && (
        <div className="empty">지역별 마커 정보를 불러오는 중…</div>
      )}
      {visible.length > 0 && (
        <div className="label-regions">
          {visible.map(({ group, categories }) => {
            const allItems = group.categories.flatMap((category) => category.items);
            const allIds = allItems.map((item) => item.label_id);
            const state = regionState(filters, regionFilters, group, allIds);
            const regionKey = `region:${group.key}`;
            const regionOpen = q !== '' || expanded[regionKey] !== false;
            return (
              <section key={group.key} className="region-block" aria-label={`${group.name} 지역`}>
                <div className="region-head">
                  <TreeCheckbox
                    checked={state.checked}
                    indeterminate={state.indeterminate}
                    label={`${group.name} 전체 표시`}
                    onChange={(enabled) => toggle(group.map_id, group.area_id, allIds, enabled)}
                  />
                  <button
                    type="button"
                    className="tree-toggle tree-toggle-region"
                    aria-expanded={regionOpen}
                    onClick={() => toggleRegion(regionKey)}
                  >
                    <Icon name={regionOpen ? 'chevronDown' : 'chevronRight'} size={14} />
                    <span>{group.name}</span>
                  </button>
                  <span className="tree-count">{state.enabledCount}/{allItems.length}</span>
                </div>
                {regionOpen && (
                  <div className="region-body">
                    {categories.map(({ category, items }) => {
                      const categoryIds = category.items.map((item) => item.label_id);
                      const categoryState = regionState(filters, regionFilters, group, categoryIds);
                      const categoryKey = `category:${group.key}:${category.label.label_id}`;
                      const categoryOpen = q !== '' || expanded[categoryKey] === true;
                      return (
                        <div key={category.label.label_id} className="category-block">
                          <div className="category-head">
                            <TreeCheckbox
                              checked={categoryState.checked}
                              indeterminate={categoryState.indeterminate}
                              label={`${group.name} ${category.label.name} 표시`}
                              onChange={(enabled) => toggle(group.map_id, group.area_id, categoryIds, enabled)}
                            />
                            <button
                              type="button"
                              className="tree-toggle tree-toggle-category"
                              aria-expanded={categoryOpen}
                              onClick={() => toggleCategory(categoryKey)}
                            >
                              <Icon name={categoryOpen ? 'chevronDown' : 'chevronRight'} size={14} />
                              <span>{category.label.name}</span>
                            </button>
                            <span className="tree-count">{categoryState.enabledCount}/{category.items.length}</span>
                          </div>
                          {categoryOpen && (
                            <ul className="label-list">
                              {items.map((label) => {
                                const enabled = regionLabelEnabled(
                                  filters,
                                  regionFilters,
                                  { map_id: group.map_id, area_id: group.area_id, label_id: label.label_id },
                                );
                                return (
                                  <MarkerItemRow
                                    key={label.label_id}
                                    label={label}
                                    enabled={enabled}
                                    onToggle={(next) => toggle(group.map_id, group.area_id, [label.label_id], next)}
                                  />
                                );
                              })}
                            </ul>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}
      {q !== '' && labels.length > 0 && visible.length === 0 && (
        <div className="empty">찾는 이름이 없습니다. 다른 이름으로 검색해야 합니다.</div>
      )}
    </section>
  );
}
