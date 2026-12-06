"""Replay a supplied static map image; never reads the live screen.
Run: .venv/bin/python app/benchmarks/tracking.py [--surface] [--output path]
"""
import argparse,json,sys,time
from pathlib import Path
import cv2,numpy as np
ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/'app/engine'))
from matcher import AtlasMatcher
p=argparse.ArgumentParser();p.add_argument('--surface',action='store_true');p.add_argument('--frames',type=int,default=24);p.add_argument('--realtime',action='store_true');p.add_argument('--output');p.add_argument('--budget-ms',type=float);a=p.parse_args()
base=ROOT/'app'/'game-data'
frame=cv2.imread(str(ROOT/'screenshot-map.png'))
if frame is None: raise SystemExit('screenshot-map.png required')
regions=json.loads((ROOT/'app/engine/map_regions.json').read_text())['regions']
m=AtlasMatcher(base/'data/map_index.npz',base/'data/floor_index.npz',regions=regions)
first=m.match(frame,surface_only=a.surface,now=0)
assert first,'initial localization failed'
reference=np.array(first['affine']).reshape(2,3)
h,w=frame.shape[:2]; rows=[]
started=time.monotonic()
for i in range(1,a.frames+1):
    if a.realtime:time.sleep(max(0,started+i/30-time.monotonic()))
    zoom=1+.03*np.sin(i/10); dx=30*np.sin(i/10);dy=15*np.sin(i/10)
    if a.frames==24:zoom=1+.003*i;dx=3*i;dy=1.5*i
    motion=cv2.getRotationMatrix2D((w/2,h/2),0,zoom);motion[:,2]+=[dx,dy]
    moved=cv2.warpAffine(frame,motion,(w,h))
    t=time.perf_counter();r=m.match(moved,surface_only=a.surface,now=i/30);ms=(time.perf_counter()-t)*1000
    expected=np.vstack([reference,[0,0,1]]) @ np.linalg.inv(np.vstack([motion,[0,0,1]]))
    probes=np.array([[w*.3,h*.3,1],[w*.7,h*.7,1],[w*.5,h*.5,1]]).T
    error=float(np.max(np.linalg.norm((np.array(r['affine']).reshape(2,3)-expected[:2])@probes,axis=0))) if r else None
    rows.append({'ms':round(ms,2),'mode':r['mode'] if r else 'lost','error_atlas_px':round(error,3) if error is not None else None})
report={'source':'supplied screenshot replay; no live capture','surface':a.surface,'frames':len(rows),'median_ms':round(float(np.median([r['ms'] for r in rows])),2),'p95_ms':round(float(np.percentile([r['ms'] for r in rows],95)),2),'lost':sum(r['mode']=='lost' for r in rows),'max_error_atlas_px':max((r['error_atlas_px'] for r in rows if r['error_atlas_px'] is not None),default=None),'reanchors':m.reanchor_count,'rows':rows}
m.close()
if a.output:Path(a.output).write_text(json.dumps(report,indent=2)+'\n')
print(json.dumps({k:v for k,v in report.items() if k!='rows'}))
if a.budget_ms and report['p95_ms']>a.budget_ms:raise SystemExit(1)
