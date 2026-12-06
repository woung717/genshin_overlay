"""Check actual macOS WindowServer frames, without capturing any pixels.

Use the repository venv. Both the game and the overlay must already be visible.
This catches AppKit menu-bar constraints that renderer-only projection tests miss.
"""
import argparse
import json
from pathlib import Path
import sys
import time
import Quartz

p=argparse.ArgumentParser(description=__doc__)
p.add_argument('--overlay-pid',type=int,required=True)
p.add_argument('--game-window-id',type=int,required=True)
p.add_argument('--output',type=Path,required=True)
a=p.parse_args()
bounds=lambda w:{k:float(v) for k,v in dict(w['kCGWindowBounds']).items()}
deadline=time.monotonic()+5
previous=None
stable_since=time.monotonic()
# Foreground/Space restoration can briefly animate the auxiliary window's
# WindowServer transform. This check concerns the settled viewport, like the map.
while True:
    windows=Quartz.CGWindowListCopyWindowInfo(Quartz.kCGWindowListOptionOnScreenOnly,0)
    game=next((w for w in windows if int(w['kCGWindowNumber'])==a.game_window_id),None)
    overlays=[w for w in windows if int(w.get('kCGWindowOwnerPID',0))==a.overlay_pid and int(w.get('kCGWindowLayer',0))>=1000]
    if game is None or len(overlays)!=1:raise SystemExit('Expected the selected visible game and one visible overlay')
    g,o=bounds(game),bounds(overlays[0])
    if previous!=(g,o):previous=(g,o);stable_since=time.monotonic()
    if time.monotonic()-stable_since>=.5:break
    if time.monotonic()>deadline:raise SystemExit('Window frames did not settle')
    time.sleep(.1)
delta={k:o[k]-g[k] for k in ['X','Y','Width','Height']}
result={'ok':max(abs(v) for v in delta.values())<1,'game':g,'overlay':o,'delta_dip':delta}
a.output.write_text(json.dumps(result,indent=2)+'\n')
print(json.dumps(result))
sys.exit(0 if result['ok'] else 1)
