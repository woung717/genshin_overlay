// Sample production capture:status. Only timings/counts are retained; no pixels.
// Run after capture is tracking, then pan/zoom during the sampling interval.
const fs = require('node:fs');
const {parseArgs} = require('node:util');
const WebSocket = require('ws');
const {values} = parseArgs({options:{
  port:{type:'string',default:'9337'}, seconds:{type:'string',default:'8'},
  replay:{type:'string'}, output:{type:'string'}, 'budget-ms':{type:'string',default:'250'},
}});

async function sample() {
  const port=Number(values.port), seconds=Number(values.seconds);
  if(!Number.isInteger(port)||port<1024||port>65535||!(seconds>0&&seconds<=60))throw Error('invalid port/seconds');
  const pages=await(await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page=pages.find(p=>p.url.includes('window=control'));
  if(!page)throw Error('diagnostic control renderer not found');
  const socket=new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve,reject)=>{socket.once('open',resolve);socket.once('error',reject);});
  let id=0;const pending=new Map();
  socket.on('message',raw=>{
    const m=JSON.parse(String(raw));const request=pending.get(m.id);
    if(request){pending.delete(m.id);clearTimeout(request.timer);m.error||m.result?.exceptionDetails?request.reject(Error('evaluation failed')):request.resolve(m.result?.result?.value);}
  });
  const rows=[];const until=Date.now()+seconds*1000;
  try {
    while(Date.now()<until){
      const n=++id;
      const row=await new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>{pending.delete(n);reject(Error('IPC sample timeout'));},5000);
        pending.set(n,{resolve,reject,timer});
        socket.send(JSON.stringify({id:n,method:'Runtime.evaluate',params:{awaitPromise:true,returnByValue:true,
          expression:`(async()=>{const s=await window.genshinOverlay.invoke('capture:status');const p=s.performance??{};return {at:Date.now(),age:typeof p.captured_at==='number'?Date.now()-p.captured_at:null,frames:s.frames,markers:s.markers,located:s.located,...p};})()`}}));
      });
      rows.push(row);await new Promise(r=>setTimeout(r,40));
    }
  } finally {socket.close();}
  return rows;
}

(async()=>{
  const captured=values.replay?JSON.parse(fs.readFileSync(values.replay,'utf8')):await sample();
  const rows=Array.isArray(captured)?captured:captured.rows;
  if(!Array.isArray(rows))throw Error('invalid trace rows');
  const valid=rows.filter(r=>r?.located&&Number.isFinite(r.age));
  if(!valid.length)throw Error('no located samples; activate game/capture first');
  const ages=valid.map(r=>r.age).sort((a,b)=>a-b);
  const result={samples:rows.length,missing:rows.length-valid.length,max_age_ms:ages.at(-1),p95_age_ms:ages[Math.ceil(ages.length*.95)-1],max_match_ms:Math.max(...valid.map(r=>r.match_ms??0))};
  if(values.output)fs.writeFileSync(values.output,JSON.stringify({result,rows},null,2)+'\n');
  console.log(JSON.stringify(result));
  if(result.max_age_ms>Number(values['budget-ms'])||result.missing)process.exitCode=1;
})().catch(error=>{console.error(error.message);process.exitCode=1;});
