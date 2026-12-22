"""Bounded binary transport to the window-only ScreenCaptureKit helper.

The helper is started lazily on the first explicit grab. This module and its
framing tests never enumerate windows or read a real screen on their own.
"""
from __future__ import annotations
import json
import os
from pathlib import Path
import select
import struct
import subprocess
import time
import numpy as np

MAX_HEADER = 65536
MAX_PIXELS = 32_000_000


def decode_frame(header, payload):
    if header.get('ok') is not True:
        raise RuntimeError(str(header.get('error', 'ScreenCaptureKit capture failed')))
    w, h = header.get('width'), header.get('height')
    if type(w) is not int or type(h) is not int or w <= 0 or h <= 0 or w*h > MAX_PIXELS or header.get('format') != 'BGRA':
        raise ValueError('invalid ScreenCaptureKit dimensions/format')
    if header.get('payload_bytes') != w*h*4 or len(payload) != w*h*4:
        raise ValueError('invalid ScreenCaptureKit pixel payload length')
    return np.frombuffer(payload, dtype=np.uint8).reshape(h,w,4).copy()


class ScreenKitClient:
    def __init__(self, executable=None):
        self.executable = Path(executable or Path(__file__).resolve().parents[1]/'native/capture-macos')
        self.process = None
        self.last_header = {}

    def _read(self, size, deadline):
        result = bytearray()
        while len(result) < size:
            timeout = deadline-time.monotonic()
            if timeout <= 0 or not select.select([self.process.stdout],[],[],max(0,timeout))[0]:
                raise TimeoutError('ScreenCaptureKit helper timeout')
            chunk=os.read(self.process.stdout.fileno(),min(1<<20,size-len(result)))
            if not chunk: raise RuntimeError('ScreenCaptureKit helper exited')
            result.extend(chunk)
        return bytes(result)

    def grab(self, window_id, frame=None, *, min_frame_interval_ms=None):
        if os.environ.get('GENSHIN_OVERLAY_GUARD_NOCAPTURE') == '1':
            raise RuntimeError('fixture 가드: ScreenCaptureKit 금지')
        try:
            if self.process is None or self.process.poll() is not None:
                if not self.executable.exists():
                    raise RuntimeError('capture-macos helper missing; run npm run prestart (개발 환경)')
                self.process=subprocess.Popen([str(self.executable)],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,bufsize=0)
            request={'window_id':int(window_id),'mode':os.environ.get('GENSHIN_OVERLAY_CAPTURE_MODE','stream'),'frame':frame}
            if min_frame_interval_ms is not None:
                try:
                    interval=float(min_frame_interval_ms)
                except (TypeError, ValueError):
                    interval=0.0
                if interval>0 and interval==interval and interval!=float('inf'):
                    request['min_frame_interval_ms']=interval
            self.process.stdin.write((json.dumps(request)+'\n').encode())
            self.process.stdin.flush()
            deadline=time.monotonic()+10
            n=struct.unpack('<I',self._read(4,deadline))[0]
            if not 0<n<=MAX_HEADER: raise ValueError('ScreenCaptureKit invalid header size')
            header=json.loads(self._read(n,deadline))
            if not isinstance(header,dict): raise ValueError('ScreenCaptureKit header not object')
            count=header.get('payload_bytes',0)
            if type(count) is not int or not 0<=count<=MAX_PIXELS*4: raise ValueError('ScreenCaptureKit oversized payload')
            pixels=decode_frame(header,self._read(count,deadline))
            if str(header.get('window_id')) != str(window_id): raise ValueError('ScreenCaptureKit window ID mismatch')
            self.last_header=header
            return pixels, header['frame']
        except Exception:
            self.close()
            raise

    def close(self):
        proc,self.process=self.process,None
        if proc is None: return
        if proc.stdin: proc.stdin.close()
        try: proc.wait(timeout=.5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=.5)
        if proc.stdout: proc.stdout.close()
