import React, { useState } from 'react';
import { bridge } from '../bridge';
import { useApp } from '../store';
import { ko } from '../i18n.ko';
import { childrenOf, parentChecked } from '../overlay/panelFilter';
import { colors, sectionStyle } from './model/theme';
import { invokeFailureMessage } from './model/controlActions';

/** 마커 종류 필터 표시: store의 권위값(시작 snapshot + filters:set 이벤트)으로 상시 일치한다.
 *  부모 카테고리는 overlay와 동일한 파생 표시(부모 AND 모든 자식 켜짐)를 쓴다. */
async function applyFilterToggle(
  labelId: number,
  enabled: boolean,
  onError: (message: string) => void,
): Promise<void> {
  const failure = await invokeFailureMessage(
    bridge.invoke, 'filters:set', { label_id: labelId, enabled }, '필터 변경 실패',
  );
  if (failure) onError(failure);
}

export default function LabelSearchSection(): React.ReactElement {
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const labels = useApp((s) => s.labels);
  const filters = useApp((s) => s.filters);

  const rows: Array<{ label: (typeof labels)[number]; children: number[]; hasChildren: boolean }> = [];
  for (const l of labels) {
    if (l.parent_id) continue;
    const kids = childrenOf(labels, l.label_id);
    rows.push({ label: l, children: kids, hasChildren: kids.length > 0 });
    for (const cid of kids) {
      const child = labels.find((x) => x.label_id === cid);
      if (child) rows.push({ label: child, children: [], hasChildren: false });
    }
  }
  const q = query.trim().toLowerCase();
  const visible = rows.filter((r) => !q || r.label.name.toLowerCase().includes(q));

  const toggle = (labelId: number, enabled: boolean): void => {
    setError('');
    void applyFilterToggle(labelId, enabled, setError);
    // 부모 전파 결과를 권위값으로 재확인(storeSync 구독으로도 즉시 반영된다).
  };

  return (
    <div style={sectionStyle}>
      <input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={ko.settings.searchPlaceholder}
        style={{ width: 300, padding: 6, borderRadius: 6, border: `1px solid ${colors.borderInput}`, background: colors.surface, color: colors.text }}
      />
      {error && <div role="alert" data-label-search-error="1" style={{ fontSize: 12, color: colors.danger, marginTop: 6 }}>{error}</div>}
      {labels.length === 0 && <div style={{ fontSize: 12, color: colors.textMuted, marginTop: 6 }}>마커 종류를 불러오는 중…</div>}
      <ul style={{ fontSize: 12, maxHeight: 220, overflowY: 'auto', marginTop: 8 }}>
        {visible.map(({ label, children, hasChildren }) => {
          const enabled = hasChildren
            ? parentChecked(filters, label.label_id, children)
            : (filters[String(label.label_id)] ?? true);
          return (
            <li key={label.label_id} style={{ marginLeft: hasChildren ? 0 : 14, listStyle: 'none' }}>
              <label style={{ display: 'flex', gap: 6, alignItems: 'center', padding: '2px 0' }}>
                <input type="checkbox" checked={enabled} onChange={(e) => toggle(label.label_id, e.target.checked)} />
                {label.name}
              </label>
            </li>
          );
        })}
      </ul>
      {visible.length === 0 && query.trim() !== '' && <div style={{ fontSize: 12, color: colors.textMuted }}>찾는 이름이 없어요. 다른 이름으로 검색해 보세요.</div>}
    </div>
  );
}
