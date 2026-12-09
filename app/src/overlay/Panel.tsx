// 오른쪽 접이식 패널. 상위 오버레이 레이어의 공통 불투명도(88%)를 따른다.
// - 마커 탭: 지역 → 종류 → 세부종류 접이식 체크 목록 + 전체 켜기/끄기 + 수집 완료 숨기기.
//   모든 조작은 마커 입력과 동등한 press 상관 경로(panel:input)로 처리한다:
//   설정한 조합키(기본 Shift) 동안만 실제 조작 대상이 입력을 받고, mac Control+좌클릭의 contextmenu도
//   물리 좌로 분류되어 동작한다(물리 우 press는 패널 액션을 수행하지 않는다).
// - 설정 탭: 마커 크기/투명도(즉시 반영·저장·재실행 복구)와 설정 창 열기.
//   검색·단축키 지정·가져오기처럼 키보드 포커스가 필요한 작업은 설정 창에서 한다.
// - 종류 표시 필터는 collected/favorite 기록을 변경하지 않는다(누적 카운트도 불변).
import React from 'react';
import { bridge } from '../bridge';
import { useApp } from '../store';
import { ko } from '../i18n.ko';
import { recordPress, pressOf, pressDragged } from './press';
import {regionGroups} from './panelFilter';
import {regionLabelEnabled} from '../../electron/region-filters';
import {markerIconPath} from './icon-assets';

type Tab = 'markers' | 'settings';

export default function Panel() {
  const collapsed = useApp((s) => s.collapsed);
  const panelTab = useApp((s) => s.panelTab);
  const filters = useApp((s) => s.filters);
  const labels = useApp((s) => s.labels);
  const setPanel = useApp((s) => s.setPanel);
  const panel = useApp((s) => s.panel);
  const sync = useApp((s) => s.sync);
  const counts = useApp((s) => s.counts);
  const clickChord = useApp((s) => s.clickChord);
  const clickMode = useApp((s) => s.clickMode);
  const groups=React.useMemo(()=>regionGroups(labels),[labels]);
  const tab: Tab = panelTab;

  // press 상관 경로 조작: click과 contextmenu(mac ctrl-좌클릭 변환 화면) 모두 동일 액션을
  // 하나의 press로 청구한다. 메인이 chord·물리 버튼을 검증해 1회 실행한다.
  // 드래그(mousedown→mouseup 이동)는 클릭으로 보내지 않는다.
  const pressRoute = (action: string, payload?: Record<string, unknown>) => ({
    onMouseDown: (e: React.MouseEvent) => recordPress(e.currentTarget as HTMLElement, e),
    onClick: (e: React.MouseEvent) => { e.preventDefault(); if (pressDragged(e.currentTarget as HTMLElement, e)) return; void bridge.invoke('panel:input', { action, domEvent: 'click', press: pressOf(e.currentTarget as HTMLElement), payload }); },
    onContextMenu: (e: React.MouseEvent) => { e.preventDefault(); if (pressDragged(e.currentTarget as HTMLElement, e)) return; void bridge.invoke('panel:input', { action, domEvent: 'contextmenu', press: pressOf(e.currentTarget as HTMLElement), payload }); },
  }) as React.HTMLAttributes<HTMLElement>;

  if (collapsed) {
    return (
      <div
        style={{
          position: 'absolute', right: 0, top: '50%', transform: 'translateY(-50%)',
          width: 26, padding: '16px 4px', borderRadius: '6px 0 0 6px',
          background: 'rgba(16,20,26,1)', border: '1px solid rgba(125,238,192,0.35)', borderRight: 'none',
          color: '#7deec0', writingMode: 'vertical-rl', textAlign: 'center',
          fontFamily: 'system-ui', fontSize: 12, cursor: 'pointer',
        }}
        data-input-target="1"
        data-panel-root="1"
        data-press-action="panel:collapse"
        {...pressRoute('panel:collapse', { value: false })}
        title={ko.panel.expand}
      >{ko.panel.expand} ▸</div>
    );
  }


  return (
    <div style={{
      position: 'absolute', right: 0, top: 0, bottom: 0, width: 340,
      background: '#12161c', borderLeft: '1px solid rgba(125,238,192,0.25)',
      display: 'flex', flexDirection: 'column',
      fontFamily: 'system-ui, -apple-system, sans-serif', color: '#e7f2ee',
    }} data-panel-root="1">
      <div style={{ display: 'flex', gap: 6, padding: 10, borderBottom: '1px solid rgba(255,255,255,0.08)' }}>
        {(['markers', 'settings'] as Tab[]).map((t) => (
          <button
            key={t}
            data-input-target="1"
            data-press-action="panel:tab"
            data-tab={t}
            {...pressRoute('panel:tab', { tab: t })}
            style={{
              flex: 1, padding: '7px 0', borderRadius: 6, cursor: 'pointer',
              background: tab === t ? '#1d3b31' : '#1a1f27', border: '1px solid',
              borderColor: tab === t ? '#7deec0' : 'transparent', color: tab === t ? '#f4fff9' : '#b9c8c1', inherit: undefined,
            } as React.CSSProperties}
          >{t === 'markers' ? ko.panel.markers : ko.panel.settings}</button>
        ))}
        <button
          data-input-target="1"
          data-press-action="panel:collapse"
          {...pressRoute('panel:collapse', { value: true })}
          style={{ width: 56, padding: 0, borderRadius: 6, cursor: 'pointer', background: '#1a1f27', color: '#8fa39b', border: '1px solid transparent' }}
          title={ko.panel.collapse}
        >◂ {ko.panel.collapse}</button>
      </div>

      {tab === 'markers' && (
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
          <div style={{ display: 'flex', gap: 6, padding: '8px 10px' }}>
            <button data-input-target="1" data-press-action="filters:set_all_on" {...pressRoute('filters:set_all_on')} style={btnStyle}>{ko.panel.allOn}</button>
            <button data-input-target="1" data-press-action="filters:set_all_off" {...pressRoute('filters:set_all_off')} style={btnStyle}>{ko.panel.allOff}</button>
          </div>
          <label data-input-target="1" style={{ padding: '2px 12px 8px', fontSize: 12, display: 'flex', alignItems: 'center', gap: 6 }}>
            <input
              type="checkbox"
              data-input-target="1"
              data-press-action="panel:hide_collected"
              checked={panel.hideCollected}
              {...pressRoute('panel:hide_collected', { value: !panel.hideCollected })}
            />
            {ko.panel.hideCollected}
          </label>
          <div style={{ flex: 1, overflowY: 'auto', padding: '0 10px 12px' }} data-input-target="1" data-panel-scroll="1">
            {groups.map(region=>{
              const expanded=panel.treeExpanded?.[region.key]??true;
              const allItems=region.categories.flatMap(c=>c.items);
              const enabled=(id:number)=>regionLabelEnabled(filters,panel.regionFilters??{},{...region,label_id:id});
              const route=(ids:number[])=>pressRoute('filters:region',{map_id:region.map_id,area_id:region.area_id,label_ids:ids,enabled:!ids.every(enabled)});
              const check=(ids:number[],role:string)=><input type="checkbox" data-input-target="1" data-press-action="filters:region" data-role={role} data-region={region.key} checked={ids.every(enabled)} ref={el=>{if(el)el.indeterminate=ids.some(enabled)&&!ids.every(enabled);}} aria-label={`${region.name} ${role==='region'?'전체':role} 표시`} {...route(ids)}/>;
              const disclosure=(key:string,name:string,open:boolean)=><button data-input-target="1" data-press-action="panel:tree" data-tree-key={key} aria-expanded={open} {...pressRoute('panel:tree',{key,value:!open})} style={{flex:1,textAlign:'left',border:0,background:'transparent',color:'inherit',padding:'8px 4px',cursor:'pointer',fontSize:13}}>{open?'▾':'▸'} {name}</button>;
              return <section key={region.key} data-region-group={region.key} style={{borderBottom:'1px solid #ffffff18',paddingBottom:4}}>
                <div style={{display:'flex',alignItems:'center',gap:6,color:'#7deec0'}}>
                  {check(allItems.map(l=>l.label_id),'region')}{disclosure(region.key,region.name,expanded)}
                  <span style={{fontSize:11,color:'#93a49d'}}>{allItems.filter(l=>enabled(l.label_id)).length}/{allItems.length}</span>
                </div>
                {expanded&&region.categories.map(category=>{
                  const key=`${region.key}:${category.label.label_id}`;
                  const open=panel.treeExpanded?.[key]??false;
                  return <div key={key} style={{marginLeft:12}}>
                    <div style={{display:'flex',alignItems:'center',gap:6}}>
                      {check(category.items.map(l=>l.label_id),category.label.name)}{disclosure(key,category.label.name,open)}
                    </div>
                    {open&&category.items.map(label=><label key={label.label_id} style={{display:'flex',alignItems:'center',gap:8,padding:'6px',marginLeft:16,fontSize:12,borderRadius:5,background:enabled(label.label_id)?'rgba(125,238,192,0.08)':'transparent'}}>
                      <input type="checkbox" data-input-target="1" data-press-action="filters:region" data-role="child" data-region={region.key} data-label-id={label.label_id} checked={enabled(label.label_id)} {...route([label.label_id])}/>
                      <span style={{display:'inline-flex',width:20,height:20,alignItems:'center',justifyContent:'center',flex:'none'}}>
                        {markerIconPath(label.label_id)?<img src={markerIconPath(label.label_id)} alt="" width={20} height={20} loading="lazy" draggable={false} style={{objectFit:'contain'}}/>:label.name.slice(0,1)}
                      </span><span>{label.name}</span>
                    </label>)}
                  </div>;
                })}
              </section>;
            })}
            {groups.length===0&&<div style={{padding:12,fontSize:12,color:'#93a49d'}}>지역별 마커 목록을 불러오는 중…</div>}

          </div>
          <div style={{ padding: '8px 10px', borderTop: '1px solid rgba(255,255,255,0.08)', fontSize: 12, color: '#93a49d' }}>
            {counts ? (ko.panel.counts as string).replace('{collected}', String(counts.collected)).replace('{total}', String(counts.total)) : ''}
            <div style={{ marginTop: 2 }}>{ko.panel.collectedBlockedFilter}</div>
            <div style={{ marginTop: 2 }}>{clickMode ? ko.panel.clickModeHint : ko.panel.inputHint.replace('{chord}', clickChord)}</div>
          </div>
        </div>
      )}

      {tab === 'settings' && <SettingsSection panel={panel} onUpdate={onUpdatePanel} sync={sync} />}

      {/* 하단: 패널 위치는 게임 콘텐츠에 맞춤 */}
      <div style={{ height: 6 }} />
    </div>
  );

  function onUpdatePanel(patch: Partial<{ opacity: number; markerSize: number; hideCollected: boolean }>): void {
    const next = { ...useApp.getState().panel, ...patch };
    setPanel(next);
    // 슬라이더는 연속 조작이라 press claim이 아니라 sizes/opacity 채널로 즉시 반영·저장된다.
    void bridge.invoke('panel:settings', next);
  }
}

const btnStyle: React.CSSProperties = {
  padding: '5px 8px', borderRadius: 6, background: '#1d3b31', color: '#e7f2ee',
  border: '1px solid rgba(125,238,192,0.4)', fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap',
};

function SettingsSection(props: {
  panel: { opacity: number; markerSize: number; hideCollected: boolean };
  onUpdate: (p: Partial<{ opacity: number; markerSize: number; hideCollected: boolean }>) => void;
  sync: { state: string; account: string | null; account_known: boolean; last_error: string | null };
}): React.ReactElement {
  const pressRoute = (action: string, payload?: Record<string, unknown>) => ({
    onMouseDown: (e: React.MouseEvent) => recordPress(e.currentTarget as HTMLElement),
    onClick: (e: React.MouseEvent) => { e.preventDefault(); void bridge.invoke('panel:input', { action, domEvent: 'click', press: pressOf(e.currentTarget as HTMLElement), payload }); },
    onContextMenu: (e: React.MouseEvent) => { e.preventDefault(); void bridge.invoke('panel:input', { action, domEvent: 'contextmenu', press: pressOf(e.currentTarget as HTMLElement), payload }); },
  }) as React.HTMLAttributes<HTMLElement>;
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
        <button data-input-target="1" data-press-action="app:open_settings" {...pressRoute('app:open_settings')} style={btnStyle}>
          {ko.panel.openSettings}
        </button>
      </div>
      <div style={{ fontSize: 12, lineHeight: 1.55, color: '#93a49d' }}>
        검색·단축키 지정·가져오기·창 선택 등 키보드 포커스가 필요한 조작은 설정 창에서 한다.
      </div>

      <SectionTitle>{ko.settings.sync}</SectionTitle>
      <div style={{ fontSize: 12, lineHeight: 1.55 }}>
        상태: {props.sync.state}
        {props.sync.last_error && <div style={{ color: '#ffcf9a' }}>{props.sync.last_error}</div>}
      </div>
    </div>
  );
}

function SectionTitle(props: { children: React.ReactNode }): React.ReactElement {
  return <div style={{
    fontSize: 11, letterSpacing: 0.4, textTransform: 'uppercase', color: '#7deec0',
    margin: '10px 0 6px', borderBottom: '1px solid rgba(125,238,192,0.2)', paddingBottom: 4,
  }}>{props.children}</div>;
}
