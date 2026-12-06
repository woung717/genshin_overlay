// Synthetic app DOM/IPC tests only. Never reads a real window or captures the screen.
import type { BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { Persist } from './persist';

type Context = { control: BrowserWindow; overlay: BrowserWindow; owner:()=>Persist; lookup:(id:string)=>Persist; dir:string; restore:boolean; finish:(code:number)=>void };
export async function runProfileSelftest(c:Context):Promise<void> {
  const checks:Array<{name:string;pass:boolean}>=[];
  const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));
  const invoke=(channel:string,payload?:unknown)=>c.control.webContents.executeJavaScript(`window.genshinOverlay.invoke(${JSON.stringify(channel)},${JSON.stringify(payload) ?? 'undefined'})`,true);
  const check=(name:string,pass:boolean)=>{ checks.push({name,pass}); if (!pass) throw new Error(name); };
  const expectedFile=path.join(c.dir,'profile-expected.json');
  try {
    for(let i=0;i<120;i++){
      const ready=await c.overlay.webContents.executeJavaScript('Boolean(window.__genshinOverlayProbe?.().screenMarkerCount)',true).catch(()=>false);
      if(ready)break;await sleep(250);
    }
    check('fixture renderer produces visible markers',Boolean(await c.overlay.webContents.executeJavaScript('window.__genshinOverlayProbe?.().screenMarkerCount',true)));
    if(c.restore){
      const expected=JSON.parse(fs.readFileSync(expectedFile,'utf8'));
      check('selected profile survives full restart',c.owner().profileId===expected.b);
      check('A records survive restart',JSON.stringify(c.lookup(expected.a).exportProfile())===JSON.stringify(expected.aDoc));
      check('B records survive restart',JSON.stringify(c.lookup(expected.b).exportProfile())===JSON.stringify(expected.bDoc));
      await sleep(200);
      check('renderer restores B settings',await c.overlay.webContents.executeJavaScript(`window.__genshinOverlayProbe?.().profileId === ${JSON.stringify(expected.b)} && window.__genshinOverlayProbe?.().markerSize === 1.7`,true));
    }else{
      const a=c.owner().profileId;
      const markers=await invoke('markers:current');const target=markers[0];check('marker available',!!target);
      await invoke('collected:set',{map_id:target.map_id,point_id:target.point_id,collected:true});
      await sleep(100);
      check('collected count updates in actual renderer',await c.overlay.webContents.executeJavaScript('window.__genshinOverlayProbe?.().collectedCount === 1',true));
      await invoke('favorites:set',{map_id:target.map_id,point_id:target.point_id,favorite:true});
      await invoke('filters:set',{label_id:target.label_id,enabled:false});
      await invoke('panel:settings',{opacity:0.7,markerSize:1.4,hideCollected:true});
      const aDoc=c.owner().exportProfile();
      const exported=await invoke('export:progress');
      check('export IPC includes favorites and display',JSON.parse(exported.json).favorites.some((r:any)=>r.point_id===target.point_id) && JSON.parse(exported.json).display.hideCollected);
      await invoke('profiles:create',{name:'B 통합 테스트'});const b=c.owner().profileId;
      check('profile switch isolates collected',!c.owner().getCollected(target.map_id).has(target.point_id));
      check('profile switch isolates favorites and filters',c.owner().getFavorites(target.map_id).size===0 && c.owner().getLabelFilters().size===0);
      await invoke('panel:settings',{opacity:0.8,markerSize:1.7,hideCollected:false});
      await sleep(350);
      check('actual overlay store reflects B',await c.overlay.webContents.executeJavaScript(`window.__genshinOverlayProbe?.().profileId === ${JSON.stringify(b)} && window.__genshinOverlayProbe?.().markerSize === 1.7`,true));
      check('actual control select reflects B',await c.control.webContents.executeJavaScript(`document.querySelector('[aria-label="현재 프로필"]').value === ${JSON.stringify(b)}`,true));
      const imported=await invoke('import:progress',{json:exported.json});
      check('import creates new local-only profile',imported.ok && imported.profile_id!==a && imported.profile_id!==b && c.lookup(imported.profile_id).profile().kind==='local');
      check('import preserves original A and active B',JSON.stringify(c.lookup(a).exportProfile())===JSON.stringify(aDoc) && c.owner().profileId===b);
      check('new profile restores exported state',JSON.stringify(c.lookup(imported.profile_id).exportProfile())===JSON.stringify(aDoc));
      await invoke('profiles:switch',{id:a});check('switch back restores A',JSON.stringify(c.owner().exportProfile())===JSON.stringify(aDoc));
      await invoke('undo');check('undo is scoped to A',!c.owner().getFavorites(target.map_id).has(target.point_id));
      await invoke('profiles:switch',{id:b});const emptyUndo=await invoke('undo');check('B has independent undo stack',!emptyUndo.ok);
      fs.writeFileSync(expectedFile,JSON.stringify({a,b,aDoc:c.lookup(a).exportProfile(),bDoc:c.owner().exportProfile()}),{mode:0o600});
    }
  }catch(error){checks.push({name:String(error),pass:false});}
  const ok=checks.every(c=>c.pass);const out=process.env.GENSHIN_OVERLAY_SELFTEST_OUT;
  if(out)fs.writeFileSync(out,JSON.stringify({ok,checks},null,2),{mode:0o600});
  console.log(`PROFILE_${c.restore?'RESTORE_':''}SELFTEST_${ok?'OK':'FAIL'} checks=${checks.length} fails=${checks.filter(c=>!c.pass).map(c=>c.name).join(',')}`);
  c.finish(ok?0:5);
}
