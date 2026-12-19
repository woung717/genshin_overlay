import cv2
import numpy as np
from motion_gate import MotionGate, MotionState, make_map_view, same_map_view


def scene():
    rng=np.random.default_rng(18)
    return cv2.GaussianBlur(rng.integers(0,256,(480,800,3),dtype=np.uint8),(9,9),0)


def test_requires_new_unchanged_frame_and_only_20ms_not_100ms():
    gate=MotionGate();f=scene()
    assert not gate.observe(f,now=0).stable
    assert not gate.observe(f,now=.01).stable
    assert gate.observe(f,now=.021).stable
    assert gate.observe(f,now=10).stable


def test_pan_and_zoom_reset_settling_immediately():
    gate=MotionGate();f=scene();gate.observe(f,now=0);assert gate.observe(f,now=.05).stable
    motion=cv2.getRotationMatrix2D((400,240),0,1.04);motion[:,2]+=[25,7]
    shifted=cv2.warpAffine(f,motion,(800,480))
    moved=gate.observe(shifted,now=.06)
    assert moved.changed and not moved.stable
    assert not gate.observe(shifted,now=.07).stable
    assert gate.observe(shifted,now=.101).stable


def test_hud_and_local_animated_icon_do_not_restart_settling():
    gate=MotionGate();f=scene();gate.observe(f,now=0)
    animated=f.copy();animated[:60]=255;animated[:,-90:]=0;animated[250:260,400:410]=255
    assert gate.observe(animated,now=.05).stable


def test_mask_change_and_slow_cumulative_drift_invalidate():
    gate=MotionGate();f=scene();gate.observe(f,now=0);assert gate.observe(f,now=.05).stable
    changes=[]
    for i in range(1,15):
        shifted=cv2.warpAffine(f,np.float32([[1,0,i],[0,1,0]]),(800,480))
        changes.append(gate.observe(shifted,now=.05+i*.02).changed)
    assert any(changes)
    assert not gate.observe(f,[{'x':200,'y':100,'width':100,'height':100}],now=1).stable


class CountingMatcher:
    def __init__(self):self.calls=0
    def reset(self):pass
    def match(self,*args,**kwargs):
        self.calls+=1
        return {'affine':[1,0,100,0,1,100],'zoom':1,'inliers':30,'ratio':1,'map_id':2,'floor_id':None,'layer_known':True,'mode':'sift'}


def process_engine(monkeypatch,frames):
    from types import SimpleNamespace
    from engine_main import Engine
    clock=[0.]
    monkeypatch.setattr('engine_main.time.monotonic',lambda:clock[0])
    e=Engine();e.source='fixture';e.matcher=CountingMatcher()
    e.detector=SimpleNamespace(detect=lambda *args:{'map_open':True,'score':1,'masked_regions':[]})
    e._fixture_iter=iter([{}]*30)
    e.fixture=SimpleNamespace(make_frame=lambda _:frames.pop(0))
    return e,clock


def test_engine_does_no_matching_while_moving_and_matches_once_when_settled(monkeypatch):
    f=scene();shifted=cv2.warpAffine(f,np.float32([[1,0,25],[0,1,0]]),(800,480))
    frames=[f,f,f,shifted,shifted,shifted]
    e,clock=process_engine(monkeypatch,frames)
    try:
        assert e._process([],None,False)['pending']=='moving';assert e.matcher.calls==0
        clock[0]=.041;assert e._process([],None,False)['location'];assert e.matcher.calls==1
        clock[0]=.10;assert e._process([],None,False)['unchanged'];assert e.matcher.calls==1
        clock[0]=.11;assert e._process([],None,False)['pending']=='moving';assert e.matcher.calls==1
        clock[0]=.151;assert e._process([],None,False)['location'];assert e.matcher.calls==2
        clock[0]=10;assert e._process([],None,False)['unchanged'];assert e.matcher.calls==2
    finally:e._worker.shutdown(wait=False,cancel_futures=True)


def test_movement_during_matching_discards_result_instead_of_publishing_old_pins(monkeypatch):
    from types import SimpleNamespace
    f=scene();moved=cv2.warpAffine(f,np.float32([[1,0,25],[0,1,0]]),(800,480))
    e,clock=process_engine(monkeypatch,[]);e.source='window'
    frames=[f,f,moved]
    message={'content_rect':{'x':0,'y':0,'width':800,'height':480},'ok':True}
    e.capture=SimpleNamespace(provider=SimpleNamespace(isolated=True),state=SimpleNamespace(message=lambda:dict(message)),capture=lambda:(frames.pop(0),None))
    try:
        assert e._process([],None,False)['pending']=='moving'
        clock[0]=.041
        packet=e._process([],None,False)
        assert e.matcher.calls==1
        assert packet['pending']=='moving' and packet['location'] is None
        assert e._settled_location is None
    finally:e._worker.shutdown(wait=False,cancel_futures=True)


def test_movement_hides_pins_without_closing_map_and_static_frames_dont_republish(monkeypatch):
    import asyncio
    from engine_main import Engine
    async def run():
        e=Engine();e.matcher=CountingMatcher();e.capture_enabled=True;e.map_open=True
        e.last_location={'old':True};messages=[]
        async def broadcast(m):messages.append(m)
        e.broadcast=broadcast
        packet={'detection':{'map_open':True,'score':1},'location':None,'pending':'moving'}
        e._process=lambda *_:packet
        try:
            await e.step();assert e.map_open and e.last_location is None
            assert any(m.get('type')=='engine.location' and m.get('layer_known') is False for m in messages)
            packet={'detection':{'map_open':True,'score':1},'location':e.matcher.match(None),'captured_at':123}
            await e.step();assert e.last_location
            count=sum(m.get('type')=='engine.location' for m in messages)
            packet={**packet,'unchanged':True}
            await e.step();assert sum(m.get('type')=='engine.location' for m in messages)==count
        finally:await e.close()
    asyncio.run(run())


def test_resolution_change_invalidates_even_when_normalized_image_is_identical():
    gate=MotionGate();f=scene();gate.observe(f,now=0);assert gate.observe(f,now=.05).stable
    resized=cv2.resize(f,(1600,960))
    state=gate.observe(resized,now=.1)
    assert state.changed and not state.stable


def weather(frame, step):
    # Static terrain with independently moving flakes and a broad fog layer.
    h,w=frame.shape[:2];rng=np.random.default_rng(41)
    yy,xx=np.mgrid[:h,:w]
    fog=18+12*np.sin(xx/w*5+step*.7)+9*np.cos(yy/h*4-step*.4)
    out=np.clip(frame.astype(np.float32)*.85+fog[:,:,None],0,255).astype(np.uint8)
    for x,y,radius in rng.integers([0,0,2],[w,h,5],(160,3)):
        cv2.circle(out,((int(x)+step*9)%w,(int(y)+step*13)%h),int(radius),(235,240,245),-1)
    return out


def test_snow_and_moving_fog_preserve_stationary_terrain_without_repeated_refresh():
    f=scene();gate=MotionGate();gate.observe(weather(f,0),now=0)
    states=[gate.observe(weather(f,i),now=i*.05) for i in range(1,121)]
    assert all(s.stable and not s.changed for s in states)


def test_actual_pan_and_zoom_are_detected_despite_weather():
    f=scene();gate=MotionGate();gate.observe(weather(f,0),now=0)
    assert gate.observe(weather(f,1),now=.05).stable
    transform=cv2.getRotationMatrix2D((400,240),0,1.03);transform[:,2]+=[18,5]
    moved=cv2.warpAffine(f,transform,(800,480))
    assert not gate.observe(weather(moved,2),now=.06).stable
    assert gate.observe(weather(moved,3),now=.11).stable


def test_dense_fog_that_hides_terrain_cannot_confirm_static_pose():
    gate=MotionGate();f=scene();gate.observe(f,now=0);assert gate.observe(f,now=.05).stable
    hidden=np.full_like(f,190)
    assert not gate.observe(hidden,now=.06).stable
    assert not gate.observe(hidden,now=.11).stable


def test_weather_does_not_cause_engine_to_rematch_cached_position(monkeypatch):
    f=scene();frames=[weather(f,i) for i in range(8)]
    e,clock=process_engine(monkeypatch,frames)
    try:
        assert e._process([],None,False)['pending']=='moving'
        clock[0]=.05;assert e._process([],None,False)['location'];assert e.matcher.calls==1
        for i in range(2,8):
            clock[0]=i*.05
            assert e._process([],None,False)['unchanged']
        assert e.matcher.calls==1
    finally:e._worker.shutdown(wait=False,cancel_futures=True)


def test_same_map_view_holds_weather_but_rejects_real_pan_and_zoom():
    f=scene();view=make_map_view(weather(f,0))
    for step in (1,2):
        current=weather(f,step)
        ok=same_map_view(view,current)
        if not ok:
            import math
            from motion_gate import _frame_features,_large_unmatched_edge,STATIC_EDGE_LOW,STATIC_EDGE_HIGH
            ct,ch=_frame_features(current)
            ref=view.texture.astype(np.float32);cur=ct.astype(np.float32)
            win=cv2.createHanningWindow((cur.shape[1],cur.shape[0]),cv2.CV_32F)
            shift,response=cv2.phaseCorrelate(ref,cur,win)
            r=ref.ravel();c=cur.ravel();rm=float(r.mean());cm=float(c.mean())
            score=float(((r-rm)*(c-cm)).sum())/math.sqrt(float(((r-rm)**2).sum())*float(((c-cm)**2).sum()))
            edges=_large_unmatched_edge(view.edges,cv2.Canny(ct,STATIC_EDGE_LOW,STATIC_EDGE_HIGH),200)
            chroma=[_large_unmatched_edge(a,b) for a,b in zip(view.chroma_edges,tuple(cv2.Canny(x,60,120) for x in ch))]
            raise AssertionError(f'weather step={step} shift={shift} norm={math.hypot(*shift):.3f} response={response:.3f} score={score:.3f} edge={edges} chroma={chroma}')
    assert not same_map_view(view,cv2.warpAffine(weather(f,1),np.float32([[1,0,30],[0,1,0]]),(800,480)))
    assert not same_map_view(view,cv2.warpAffine(weather(f,1),cv2.getRotationMatrix2D((400,240),0,1.03),(800,480)))


def test_engine_holds_last_location_when_motion_is_only_weather_uncertainty(monkeypatch):
    class FakeMotion:
        def __init__(self):self.calls=0;self.frame=None
        def reset(self):pass
        def observe(self,*args,**kwargs):
            self.frame=args[0]
            states=[MotionState(True,False,0),MotionState(False,True,1,'structure'),MotionState(False,True,2,'structure')]
            state=states[min(self.calls,len(states)-1)];self.calls+=1
            return state
        def live_view(self):return make_map_view(self.frame)
    f=scene();moved=cv2.warpAffine(f,np.float32([[1,0,25],[0,1,0]]),(800,480))
    e,clock=process_engine(monkeypatch,[f,f,moved])
    e.motion=FakeMotion()
    try:
        first=e._process([],None,False)
        assert first['location'] and e.matcher.calls==1
        e.map_open=True  # 실제 step()은 첫 프레임 뒤 map_open을 갱신한다.
        # 게이트가 구조 변화로 흔들려도 실제 화면이 같으면 기존 위치 유지.
        clock[0]=.05
        held=e._process([],None,False)
        assert held['unchanged'] and held['location'] and e.matcher.calls==1
        # 실제 지도 이동은 보류하지 않고 기존 위치를 버린다.
        clock[0]=.10
        moving=e._process([],None,False)
        assert moving['pending']=='moving' and e.matcher.calls==1
    finally:e._worker.shutdown(wait=False,cancel_futures=True)


def test_switching_extracted_floor_layers_invalidates_stationary_cache():
    from pathlib import Path
    import json,pytest
    from fixture_source import FixtureSource
    base=Path(__file__).resolve().parents[2]/'game-data'
    if not (base/'data/floors.json').exists():pytest.skip('game-data floor assets unavailable')
    layer=next(f for f in json.loads((base/'data/floors.json').read_text(encoding='utf-8')) if f['id']==372)
    x0,y0,x1,y1=layer['rect'];center=[(x0+x1)/2,(y0+y1)/2]
    fixture=FixtureSource('',str(base/'teyvat_full_map.png'),str(base/'templates'),None)
    entry={'scene':'map_open','w':1280,'h':720,'zoom':2.,'center_atlas':center}
    a=fixture.make_frame({**entry,'floor_id':372});b=fixture.make_frame({**entry,'floor_id':373})
    gate=MotionGate();gate.observe(a,now=0);assert gate.observe(a,now=.05).stable
    assert not gate.observe(b,now=.06).stable
    # 날씨 보류 판단도 층 전환은 거부해야 한다(색상 윤곽 변화).
    assert not same_map_view(make_map_view(a),b)


def test_default_settling_accepts_20ms_without_waiting_40ms():
    gate=MotionGate();f=scene();gate.observe(f,now=0)
    assert not gate.observe(f,now=.019).stable
    assert gate.observe(f,now=.021).stable
