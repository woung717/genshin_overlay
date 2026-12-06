#!/usr/bin/env python3
"""Analyze an explicitly supplied image file. Never captures a display.
Usage: ../.venv/bin/python scripts/analyze-map.py ../screenshot-map.png --out result.json
"""
import argparse
import hashlib
import json
from pathlib import Path
import sys
import time
import cv2

APP = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(APP / 'engine'))
from detector import MapUiDetector
from matcher import AtlasMatcher


def analyze(filename):
    base = APP / 'game-data'
    frame = cv2.imread(str(filename))
    if frame is None:
        raise ValueError(f'image file unreadable: {filename}')
    detector = MapUiDetector(str(base / 'templates'))
    detector.open_frames_required = 1  # single-image evidence, not temporal stability
    t = time.perf_counter()
    det = detector.detect(frame)
    detector_ms = (time.perf_counter() - t) * 1000
    matcher = AtlasMatcher(base / 'data/map_index.npz', base / 'data/floor_index.npz',
                           regions=json.loads((APP / 'engine/map_regions.json').read_text())['regions'], enable_flow=False)
    t = time.perf_counter()
    result = matcher.match(frame, det['masked_regions'])
    elapsed = (time.perf_counter() - t) * 1000
    return {'image_sha256': hashlib.sha256(Path(filename).read_bytes()).hexdigest(),
            'image_size': {'width': frame.shape[1], 'height': frame.shape[0]},
            'source': 'user-provided image file; no live capture',
            'detection': det, 'location': result,
            'timing_ms': {'detection': round(detector_ms, 2), 'match': round(elapsed, 2)},
            'limits': ['single-image test; no window/focus/capture timing validation',
                       'inlier residual is consensus fit error, not independent marker ground truth']}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('image', type=Path)
    parser.add_argument('--out', type=Path)
    args = parser.parse_args()
    result = analyze(args.image)
    text = json.dumps(result, ensure_ascii=False, indent=2)
    if args.out:
        args.out.write_text(text + '\n')
    print(text)
