"""Deterministic feedback evidence; no real screen/window APIs."""
import asyncio
from engine_main import Engine


def test_frame_counter_advances_only_on_valid_processed_frame():
    async def run():
        e=Engine()
        e.matcher=object(); e.capture_enabled=True
        messages=[]
        async def broadcast(m): messages.append(m)
        e.broadcast=broadcast
        e._process=lambda *args: {"unavailable":{"reason":"inactive","type":"engine.game_window"}}
        await e.step()
        assert e.frame_count==0 and e.last_frame_at==0
        e._process=lambda *args: {"window":None,"frame_size":[1280,720],"detection":{"map_open":False,"score":.3},"location":None}
        await e.step()
        report=e.status_message(e.status,e.status_detail)
        assert report["frame_count"]==1 and report["last_frame_at"]>0
        assert (report["frame_width"],report["frame_height"])==(1280,720)
        assert report["detection_score"]==.3
        await e.close()
    asyncio.run(run())


def test_unchanged_status_sends_heartbeat_without_duplicate_logs(monkeypatch):
    async def run():
        e=Engine();messages=[]
        async def broadcast(m):messages.append(m)
        e.broadcast=broadcast
        monkeypatch.setattr('engine_main.time.monotonic',lambda:10.)
        await e.set_status('idle','지도 닫힘')
        await e.set_status('idle','지도 닫힘')
        assert len(messages)==1
        monkeypatch.setattr('engine_main.time.monotonic',lambda:11.1)
        await e.set_status('idle','지도 닫힘')
        assert len(messages)==2
        await e.close()
    asyncio.run(run())


def test_preview_reuses_input_pixels_and_rejects_flat_wine_backing_surface():
    import numpy as np,cv2,base64
    from engine_main import frame_preview
    flat=np.full((180,320,3),30,np.uint8);flat[0]=0
    assert frame_preview(flat) is None
    image=np.random.default_rng(42).integers(0,256,(720,1280,3),dtype=np.uint8)
    encoded=frame_preview(image)
    decoded=cv2.imdecode(np.frombuffer(base64.b64decode(encoded.split(',')[1]),np.uint8),1)
    assert decoded.shape[:2]==(180,320) and decoded.std()>5
