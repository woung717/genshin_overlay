import { describe,it,expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync,readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../../electron/data/db';
import { Persist } from '../../electron/data/persist/persist';
import { importProfile } from '../../electron/data/persist/progress';
import { HoYoSync } from '../../electron/hoyolab/hoyolab';
import { isShortcutSettings } from '../../electron/data/persist/persist-base';

const fresh = () => { const dir=mkdtempSync(path.join(os.tmpdir(),'genshin-overlay-profile-')); const db=openDb(dir,'test');return {dir,db,p:new Persist(db)}; };
const marker = {map_id:2,point_id:1,label_id:13,area_id:1,x:1,y:1,floor_id:null,group_id:null};

describe('profiles and portable backups',()=>{
  it('isolates state, filters, baseline and queue while sharing marker cache and shortcuts',()=>{
    const {db,p}=fresh(); const b=p.createProfile('B');
    p.upsertMarkers([marker]); p.applyCollected(2,[{point_id:1,collected:true}]);
    p.applyFavorites(2,[{point_id:1,favorite:true,note:'메모'}]);p.setLabelFilter(13,false);
    p.setSetting('panel',{opacity:0.7,markerSize:1.4,hideCollected:true}); p.setSetting('shortcuts.global',{toggle:'X'});
    db.prepare("UPDATE profiles SET kind='sync',account_id='a' WHERE id=?").run(p.profileId);
    p.enqueue('a',2,[{point_id:1,action:'mark'}]);p.putRemoteSnapshot(2,'a',[1],true);
    expect(b.getCollected(2).size).toBe(0);expect(b.getFavorites(2).size).toBe(0);expect(b.getLabelFilters().size).toBe(0);
    expect(b.pendingOps('a')).toHaveLength(0);expect(b.remoteSnapshotPoints(2,'a').size).toBe(0);
    expect(b.getSettingValidated('panel', null, (value): value is null => value === null)).toBeNull();expect(b.markerById(2,1)).not.toBeNull();expect(b.getSettingValidated('shortcuts.global', null, (value): value is { toggle?: string; quit?: string } | null => value === null || isShortcutSettings(value))).toEqual({toggle:'X'});
    expect(p.getCollectedCounts(2,13)).toEqual({total:1,collected:1});expect(b.getCollectedCounts(2)).toEqual({total:1,collected:0});
    p.activateProfile(b.profileId); const capturedA=p;capturedA.applyCollected(2,[{point_id:2,collected:true}]);
    expect(b.getCollected(2).has(2)).toBe(false); // immutable context survives async active-profile changes
    db.close();
  });
  it('renames a profile by id without changing the active profile',()=>{
    const {db,p}=fresh(); const b=p.createProfile('B');
    p.renameProfile('A 이름', p.profileId);
    p.renameProfile('B 이름', b.profileId);
    expect(p.profile().name).toBe('A 이름');
    expect(b.profile().name).toBe('B 이름');
    expect(()=>p.renameProfile('X','missing-profile')).toThrow('프로필을 찾을 수 없습니다');
    expect(()=>p.renameProfile('X','legacy-quarantine')).toThrow('이름을 바꿀 수 없는 프로필');
    db.close();
  });
  it('deletes an inactive profile with its scoped state and refuses active or protected profiles',()=>{
    const {db,p}=fresh(); const b=p.createProfile('B');
    db.prepare("UPDATE profiles SET kind='sync',account_id='b-account' WHERE id=?").run(b.profileId);
    p.applyCollected(2,[{point_id:1,collected:true}]);
    b.applyCollected(2,[{point_id:2,collected:true}]);b.applyFavorites(2,[{point_id:2,favorite:true,note:'메모'}]);
    b.setLabelFilter(13,false);b.setSetting('panel',{opacity:0.7,markerSize:1.4,hideCollected:true});
    b.enqueue('b-account',2,[{point_id:2,action:'mark'}]);b.putRemoteSnapshot(2,'b-account',[2],true);
    expect(()=>p.deleteProfile(p.profileId)).toThrow('사용 중인 프로필');
    expect(()=>p.deleteProfile('legacy-quarantine')).toThrow('삭제할 수 없는 프로필');
    expect(()=>p.deleteProfile('missing-profile')).toThrow('프로필을 찾을 수 없습니다');
    p.deleteProfile(b.profileId);
    expect(p.profiles().map((row)=>row.id)).toEqual([p.profileId]);
    for (const table of ['label_filters','collected_states','favorite_states','undo_log','sync_queue','remote_snapshot','profile_settings']) {
      const row=db.prepare(`SELECT COUNT(*) c FROM ${table} WHERE profile_id=?`).get(b.profileId) as {c:number};
      expect(row.c).toBe(0);
    }
    expect(p.getCollected(2).has(1)).toBe(true);
    db.close();
  });
  it('does not enqueue writes or baselines for a local or different-account profile',()=>{
    const {db,p}=fresh();expect(p.enqueue('a',2,[{point_id:1,action:'mark'}])).toEqual([]);p.putRemoteSnapshot(2,'a',[1],true);expect(p.remoteSnapshotPoints(2,'a').size).toBe(0);
    db.prepare("UPDATE profiles SET kind='sync',account_id='a' WHERE id=?").run(p.profileId);
    expect(p.enqueue('b',2,[{point_id:1,action:'mark'}])).toEqual([]);p.putRemoteSnapshot(2,'b',[1],true);expect(p.remoteSnapshotPoints(2,'b').size).toBe(0);
    expect(()=>db.prepare("INSERT INTO profiles VALUES ('duplicate','dup','sync','a',0)").run()).toThrow();db.close();
  });
  it('persists selected profile through reopen without overwriting newer cache from seed',()=>{
    const {db,dir,p}=fresh();const b=p.createProfile('B');p.activateProfile(b.profileId);
    p.upsertMarkers([{...marker,x:100,source:'browser'}]);p.upsertMarkers([{...marker,x:1,source:'bundled'}]);db.close();
    const reopened=openDb(dir,'test');const next=new Persist(reopened);expect(next.profileId).toBe(b.profileId);expect(next.markerById(2,1)?.x).toBe(100);reopened.close();
  });
  it('roundtrips false records, favorite notes and display settings into a NEW local profile',()=>{
    const {db,p}=fresh();p.applyCollected(2,[{point_id:1,collected:true},{point_id:2,collected:false}]);p.applyFavorites(7,[{point_id:3,favorite:true,note:'보물'}]);p.setLabelFilter(13,false);
    p.setSetting('panel',{opacity:0.7,markerSize:1.4,hideCollected:true});p.setSetting('panel.collapsed',true);
    const before=p.exportProfile();const b=importProfile(p,JSON.parse(JSON.stringify(before)));
    expect(b.profileId).not.toBe(p.profileId);expect(b.profile().kind).toBe('local');expect(b.profile().account_id).toBeNull();expect(b.exportProfile()).toEqual(before);
    expect(p.exportProfile()).toEqual(before);expect(p.profiles()).toHaveLength(2);db.close();
  });
  it('rejects a malformed late row atomically without creating any profile or overwriting state',()=>{
    const {db,p}=fresh();const doc=p.exportProfile();doc.collected=[{map_id:2,point_id:1,collected:true},{map_id:2,point_id:-1,collected:true}];
    expect(()=>importProfile(p,doc)).toThrow();expect(p.profiles()).toHaveLength(1);expect(p.getCollected(2).size).toBe(0);
    expect(()=>importProfile(p,{...p.exportProfile(),version:99})).toThrow();db.close();
  });
  it('rolls state back when queue insert fails',()=>{
    const {db,p}=fresh();db.exec("CREATE TRIGGER fail_queue BEFORE INSERT ON sync_queue BEGIN SELECT RAISE(ABORT,'injected'); END");
    db.prepare("UPDATE profiles SET kind='sync',account_id='a' WHERE id=?").run(p.profileId);
    expect(()=>p.atomic(()=>{p.applyCollected(2,[{point_id:1,collected:true}]);p.enqueue('a',2,[{point_id:1,action:'mark'}]);})).toThrow('injected');
    expect(p.getCollected(2).size).toBe(0);db.close();
  });
  it('imports legacy records into a local profile and requires explicit map for bare lists',()=>{
    const {db,p}=fresh();expect(()=>importProfile(p,[{point_id:1,collected:true}])).toThrow();
    const b=importProfile(p,[{point_id:1,collected:false}],2);expect(b.exportProfile().collected).toEqual([{map_id:2,point_id:1,collected:false}]);
    const c=importProfile(p,{format:'genshin-overlay-progress',version:1,maps:{'7':{collected:[123]}}});expect(c.getCollected(7).has(123)).toBe(true);db.close();
  });
});

describe('safe migration',()=>{
  function legacy(){
    const dir=mkdtempSync(path.join(os.tmpdir(),'genshin-overlay-v1-'));const file=path.join(dir,'genshin-overlay.sqlite3');const db=new DatabaseSync(file);
    db.exec(`CREATE TABLE schema_meta(name TEXT PRIMARY KEY,value TEXT NOT NULL); INSERT INTO schema_meta VALUES('schema_version','1');
      CREATE TABLE collected_states(map_id INTEGER,point_id INTEGER,collected INTEGER,updated_at INTEGER,source TEXT,account_id TEXT,PRIMARY KEY(map_id,point_id));
      INSERT INTO collected_states VALUES(2,1,0,123,'local',NULL);
      CREATE TABLE favorite_states(map_id INTEGER,point_id INTEGER,favorite INTEGER,updated_at INTEGER,note TEXT,PRIMARY KEY(map_id,point_id));
      INSERT INTO favorite_states VALUES(2,2,1,123,'기존 메모');
      CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at INTEGER NOT NULL);
      INSERT INTO settings VALUES('panel','{"opacity":0.7,"markerSize":1.4,"hideCollected":true}',123);
      CREATE TABLE sync_queue(id INTEGER PRIMARY KEY AUTOINCREMENT,account_id TEXT NOT NULL,map_id INTEGER,point_id INTEGER,action TEXT,state TEXT,attempts INTEGER DEFAULT 0,last_error TEXT,created_at INTEGER,updated_at INTEGER,request_id TEXT);
      INSERT INTO sync_queue(account_id,map_id,point_id,action,state,created_at,updated_at) VALUES('old-account',2,1,'mark','pending',1,1);
    `);return {dir,db,file};
  }
  it('backs up a real v1 DB, migrates losslessly, quarantines queue and is idempotent',()=>{
    const {dir,db}=legacy();db.close();const migrated=openDb(dir,'test');const p=new Persist(migrated);
    expect(p.exportProfile().collected).toEqual([{map_id:2,point_id:1,collected:false}]);expect(p.exportProfile().favorites[0].note).toBe('기존 메모');
    expect(p.exportProfile().display.hideCollected).toBe(true);expect(p.pendingOps('old-account')).toHaveLength(0);
    expect(migrated.prepare("SELECT profile_id FROM sync_queue").get()).toEqual({profile_id:'legacy-quarantine'});
    const backups=readdirSync(dir).filter(f=>f.includes('.pre-v2-'));expect(backups).toHaveLength(1);
    const backup=new DatabaseSync(path.join(dir,backups[0]));expect(backup.prepare('SELECT value FROM schema_meta').get()).toEqual({value:'1'});backup.close();migrated.close();
    const again=openDb(dir,'test');expect(new Persist(again).exportProfile().favorites[0].note).toBe('기존 메모');expect(readdirSync(dir).filter(f=>f.includes('.pre-v2-'))).toHaveLength(1);again.close();
  });
  it('rejects future versions and rolls failed migration back without blanking legacy records',()=>{
    const {dir,db}=legacy();db.exec('CREATE TABLE legacy_collected_states(blocked INTEGER)');db.close();
    expect(()=>openDb(dir,'test')).toThrow();
    const check=new DatabaseSync(path.join(dir,'genshin-overlay.sqlite3'));
    expect(check.prepare('SELECT value FROM schema_meta').get()).toEqual({value:'1'});
    expect(check.prepare("SELECT name FROM sqlite_master WHERE name='profiles'").get()).toBeUndefined();
    expect(check.prepare('SELECT collected FROM collected_states').get()).toEqual({collected:0});
    check.exec('DROP TABLE legacy_collected_states');check.close();
    const opened=openDb(dir,'test');
    opened.exec("UPDATE schema_meta SET value='99'");opened.close();expect(()=>openDb(dir,'test')).toThrow('지원하지 않는 DB 버전');
    const raw=new DatabaseSync(path.join(dir,'genshin-overlay.sqlite3'));expect(raw.prepare('SELECT collected FROM collected_states').get()).toEqual({collected:0});raw.close();
  });
});

describe('sync context fence',()=>{
  it('rejects local profile writes and ignores delayed response after switching',async()=>{
    const {db,p}=fresh();
    const sync=new HoYoSync(p,db);
    const writeInputs: unknown[]=[];
    let queryCall=0;
    let resolveLate: ((value: unknown)=>void) | null=null;
    sync.setTransport({
      account: async () => ({ok:true,account:'a',account_name:null}),
      query: async (input) => {
        queryCall += 1;
        if (queryCall === 1) return {ok:true,markers:[],collected:[],complete:true,account:'a'};
        return await new Promise((resolve)=>{ resolveLate=resolve; }) as never;
      },
      write: async (input) => { writeInputs.push(input); return {ok:true,verified:true}; },
      focus: async () => ({ok:true}),
      labels: async () => ({ok:true,labels:[]}),
      labelsWrite: async () => ({ok:true}),
      detail: async () => ({ok:true}),
    });
    const request=sync.refreshRemote(2,null);await request;
    p.enqueue('a',2,[{point_id:1,action:'mark'}]);expect(await sync.flushPending()).toBe(0);expect(writeInputs).toHaveLength(0);
    const late=sync.refreshRemote(7,null);const b=p.createProfile('B');sync.setProfile(b);
    resolveLate!({ok:true,markers:[],collected:[1],complete:true,account:'other'});
    expect(await late).toBeNull();
    expect(sync.status.account).toBeNull();expect(b.remoteSnapshotPoints(7,'other').size).toBe(0);db.close();
  });
});
