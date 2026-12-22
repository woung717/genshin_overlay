"""Early presentation invalidation; all frames and inputs are synthetic."""
import asyncio
import threading
from types import SimpleNamespace
import numpy as np
from engine_main import Engine


def test_first_missing_ui_frame_hides_before_close_hysteresis_and_skips_matching():
    e=Engine();e.source='fixture';e._fixture_iter=iter([{}])
    e.fixture=SimpleNamespace(make_frame=lambda _:np.zeros((480,800,3),np.uint8))
    e.detector=SimpleNamespace(detect=lambda *args:{'map_open':True,'score':.2,'close_frames':1,'masked_regions':[]})
    e.matcher=SimpleNamespace(match=lambda *a,**k:(_ for _ in ()).throw(AssertionError('must not match a closing map')))
    e._settled_location={'zoom':1}
    try:
        packet=e._process([],None,False)
        assert packet['detection']['map_open']  # keep panel/map hysteresis
        assert packet['pending']=='map_uncertain' and packet['location'] is None
        assert e._settled_location is None
    finally:e._worker.shutdown(wait=False,cancel_futures=True)


def test_invalidation_fences_inflight_pose_and_preserves_capture_and_map_state():
    async def run():
        e=Engine();e.capture_enabled=True;e.map_open=True;e.matcher=object()
        e.detector=SimpleNamespace(is_open=True);e._settled_location={'old':True}
        entered=threading.Event();release=threading.Event();messages=[]
        async def broadcast(message):messages.append(message)
        e.broadcast=broadcast
        def process(*args):
            entered.set();assert release.wait(3)
            return {'detection':{'map_open':True,'score':1},'location':{'inliers':99}}
        e._process=process
        old=asyncio.create_task(e.step())
        try:
            for _ in range(100):
                if entered.is_set():break
                await asyncio.sleep(.001)
            assert entered.is_set()
            generation=e.generation
            invalidation=asyncio.create_task(e.handle_command({'v':2,'type':'app.invalidate_view'},None))
            await asyncio.sleep(.01)
            assert e.generation==generation+1
            assert messages and messages[0]['type']=='engine.location' and messages[0]['inliers']==0
            release.set();await old;await invalidation
            assert e._settled_location is None
            assert e.capture_enabled and e.map_open and e.detector.is_open
            assert not any(m.get('inliers',0)>0 for m in messages)
        finally:
            release.set();await old;e._worker.shutdown(wait=False,cancel_futures=True)
    asyncio.run(run())


def test_ui_uncertainty_keeps_previous_markers_while_map_remains_open():
    async def run():
        e=Engine();e.capture_enabled=True;e.map_open=True;e.matcher=object();e.last_location={'old':True};messages=[]
        e._process=lambda *args:{'detection':{'map_open':True,'score':.2},'pending':'map_uncertain','location':None}
        async def broadcast(message):messages.append(message)
        e.broadcast=broadcast
        try:
            await e.step()
            assert e.map_open and e.last_location == {'old':True}
            locations=[m for m in messages if m['type']=='engine.location']
            assert len(locations)==1 and locations[0].get('provisional') is True
            assert e.status_detail=='지도 화면 전환 중 · 기존 마커 유지'
            # 같은 전환 동안 중복 provisional 메시지를 보내지 않는다.
            await e.step()
            assert sum(m['type']=='engine.location' for m in messages)==1
        finally:e._worker.shutdown(wait=False,cancel_futures=True)
    asyncio.run(run())
