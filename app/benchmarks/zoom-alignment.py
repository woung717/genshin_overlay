"""Replay saved zoom endpoints through the production engine's configured matcher.

Never captures a screen. Each case contains image, reference_affine, and atlas_points.
Reference poses must be independently verified on their saved frame before use.
Usage: .venv/bin/python app/benchmarks/zoom-alignment.py --manifest cases.json --output result.json
"""
import argparse
import json
from pathlib import Path
import sys
from types import SimpleNamespace
import cv2
import numpy as np

ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/'app/engine'))
from engine_main import Engine

p=argparse.ArgumentParser(description=__doc__)
p.add_argument('--manifest',type=Path,required=True)
p.add_argument('--output',type=Path,required=True)
p.add_argument('--legacy-flow',action='store_true',help='Explicit differential replay of the pre-fix engine policy')
a=p.parse_args()
cases=json.loads(a.manifest.read_text())
base=ROOT/'app'/'game-data'
e=Engine(capture_factory=lambda _:SimpleNamespace(close=lambda:None))
rows=[]
try:
    e._configure({'template_dir':str(base/'templates'),'index_paths':{'map':str(base/'data/map_index.npz'),'floors':str(base/'data/floor_index.npz')}})
    if a.legacy_flow:e.matcher.enable_flow=True
    for i,case in enumerate(cases):
        frame=cv2.imread(case['image'])
        if frame is None:raise ValueError('Missing replay frame: '+case['image'])
        r=e.matcher.match(frame,case.get('exclusions',[]),surface_only=True,now=100+i*.1)
        if r is None:
            rows.append({'name':case['name'],'pass':False,'reason':'no location'});continue
        inverse=cv2.invertAffineTransform(np.array(r['affine']).reshape(2,3))
        reference=cv2.invertAffineTransform(np.array(case['reference_affine']).reshape(2,3))
        points=np.array([[*xy,1] for xy in case['atlas_points']],dtype=float)
        errors=points@(inverse-reference).T
        max_error=float(np.max(np.linalg.norm(errors,axis=1)))
        rows.append({'name':case['name'],'mode':r['mode'],'zoom':r['zoom'],'max_marker_error_px':max_error,
                     'marker_error_xy_px':errors.tolist(),'pass':max_error<=3})
finally:
    if e.matcher:e.matcher.close()
    if e.capture:e.capture.close()
    e._worker.shutdown(wait=False,cancel_futures=True)
report={'ok':all(r['pass'] for r in rows),'legacy_flow':a.legacy_flow,'atlas_points':cases[0]['atlas_points'],'basis':'saved game frames; fresh per-frame SIFT reference, visually checked against official HoYoLAB landmarks; residuals are replay drift, not landmark absolute accuracy','rows':rows}
a.output.write_text(json.dumps(report,indent=2)+'\n')
print(json.dumps(report,indent=2))
if not report['ok']:raise SystemExit(1)
