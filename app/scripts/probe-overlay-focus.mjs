// Explicit developer probe: raises its own test window and clicks its own overlay.
// Never run as part of normal tests: it briefly takes keyboard focus and pointer.
import {spawn,spawnSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,existsSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
const root=path.resolve(import.meta.dirname,'..');
if(process.platform!=='darwin')throw Error('macOS only');
const baseline=process.argv.includes('--baseline');
const dir=mkdtempSync(path.join(tmpdir(),'genshin-overlay-focus-probe-'));
const runs=[];
try{
 const hostBin=path.join(dir,'host');
 const build=spawnSync('swiftc',[path.join(root,'debug/focus-probe/host.swift'),'-o',hostBin],{stdio:'inherit'});
 if(build.status!==0)throw Error('Probe compilation failed');
 for(const [button,clickY] of [['left',70],['right',70],['left',5],['right',5]]){
  const runDir=path.join(dir,String(runs.length));
  mkdirSync(runDir);
  const host=spawn(hostBin,[runDir,button],{stdio:'inherit'});
  const hostDone=new Promise(resolve=>host.once('exit',resolve));
  let electron;
  try{
   const deadline=Date.now()+18000;
   while(!existsSync(path.join(runDir,'host.json'))){if(Date.now()>deadline)throw Error('Host timeout');await delay(50)}
   electron=spawn(path.join(root,'node_modules/.bin/electron'),[path.join(root,'debug/focus-probe/overlay.cjs')],{cwd:root,env:{...process.env,PROBE_DIR:runDir,PROBE_CLICK_Y:String(clickY),PROBE_MODE:baseline?'baseline':'native'},stdio:['ignore','ignore','pipe']});
   let stderr='';electron.stderr.on('data',d=>stderr=(stderr+d).slice(-1500));
   const code=await new Promise((resolve,reject)=>{electron.once('error',reject);electron.once('exit',resolve)});
   const result=JSON.parse(readFileSync(path.join(runDir,'result.json'),'utf8'));
   runs.push({button,clickY,code,...result});console.log(JSON.stringify(runs.at(-1)));
   if(code!==0&&!baseline)throw Error('Native focus regression: '+stderr);
   if(baseline)break;
  }finally{
   if(electron&&electron.exitCode===null)electron.kill();
   if(host.exitCode===null)host.kill();
   await hostDone;
   await delay(300);
  }
 }
 const out=path.join(root,baseline?'.selftest-native-focus-baseline.json':'.selftest-native-focus.json');
 writeFileSync(out,JSON.stringify({ok:runs.every(r=>r.pass),baseline,runs},null,2));
 if(runs.some(r=>!r.pass))process.exitCode=1;
}finally{rmSync(dir,{recursive:true,force:true})}
