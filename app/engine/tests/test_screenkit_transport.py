"""Pure framing and an optional in-memory native color/orientation test.
Never sends a capture request to the native helper.
"""
import json
import os
from pathlib import Path
import platform
import struct
import subprocess
import pytest
from screenkit import decode_frame, ScreenKitClient


def test_bgra_payload_shape_and_bounds():
    header={'ok':True,'width':2,'height':1,'format':'BGRA','payload_bytes':8}
    a=decode_frame(header,bytes([10,20,30,255]*2))
    assert a.shape==(1,2,4) and a[0,0].tolist()==[10,20,30,255]
    for patch in ({'width':0},{'width':True},{'width':100_000_000},{'format':'RGB'},{'payload_bytes':7}):
        with pytest.raises(ValueError): decode_frame({**header,**patch},bytes(8))
    with pytest.raises(RuntimeError,match='denied'): decode_frame({'ok':False,'error':'denied'},b'')


def test_fixture_guard_does_not_start_process(monkeypatch):
    monkeypatch.setenv('GENSHIN_OVERLAY_GUARD_NOCAPTURE','1')
    client=ScreenKitClient('/does/not/exist')
    with pytest.raises(RuntimeError,match='fixture'): client.grab('1')
    assert client.process is None


def test_synthetic_native_conversion_only():
    helper=Path(__file__).resolve().parents[2]/'native/capture-macos'
    if platform.system()!='Darwin' or not helper.exists(): pytest.skip('compiled macOS helper unavailable')
    # --selftest exits after constructing a 2x2 CGImage; no SCK/WindowServer IO.
    raw=subprocess.check_output([str(helper),'--selftest'],env={**os.environ,'GENSHIN_OVERLAY_GUARD_NOCAPTURE':'1'},timeout=5)
    n=struct.unpack('<I',raw[:4])[0]; header=json.loads(raw[4:4+n])
    assert header['ok'] and header['selftest']=='BGRA orientation and channels'
    assert header['payload_bytes']==0 and len(raw)==4+n


def test_native_thumbnail_mode_honors_fixture_guard_before_window_access():
    helper=Path(__file__).resolve().parents[2]/'native/capture-macos'
    if platform.system()!='Darwin' or not helper.exists():pytest.skip('compiled macOS helper unavailable')
    raw=subprocess.check_output([str(helper),'--thumbnails'],input=b'{"windows":[]}\n',env={**os.environ,'GENSHIN_OVERLAY_GUARD_NOCAPTURE':'1'},timeout=5)
    n=struct.unpack('<I',raw[:4])[0];header=json.loads(raw[4:4+n])
    assert header['ok'] is False and header['error']=='fixture_guard'
    assert len(raw)==4+n


def test_fresh_cli_initializes_windowserver_without_capturing_pixels():
    helper=Path(__file__).resolve().parents[2]/'native/capture-macos'
    if platform.system()!='Darwin' or not helper.exists():pytest.skip('compiled macOS helper unavailable')
    for _ in range(3):
        # Exercises the production CG initialization before the same display
        # metadata query that used to abort with CGS_REQUIRE_INIT. No windows or pixels.
        result=subprocess.run([str(helper),'--selftest-context'],env={**os.environ,'GENSHIN_OVERLAY_GUARD_NOCAPTURE':'1'},capture_output=True,text=True,timeout=5)
        assert result.returncode==0,result.stderr
        assert json.loads(result.stdout)=={'ok':True,'selftest':'WindowServer context only','capture_calls':0}
        assert 'CGS_REQUIRE_INIT' not in result.stderr


def test_stream_mailbox_is_latest_only_and_idle_reuses_pixels():
    helper=Path(__file__).resolve().parents[2]/'native/capture-macos'
    if platform.system()!='Darwin' or not helper.exists():pytest.skip('macOS helper unavailable')
    raw=subprocess.check_output([str(helper),'--selftest-stream'],env={**os.environ,'GENSHIN_OVERLAY_GUARD_NOCAPTURE':'1'},timeout=5)
    n=struct.unpack('<I',raw[:4])[0];header=json.loads(raw[4:4+n])
    assert header['ok'] and header['capture_calls']==0 and header['payload_bytes']==0


def test_transport_requests_stream_for_exact_window_and_can_select_fallback(tmp_path,monkeypatch):
    if platform.system()=='Windows': pytest.skip('shebang helper cannot execute directly on Windows')
    monkeypatch.delenv('GENSHIN_OVERLAY_GUARD_NOCAPTURE',raising=False)
    helper=tmp_path/'helper'
    helper.write_text('''#!/usr/bin/env python3
import sys,json,struct
for line in sys.stdin:
 r=json.loads(line)
 assert r['window_id']==123 and r['frame']['width']==2
 h={'ok':True,'window_id':123,'width':2,'height':1,'format':'BGRA','payload_bytes':8,'frame':r['frame'],'backend':r['mode'],'interval':r.get('min_frame_interval_ms')}
 b=json.dumps(h).encode();sys.stdout.buffer.write(struct.pack('<I',len(b))+b+bytes(8));sys.stdout.buffer.flush()
''');helper.chmod(0o755)
    c=ScreenKitClient(helper)
    try:
        frame={'x':0,'y':0,'width':2,'height':1}
        c.grab('123',frame);assert c.last_header['backend']=='stream'
        assert c.last_header['interval'] is None
        c.grab('123',frame,min_frame_interval_ms=25.0);assert c.last_header['interval']==25.0
        monkeypatch.setenv('GENSHIN_OVERLAY_CAPTURE_MODE','screenshot')
        c.grab('123',frame);assert c.last_header['backend']=='screenshot'
    finally:c.close()
