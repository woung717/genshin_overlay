// Explicit asset maintenance only; normal startup/build never accesses the network.
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
const root=path.resolve(import.meta.dirname,'..');
const dir=path.join(root,'public/marker-icons');mkdirSync(dir,{recursive:true});
const manifestFile=path.join(root,'assets/marker-icons.json');
const previous=existsSync(manifestFile)?JSON.parse(readFileSync(manifestFile,'utf8')).icons:{};
const labels=new Map();
for(const name of ['label_tree_map2.json','points_map2.json','points_map7.json','points_map9.json','points_map34.json','points_map36.json','points_map37.json','points_map40.json']){
 const data=JSON.parse(readFileSync(path.join(root,'assets',name),'utf8'));
 for(const label of Object.values(data.labels??{}))if(label.icon)labels.set(label.id,label.icon);
}
const hosts=new Set(['act-webstatic.hoyoverse.com','act.hoyoverse.com','upload-static.hoyoverse.com','uploadstatic.hoyoverse.com']);
const icons={},errors=[];const jobs=[...labels];let next=0,done=0;
await Promise.all(Array.from({length:12},async()=>{
 while(next<jobs.length){
  const [id,source]=jobs[next++];
  try{
   const url=new URL(source);if(url.protocol!=='https:'||!hosts.has(url.hostname))throw Error('Unexpected icon host');
   const old=previous[id];
   if(old?.source===source&&/^[a-f0-9]{24}\.(png|jpg)$/.test(old.file)&&existsSync(path.join(dir,old.file))){icons[id]=old;continue;}
   let bytes;
   for(let attempt=0;attempt<3;attempt++){
    try{const target=attempt===2?source.replace('https://uploadstatic.hoyoverse.com/','https://upload-bbs.mihoyo.com/'):attempt===1?source.replace('https://uploadstatic.hoyoverse.com/','https://upload-static.hoyoverse.com/'):source;const response=await fetch(target,{signal:AbortSignal.timeout(20000)});if(!response.ok)throw Error(`HTTP ${response.status}`);bytes=Buffer.from(await response.arrayBuffer());break;}
    catch(error){if(attempt===2)throw error;}
   }
   if(bytes.length>32*1024*1024)throw Error('Oversized icon');
   const png=bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
   const jpg=bytes[0]===255&&bytes[1]===216;
   if(!png&&!jpg)throw Error('Icon is not PNG/JPEG');
   const file=createHash('sha256').update(bytes).digest('hex').slice(0,24)+(png?'.png':'.jpg');
   writeFileSync(path.join(dir,file),bytes);icons[id]={file,source};
  }catch(error){errors.push({id,error:String(error)});}
  finally{done++;if(done%100===0)console.log(`Cached ${done}/${jobs.length} icons`);}
 }
}));
writeFileSync(manifestFile,JSON.stringify({version:1,icons:Object.fromEntries(Object.entries(icons).sort(([a],[b])=>Number(a)-Number(b)))},null,2)+'\n');
// Official source files can be several megapixels. Normalize to a bounded GPU
// size once at asset-maintenance time, preserving aspect ratio and alpha.
const python=path.resolve(root,'..','.venv',process.platform==='win32'?'Scripts/python.exe':'bin/python');
execFileSync(python,['-c',`
import cv2,json,hashlib,sys,re
from pathlib import Path
p=Path(sys.argv[1]);folder=Path(sys.argv[2]);data=json.loads(p.read_text())
for entry in data['icons'].values():
 if entry.get('normalized'):continue
 image=cv2.imread(str(folder/entry['file']),cv2.IMREAD_UNCHANGED)
 if image is None:raise ValueError('Unreadable icon '+entry['file'])
 h,w=image.shape[:2];scale=min(1,128/max(w,h))
 if scale<1:image=cv2.resize(image,(max(1,round(w*scale)),max(1,round(h*scale))),interpolation=cv2.INTER_AREA)
 ok,encoded=cv2.imencode('.png',image,[cv2.IMWRITE_PNG_COMPRESSION,9])
 if not ok:raise ValueError('Icon encoding failed')
 raw=encoded.tobytes();name=hashlib.sha256(raw).hexdigest()[:24]+'.png';(folder/name).write_bytes(raw)
 entry.update(file=name,normalized=True)
data['version']=2;p.write_text(json.dumps(data,ensure_ascii=False,indent=2)+'\\n')
(p.parent/'marker-icon-files.json').write_text(json.dumps({key:entry['file'] for key,entry in data['icons'].items()},separators=(',',':'))+'\\n')
keep={e['file'] for e in data['icons'].values()}
for f in folder.iterdir():
 if re.fullmatch(r'[a-f0-9]{24}\\.(png|jpg)',f.name) and f.name not in keep:f.unlink()
`,manifestFile,dir],{stdio:'inherit'});
console.log(JSON.stringify({labels:labels.size,cached:Object.keys(icons).length,errors}));
if(errors.length)process.exitCode=1;
