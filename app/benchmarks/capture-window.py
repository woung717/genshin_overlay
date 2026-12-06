"""Measure only an explicitly selected visible window; never saves pixels.
Example: .venv/bin/python app/benchmarks/capture-window.py --pid PID --window-id ID --output research/capture.json
"""
import argparse,json,os,sys,time
from pathlib import Path
import numpy as np
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'engine'))
from screenkit import ScreenKitClient
p=argparse.ArgumentParser();p.add_argument('--pid',type=int,required=True);p.add_argument('--window-id',type=int,required=True);p.add_argument('--frames',type=int,default=40);p.add_argument('--output');a=p.parse_args()
if a.frames<4:raise SystemExit('at least 4 frames required')
import Quartz as q
windows=q.CGWindowListCopyWindowInfo(q.kCGWindowListOptionOnScreenOnly|q.kCGWindowListExcludeDesktopElements,0)
w=next((w for w in windows if w.get('kCGWindowOwnerPID')==a.pid and w.get('kCGWindowNumber')==a.window_id),None)
if not w:raise SystemExit('selected PID/window is not visible')
b=w['kCGWindowBounds'];rect={'x':b['X'],'y':b['Y'],'width':b['Width'],'height':b['Height']}
report={'source':'explicit selected window; pixels not saved','modes':{}}
original=os.environ.get('GENSHIN_OVERLAY_CAPTURE_MODE')
try:
 for mode in ('screenshot','stream'):
  os.environ['GENSHIN_OVERLAY_CAPTURE_MODE']=mode;c=ScreenKitClient();ms=[];sequences=[]
  try:
   for i in range(a.frames):
    start=time.perf_counter();image,_=c.grab(a.window_id,rect)
    if i>=2:ms.append((time.perf_counter()-start)*1000)
    sequences.append(c.last_header.get('sequence'))
   report['modes'][mode]={'median_ms':round(float(np.median(ms)),2),'p95_ms':round(float(np.percentile(ms,95)),2),'samples':len(ms),'size':list(image.shape[:2]),'std':round(float(image[:,:,:3].std()),2),'unique_sequences':len(set(sequences))}
  finally:c.close()
finally:
 if original is None:os.environ.pop('GENSHIN_OVERLAY_CAPTURE_MODE',None)
 else:os.environ['GENSHIN_OVERLAY_CAPTURE_MODE']=original
if a.output:Path(a.output).write_text(json.dumps(report,indent=2)+'\n')
print(json.dumps(report))
