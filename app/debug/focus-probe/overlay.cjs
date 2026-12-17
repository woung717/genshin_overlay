const {app,BrowserWindow,ipcMain}=require('electron');
const fs=require('fs');const path=require('path');
const dir=process.env.PROBE_DIR;
const {overlayWindowOptions,protectOverlayActivation}=require('../../dist/main/capture/overlay-window.js');
app.setPath('userData',path.join(dir,'userdata'));
app.whenReady().then(async()=>{
 const host=JSON.parse(fs.readFileSync(path.join(dir,'host.json')));
 const bounds={x:host.x+160,y:host.y+110,width:280,height:160};
 const options=overlayWindowOptions(bounds,path.join(__dirname,'preload.cjs'));
 const w=new BrowserWindow(options);w.setAlwaysOnTop(true,'screen-saver');
 if(process.env.PROBE_MODE==='native'){
  const protection=await protectOverlayActivation(w,path.resolve(__dirname,'../../native'));
  if(!protection.ok)throw Error(protection.error);
 }
 // Match the application's lifecycle, including click-through toggles and bounds updates.
 w.setContentProtection(true);
 w.setVisibleOnAllWorkspaces(true,{visibleOnFullScreen:true});
 w.setHiddenInMissionControl(true);
 w.setIgnoreMouseEvents(true);
 w.setBounds({...bounds,width:bounds.width+1});w.setBounds(bounds);
 w.setIgnoreMouseEvents(false);
 let clicks=0;
 ipcMain.on('probe:click',()=>clicks++);
 await w.loadURL('data:text/html,<body style="margin:0;background:%23204860;color:white;font:22px system-ui;padding:25px">Isolated overlay<br>Focus regression probe</body>');
 w.showInactive();
 fs.writeFileSync(path.join(dir,'overlay.json'),JSON.stringify({pid:process.pid,bounds,clickY:Number(process.env.PROBE_CLICK_Y??70)}));
 const poll=setInterval(()=>{
  const file=path.join(dir,'result.json');if(!fs.existsSync(file))return;
  clearInterval(poll);const result=JSON.parse(fs.readFileSync(file));
  result.clicks=clicks;result.pass=!!result.clicked&&clicks===1&&result.active&&result.key&&result.deactivations===0;
  fs.writeFileSync(file,JSON.stringify(result,null,2));console.log(JSON.stringify(result));app.exit(result.pass?0:1);
 },100);
 setTimeout(()=>app.exit(2),20000);
});
