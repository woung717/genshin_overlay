import {it,expect} from 'vitest';
import {regionLabelEnabled,setRegionLabels} from '../../electron/map/region-filters';
import {regionGroups} from '../../src/overlay/panelFilter';
import {sanitizePanelActionPayload} from '../../electron/support/panel-schema';
import {openDb} from '../../electron/data/db';
import {Persist} from '../../electron/data/persist/persist';
import {importProfile,parseProgress} from '../../electron/data/persist/progress';
import {mkdtempSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

it('same marker type can be hidden in one region without affecting another region or map',()=>{
 const settings=setRegionLabels({},2,1,[13,14],false);
 expect(regionLabelEnabled({},settings,{map_id:2,area_id:1,label_id:13})).toBe(false);
 expect(regionLabelEnabled({},settings,{map_id:2,area_id:2,label_id:13})).toBe(true);
 expect(regionLabelEnabled({},settings,{map_id:7,area_id:1,label_id:13})).toBe(true);
 expect(regionLabelEnabled({},settings,{map_id:2,area_id:1,label_id:15})).toBe(true);
 expect(regionLabelEnabled({'13':false},setRegionLabels(settings,2,1,[13],true),{map_id:2,area_id:1,label_id:13})).toBe(true);
});
it('region tree uses actual area membership, including parent markers and unknown areas',()=>{
 const a={map_id:2,area_id:1,name:'몬드'},b={map_id:2,area_id:2,name:'리월'};
 const groups=regionGroups([
  {label_id:10,parent_id:0,name:'상자',regions:[a]},
  {label_id:13,parent_id:10,name:'일반 상자',regions:[a,b]},
  {label_id:14,parent_id:10,name:'정교한 상자',regions:[b]},
  {label_id:99,parent_id:0,name:'기타',regions:[{map_id:7,area_id:0,name:'기타 지역'}]},
 ]);
 expect(groups.map(g=>g.key)).toEqual(['2:1','2:2','7:0']);
 expect(groups[0].categories[0].items.map(i=>i.label_id)).toEqual([10,13]);
 expect(groups[1].categories[0].items.map(i=>i.label_id)).toEqual([13,14]);
 expect(groups[2].categories[0].items[0].label_id).toBe(99);
});
it('regional settings persist independently per profile and retain ordinary panel settings',()=>{
 const dir=mkdtempSync(path.join(os.tmpdir(),'genshin-overlay-regions-'));let db=openDb(dir,'test');let p=new Persist(db);
 const id=p.profileId;const other=p.createProfile('다른 프로필');
 const panel={opacity:.8,markerSize:1,hideCollected:false,regionFilters:{'2:1:13':false},treeExpanded:{'2:1':false}};
 const panelGuard=(value:unknown): value is typeof panel | null => value === null || (typeof value === 'object' && value !== null && !Array.isArray(value));
 p.setSetting('panel',panel);expect(other.getSettingValidated('panel',null,panelGuard)).toBeNull();
 db.close();db=openDb(dir,'test');p=new Persist(db,id);
 expect(p.getSettingValidated('panel',null,panelGuard)).toEqual(panel);
 const backup=p.exportProfile();const imported=importProfile(p,backup);
 expect(imported.getSettingValidated('panel',null,panelGuard)).toEqual(panel);
 expect(()=>parseProgress({...backup,display:{...backup.display,regionFilters:{invalid:false}}})).toThrow('지역 표시 설정 오류');
 db.close();
});
it('validates scoped filter and collapse actions before any mutation',()=>{
 expect(sanitizePanelActionPayload('filters:region',{map_id:2,area_id:0,label_ids:[13,13],enabled:false})).toEqual({ok:true,action:'filters:region',value:{map_id:2,area_id:0,label_ids:[13],enabled:false}});
 for(const patch of [{map_id:NaN},{area_id:-1},{label_ids:[]},{label_ids:['13']},{enabled:'yes'}])expect(sanitizePanelActionPayload('filters:region',{map_id:2,area_id:1,label_ids:[13],enabled:true,...patch}).ok).toBe(false);
 expect(sanitizePanelActionPayload('panel:tree',{key:'2:1:13',value:false}).ok).toBe(true);
 expect(sanitizePanelActionPayload('panel:tree',{key:'__proto__',value:false}).ok).toBe(false);
});
