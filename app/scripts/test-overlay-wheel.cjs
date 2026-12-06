// Hidden, isolated Electron regression. Sends Chromium wheel input to our own
// panel only; never reads the screen, monitors keys or sends OS/game input.
const {app,BrowserWindow}=require('electron');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const ts=require('typescript');
const source=fs.readFileSync(process.env.GENSHIN_OVERLAY_WHEEL_SOURCE||path.join(__dirname,'../src/overlay/wheel.ts'),'utf8');
const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
app.setPath('userData',fs.mkdtempSync(path.join(os.tmpdir(),'genshin-overlay-wheel-test-')));
app.whenReady().then(async()=>{
 const win=new BrowserWindow({show:false,width:400,height:400,focusable:false,frame:false,...(process.platform==='darwin'?{type:'panel'}:{})});
 await win.loadURL('data:text/html,'+encodeURIComponent('<div data-panel-root="1"><div id="list" style="height:250px;overflow-y:auto"><div style="height:1600px">Wheel test</div></div></div>'));
 await win.webContents.executeJavaScript(`var exports={};${js};window.armed=true;exports.installOverlayWheelGate(document,()=>window.armed);window.samples=[];document.addEventListener('wheel',e=>samples.push({x:e.deltaX,y:e.deltaY,ctrl:e.ctrlKey,shift:e.shiftKey,top:document.getElementById("list").scrollTop}),{passive:true});`);
 // Measure the handler synchronously at the wheel listener; Electron injection
 // may also schedule compositor scroll independently of event cancellation.
 const results=[];
 for(const [name,dx,dy,armed,mods,expected] of [
  ['vertical',0,-80,true,['control','shift'],80],
  ['shift-horizontal',-80,0,true,['control','shift'],80],
  ['diagonal',-30,-80,true,['control','shift'],80],
  ['reverse-horizontal',80,0,true,['control','shift'],-80],
  ['released-key',-80,0,false,['control','shift'],0],
  ['ordinary-wheel',-80,0,false,[],0],
  ['alt-wheel',-80,0,false,['alt'],0],
 ]){
  await win.webContents.executeJavaScript(`window.armed=${armed};samples.length=0;document.getElementById('list').scrollTop=200;`);
  await new Promise(r=>setTimeout(r,250));
  win.webContents.sendInputEvent({type:'mouseWheel',x:100,y:100,deltaY:dy,deltaX:dx,modifiers:mods,canScroll:false});
  await new Promise(r=>setTimeout(r,100));
  const actual=await win.webContents.executeJavaScript('({delta:document.getElementById("list").scrollTop-200,samples})');
  results.push({name,expected,...actual,pass:actual.samples.length===1&&actual.samples[0].top-200===expected});
 }
 console.log(JSON.stringify(results,null,2));
 const pass=results.every(r=>r.pass);console.log(pass?'WHEEL_REPRO_PASS':'WHEEL_REPRO_FAIL');app.exit(pass?0:1);
}).catch(e=>{console.error(e);app.exit(2)});
