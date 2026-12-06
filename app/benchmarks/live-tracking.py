"""Production capture + detection + tracking for an explicit game window. Saves timings only."""
import argparse,json,os,sys,time
from pathlib import Path
import numpy as np
ROOT=Path(__file__).resolve().parents[2];sys.path.insert(0,str(ROOT/'app/engine'))
from engine_main import Engine
p=argparse.ArgumentParser();p.add_argument('--pid',type=int,required=True);p.add_argument('--window-id',required=True);p.add_argument('--frames',type=int,default=20);p.add_argument('--mode',choices=['stream','screenshot'],default='stream');p.add_argument('--output');p.add_argument('--budget-ms',type=float,default=100);a=p.parse_args()
os.environ['GENSHIN_OVERLAY_CAPTURE_MODE']=a.mode
base=ROOT/'app'/'game-data';e=Engine();e.source='window'
e._configure({'template_dir':str(base/'templates'),'index_paths':{'map':str(base/'data/map_index.npz'),'floors':str(base/'data/floor_index.npz')},'atlas_path':str(base/'teyvat_full_map.png'),'tracker':{'open_frames':1}})
assert e.capture.connect(a.pid,'',a.window_id) is None
rows=[]
try:
 for i in range(a.frames):
  t=time.perf_counter();r=e._process([],None,False);elapsed=(time.perf_counter()-t)*1000
  if 'unavailable' in r:raise RuntimeError(r['unavailable']['reason'])
  location=r.get('location')
  row={'total_ms':round(elapsed,2),'age_ms':round(time.time()*1000-r.get('captured_at',time.time()*1000),2),'score':round(r['detection']['score'],3),'located':bool(location),'cached':r.get('unchanged',False),'pending':r.get('pending'),'match_count':e.match_count,'mode':location.get('mode') if location else None,**{k:round(v,2) for k,v in r.get('timings',{}).items()}}
  rows.append(row)
finally:
 e.capture.close();e.matcher.close();e._worker.shutdown(wait=False,cancel_futures=True)
steady=rows[2:];report={'backend':a.mode,'frames':len(rows),'median_ms':round(float(np.median([r['total_ms'] for r in steady])),2),'p95_ms':round(float(np.percentile([r['total_ms'] for r in steady],95)),2),'rows':rows}
if a.output:Path(a.output).write_text(json.dumps(report,indent=2)+'\n')
print(json.dumps(report))
if report['p95_ms']>a.budget_ms:raise SystemExit(1)
