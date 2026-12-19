"""All OS and pixel sources are fakes. No live window enumeration/capture."""
import asyncio
import threading
from dataclasses import replace
import numpy as np
import pytest
from capture import WindowCapture, WindowState, GameRect, CaptureUnavailable
from engine_main import Engine


class Provider:
    def __init__(self):
        self.state = WindowState('window-1', 101, 'Genshin', 'wine', GameRect(-200, 40, 200, 100), True)
        self.items = [self.state]
        self.allowed = True
    def windows(self): return self.items
    def permission(self): return self.allowed


class Grabber:
    def __init__(self): self.requests = []; self.closed = False
    def grab(self, r):
        self.requests.append(r)
        a = np.zeros((r['height'] * 2, r['width'] * 2, 4), np.uint8)
        a[:] = [10, 20, 30, 255]
        return a
    def close(self): self.closed = True


def test_tracks_stable_id_move_resize_negative_origin_and_bgr(monkeypatch):
    monkeypatch.delenv('GENSHIN_OVERLAY_GUARD_NOCAPTURE', raising=False)
    p, g = Provider(), Grabber()
    cap = WindowCapture(provider=p, grabber_factory=lambda: g)
    assert cap.connect(101, '', 'window-1') is None
    image, r = cap.capture()
    assert image[0, 0].tolist() == [10, 20, 30]
    assert (r.scale_x, r.scale_y) == (2, 2)
    p.items = [replace(p.state, rect=GameRect(300, -100, 120, 80))]
    _, r = cap.capture()
    assert (r.x, r.y, r.w, r.h) == (300, -100, 120, 80)
    assert len(g.requests) == 2
    # Same PID, different window: never silently reconnect.
    p.items = [replace(p.state, window_id='window-2')]
    with pytest.raises(CaptureUnavailable, match='window_lost'): cap.capture()
    assert len(g.requests) == 2


@pytest.mark.parametrize('change,reason', [({'active': False}, 'inactive'), ({'visible': False}, 'not_visible'), ({'minimized': True}, 'minimized')])
def test_inactive_hidden_minimized_never_grab(monkeypatch, change, reason):
    monkeypatch.delenv('GENSHIN_OVERLAY_GUARD_NOCAPTURE', raising=False)
    p, g = Provider(), Grabber(); cap = WindowCapture(provider=p, grabber_factory=lambda: g)
    cap.connect(101, '', 'window-1'); p.items = [replace(p.state, **change)]
    with pytest.raises(CaptureUnavailable, match=reason): cap.capture()
    assert not g.requests
    p.items = [p.state]
    cap.capture()
    assert len(g.requests) == 1


def test_permissions_and_fixture_guard_fail_before_grab(monkeypatch):
    p, g = Provider(), Grabber(); cap = WindowCapture(provider=p, grabber_factory=lambda: g)
    cap.connect(101, '', 'window-1'); p.allowed = False
    monkeypatch.delenv('GENSHIN_OVERLAY_GUARD_NOCAPTURE', raising=False)
    with pytest.raises(CaptureUnavailable, match='permission'): cap.capture()
    monkeypatch.setenv('GENSHIN_OVERLAY_GUARD_NOCAPTURE', '1')
    with pytest.raises(RuntimeError, match='fixture'): cap.capture()
    assert not g.requests


def test_multiple_windows_need_explicit_id():
    p = Provider(); p.items.append(replace(p.state, window_id='window-2'))
    cap = WindowCapture(provider=p)
    assert cap.connect(101, '') is not None
    assert cap.connect(101, '', 'window-2') is None
    assert cap.window_id == 'window-2'


class Socket:
    def __init__(self): self.messages = []
    async def send(self, msg):
        import json
        self.messages.append(json.loads(msg))


class Detector:
    def __init__(self): self.resets = 0
    def reset(self): self.resets += 1
    def detect(self, *_): return {'map_open': True, 'method': 'template_close', 'score': 1., 'open_frames': 4, 'close_frames': 0, 'masked_regions': []}


class Matcher:
    def reset(self): pass
    def match(self, *_args, **_kw): return {'affine':[1,0,100,0,1,100], 'zoom':1, 'inliers':20,'ratio':1,'map_id':2,'floor_id':None,'layer_known':True}


def prepared_engine():
    p, g = Provider(), Grabber()
    e = Engine(lambda *_: WindowCapture(provider=p, grabber_factory=lambda: g))
    from motion_gate import MotionGate
    e.motion=MotionGate(0)  # lifecycle tests isolate start/stop from settling
    e.config = {'fps':15}; e.matcher = Matcher(); e.detector = Detector(); e.capture = e._capture_factory()
    sock = Socket(); e.clients.add(sock)
    return e, sock, p, g


def test_start_stop_and_repeated_source_preserve_selection(monkeypatch):
    monkeypatch.delenv('GENSHIN_OVERLAY_GUARD_NOCAPTURE', raising=False)
    async def case():
        e, s, p, g = prepared_engine()
        try:
            await e.handle_command({'v':2,'type':'app.select_window','pid':101,'title':'Genshin','window_id':'window-1'}, s)
            await e.step(); assert not g.requests  # selecting is not capture consent
            await e.handle_command({'v':2,'type':'app.set_source','source':'window'}, s)
            assert e.capture.window_id == 'window-1'
            await e.handle_command({'v':2,'type':'app.start_capture','source':'window'}, s)
            await e.step(); assert e.map_open and e.last_location['map_id'] == 2
            await e.handle_command({'v':2,'type':'app.stop_capture'}, s)
            n = len(g.requests); await e.step()
            assert not e.capture_enabled and len(g.requests) == n and g.closed
            assert not e.map_open and e.last_location is None
            assert any(m.get('reason') == 'stopped' and m.get('ok') is False for m in s.messages)
        finally: await e.close()
    asyncio.run(case())


def test_stop_drops_inflight_location(monkeypatch):
    monkeypatch.delenv('GENSHIN_OVERLAY_GUARD_NOCAPTURE', raising=False)
    async def case():
        e, s, _, _ = prepared_engine()
        began, release = threading.Event(), threading.Event()
        def slow(*_):
            began.set(); release.wait(timeout=3)
            return {'detection':Detector().detect(None), 'location':Matcher().match(None), 'window':None}
        e._process = slow; e.capture_enabled = True
        try:
            step = asyncio.create_task(e.step())
            while not began.is_set(): await asyncio.sleep(.005)
            stop = asyncio.create_task(e.handle_command({'v':2,'type':'app.stop_capture'}, s))
            await asyncio.sleep(.02)
            assert not e.capture_enabled
            release.set(); await asyncio.gather(step, stop)
            assert not any(m['type'] == 'engine.location' and m.get('inliers',0)>0 for m in s.messages)
        finally: release.set(); await e.close()
    asyncio.run(case())


def test_loss_and_recovery_clear_then_reopen_without_reselect(monkeypatch):
    monkeypatch.delenv('GENSHIN_OVERLAY_GUARD_NOCAPTURE', raising=False)
    async def case():
        e, s, p, _ = prepared_engine()
        try:
            await e.handle_command({'v':2,'type':'app.select_window','pid':101,'window_id':'window-1'}, s)
            await e.handle_command({'v':2,'type':'app.start_capture'}, s)
            await e.step(); assert e.last_location
            # 창이 사라진 경우(window_lost)는 복귀 장소를 알 수 없으므로 초기화한다.
            p.items = []
            await e.step(); assert e.last_location is None and not e.map_open
            p.items = [p.state]
            await e.step(); assert e.last_location and e.map_open
            seq = [m['seq'] for m in s.messages]
            assert seq == sorted(set(seq))
        finally: await e.close()
    asyncio.run(case())


@pytest.mark.parametrize('window_layer',[0,21,26])
@pytest.mark.parametrize('front_pid',[101,999])
def test_mac_adapter_uses_stable_window_ids_foreground_and_window_only_capture(monkeypatch,window_layer,front_pid):
    # Mock metadata and native image APIs: not a call to the actual WindowServer.
    import sys
    monkeypatch.setattr('platform.mac_ver', lambda: ('13.0', ('', '', ''), 'arm64'))
    from types import SimpleNamespace
    from capture import MacWindowProvider
    calls=[]
    keys=['kCGWindowLayer','kCGWindowBounds','kCGWindowOwnerPID','kCGWindowIsOnscreen','kCGWindowName','kCGWindowOwnerName','kCGWindowNumber']
    q=SimpleNamespace(**{k:k for k in keys})
    q.kCGWindowListOptionAll=0; q.kCGWindowListOptionOnScreenOnly=1; q.kCGWindowListExcludeDesktopElements=16; q.kCGNullWindowID=0
    q.kCGWindowListOptionIncludingWindow=8; q.kCGWindowImageBoundsIgnoreFraming=1
    window={'kCGWindowLayer':window_layer,'kCGWindowBounds':{'X':-100,'Y':40,'Width':200,'Height':100},'kCGWindowOwnerPID':101,'kCGWindowIsOnscreen':True,'kCGWindowName':'原神','kCGWindowOwnerName':'wine','kCGWindowNumber':77}
    q.CGWindowListCopyWindowInfo=lambda *_:[window]
    q.CGPreflightScreenCaptureAccess=lambda:False
    q.CGRectMake=lambda *a:a
    q.CGWindowListCreateImage=lambda *args:calls.append(args) or 'fake-image'
    q.CGImageGetWidth=lambda _:2; q.CGImageGetHeight=lambda _:2
    q.CGImageGetBytesPerRow=lambda _:12; q.CGImageGetBitsPerPixel=lambda _:32
    q.CGImageGetDataProvider=lambda _:'fake-provider'
    q.CGDataProviderCopyData=lambda _:bytes([10,20,30,255]*2+[0]*4)*2
    workspace=SimpleNamespace(frontmostApplication=lambda:SimpleNamespace(processIdentifier=lambda:front_pid))
    monkeypatch.setitem(sys.modules,'Quartz',q)
    monkeypatch.setitem(sys.modules,'AppKit',SimpleNamespace(NSWorkspace=SimpleNamespace(sharedWorkspace=lambda:workspace)))
    provider=MacWindowProvider(); state=provider.windows()[0]
    assert state.window_id=='77' and state.active and state.coordinate_space=='dip' and state.rect_kind=='window'
    assert not provider.permission()  # no request/permission prompt during tests
    raw=provider.grab_window(state)
    assert raw.shape==(2,2,4) and raw[0,0].tolist()==[10,20,30,255]
    assert calls[0][1:]==(8,77,1)  # INCLUDING_WINDOW + the selected window, never all displays


def test_failed_reselection_does_not_keep_previous_window_id(monkeypatch):
    monkeypatch.delenv('GENSHIN_OVERLAY_GUARD_NOCAPTURE',raising=False)
    p,g=Provider(),Grabber()
    cap=WindowCapture(provider=p,grabber_factory=lambda:g)
    assert cap.connect(101,'','window-1') is None
    assert cap.connect(999,'','missing') is not None
    assert cap.window_id is None and cap.pid is None
    with pytest.raises(CaptureUnavailable,match='window_lost'):cap.capture()
    assert not g.requests


def test_mac_focus_uses_current_space_order_instead_of_all_spaces_or_cached_workspace():
    from types import SimpleNamespace
    from capture import MacWindowProvider
    keys=['kCGWindowLayer','kCGWindowBounds','kCGWindowOwnerPID','kCGWindowIsOnscreen','kCGWindowName','kCGWindowOwnerName','kCGWindowNumber']
    q=SimpleNamespace(**{k:k for k in keys})
    q.kCGWindowListOptionAll=0;q.kCGWindowListOptionOnScreenOnly=1;q.kCGWindowListExcludeDesktopElements=16;q.kCGNullWindowID=0
    def win(pid,wid,owner,layer):return {'kCGWindowLayer':layer,'kCGWindowBounds':{'X':0,'Y':0,'Width':1000,'Height':800},'kCGWindowOwnerPID':pid,'kCGWindowIsOnscreen':True,'kCGWindowName':'原神' if owner=='wine' else 'settings','kCGWindowOwnerName':owner,'kCGWindowNumber':wid}
    game,settings=win(101,77,'wine',26),win(999,88,'Electron',0)
    q.CGWindowListCopyWindowInfo=lambda flags,_:[game,settings] if flags&1 else [settings,game]
    provider=object.__new__(MacWindowProvider);provider.q=q;provider.workspace=SimpleNamespace(frontmostApplication=lambda:SimpleNamespace(processIdentifier=lambda:999))
    states=provider.windows()
    assert next(w for w in states if w.window_id=='77').active
    assert not next(w for w in states if w.window_id=='88').active


def test_mac_provider_lists_and_prioritizes_wine_fullscreen_layer_21():
    from types import SimpleNamespace
    from capture import MacWindowProvider
    keys=['kCGWindowLayer','kCGWindowBounds','kCGWindowOwnerPID','kCGWindowIsOnscreen','kCGWindowName','kCGWindowOwnerName','kCGWindowNumber']
    q=SimpleNamespace(**{k:k for k in keys})
    q.kCGWindowListOptionAll=0;q.kCGWindowListOptionOnScreenOnly=1;q.kCGWindowListExcludeDesktopElements=16;q.kCGNullWindowID=0
    def win(pid,wid,owner,layer,width=1728,height=1117,title='원신'):
        return {'kCGWindowLayer':layer,'kCGWindowBounds':{'X':0,'Y':0,'Width':width,'Height':height},'kCGWindowOwnerPID':pid,'kCGWindowIsOnscreen':True,'kCGWindowName':title if owner=='wine' else 'Genshin Overlay','kCGWindowOwnerName':owner,'kCGWindowNumber':wid}
    game,overlay,helper=win(78352,77,'wine',21),win(999,88,'Electron',0,720,680),win(78352,99,'wine',0,500,500,'')
    q.CGWindowListCopyWindowInfo=lambda flags,_:[game,overlay,helper] if flags&1 else [overlay,game,helper]
    provider=object.__new__(MacWindowProvider);provider.q=q
    states=provider.windows()
    by_id={w.window_id:w for w in states}
    assert '77' in by_id and by_id['77'].active and by_id['77'].title=='원신'
    assert not by_id['88'].active


def test_game_candidates_do_not_include_browser_titles_or_small_untitled_wine_helpers():
    from capture import looks_like_game
    assert not looks_like_game('원신 공략','Google Chrome')
    assert not looks_like_game('wine.ts — genshin_overlay','Visual Studio Code')
    assert looks_like_game('原神','GenshinImpact.exe')
    p=Provider();p.items=[p.state,replace(p.state,window_id='helper',title='',rect=GameRect(0,0,500,500))]
    assert [w['window_id'] for w in WindowCapture(provider=p).list_windows()]==['window-1']


def test_continuous_capture_closes_on_inactivity_and_permission_revocation(monkeypatch):
    monkeypatch.delenv('GENSHIN_OVERLAY_GUARD_NOCAPTURE',raising=False)
    class StreamingProvider(Provider):
        def __init__(self):super().__init__();self.closed=0;self.grabs=0
        def grab_window(self,state):self.grabs+=1;return np.ones((100,200,4),np.uint8)
        def close(self):self.closed+=1
    p=StreamingProvider();c=WindowCapture(provider=p);c.connect(101,'','window-1');c.capture()
    p.items=[replace(p.state,active=False)]
    with pytest.raises(CaptureUnavailable):c.capture()
    assert p.closed==1 and p.grabs==1
    p.items=[p.state];c.capture();p.allowed=False
    with pytest.raises(CaptureUnavailable):c.capture()
    assert p.closed==2 and p.grabs==2


def test_isolated_capture_falls_back_to_composited_screen(monkeypatch):
    monkeypatch.delenv('GENSHIN_OVERLAY_GUARD_NOCAPTURE',raising=False)
    class RefusingProvider(Provider):
        allow_composited_fallback=True
        def grab_window(self,state):raise RuntimeError('print_window_failed')
    p,g=RefusingProvider(),Grabber()
    cap=WindowCapture(provider=p,screen_grabber_factory=lambda:g)
    assert cap.connect(101,'','window-1') is None
    image,r=cap.capture()
    assert len(g.requests)==1
    assert image[0,0].tolist()==[10,20,30]
    assert 'print_window_failed' in cap.last_isolated_error
    assert (r.scale_x,r.scale_y)==(2,2)


def test_isolated_capture_failure_is_fatal_without_opt_in(monkeypatch):
    monkeypatch.delenv('GENSHIN_OVERLAY_GUARD_NOCAPTURE',raising=False)
    class RefusingProvider(Provider):
        def grab_window(self,state):raise RuntimeError('print_window_failed')
    p,g=RefusingProvider(),Grabber()
    cap=WindowCapture(provider=p,screen_grabber_factory=lambda:g)
    assert cap.connect(101,'','window-1') is None
    with pytest.raises(CaptureUnavailable,match='print_window_failed'):cap.capture()
    assert not g.requests


def test_isolated_capture_success_skips_composited(monkeypatch):
    monkeypatch.delenv('GENSHIN_OVERLAY_GUARD_NOCAPTURE',raising=False)
    class IsolatedProvider(Provider):
        allow_composited_fallback=True
        def grab_window(self,state):
            a=np.zeros((100,200,4),np.uint8)
            a[:]=[10,20,30,255]
            return a
    p,g=IsolatedProvider(),Grabber()
    cap=WindowCapture(provider=p,screen_grabber_factory=lambda:g)
    assert cap.connect(101,'','window-1') is None
    image,r=cap.capture()
    assert not g.requests
    assert image.shape==(100,200,3) and image[0,0].tolist()==[10,20,30]
    assert (r.scale_x,r.scale_y)==(1,1)
    assert cap.last_isolated_error is None


@pytest.mark.parametrize('change, reason', [
    ({'minimized': True}, 'minimized'),
    ({'active': False}, 'inactive'),
    ({'visible': False}, 'not_visible'),
])
def test_transient_capture_loss_preserves_map_and_minimap_state_and_resumes_immediately(monkeypatch, change, reason):
    """최소화·비활성·창 숨김은 상태 초기화가 아니라 일시정지다.

    복귀 첫 프레임에서 큰 지도 열림 상태·마커 위치·미니맵 추적/보정 기준이
    그대로 이어져 4프레임 재인식이나 큰 지도 재방문 없이 즉시 표시된다.
    """
    monkeypatch.delenv('GENSHIN_OVERLAY_GUARD_NOCAPTURE', raising=False)
    async def case():
        e, s, p, _ = prepared_engine()
        try:
            await e.handle_command({'v':2,'type':'app.select_window','pid':101,'window_id':'window-1'}, s)
            await e.handle_command({'v':2,'type':'app.start_capture'}, s)
            await e.step()
            assert e.map_open and e.last_location
            # 앱이 바로 이어 쓸 미니맵/보정 상태를 만들어 둔다.
            e.minimap.dx, e.minimap.dy = 12.5, -4.0
            e.minimap.session = 7
            e.minimap.visible = True
            e.minimap.prev_gray = np.zeros((8, 8), np.uint8)
            e.minimap_calibrator.reference = {'sentinel': 'map-frame'}
            detector_resets = e.detector.resets
            before = list(s.messages)

            p.items = [replace(p.state, **change)]
            await e.step()
            assert e._suspended and e.map_open and e.last_location is not None
            assert e.minimap_calibrator.reference == {'sentinel': 'map-frame'}
            assert e.minimap.dx == 12.5 and e.minimap.dy == -4.0
            assert any(m.get('type') == 'engine.game_window' and m.get('reason') == reason
                       and m.get('ok') is False for m in s.messages[len(before):])
            # 일시정지 동안 '지도 닫힘' 검출을 방송하지 않는다.
            assert not any(m.get('type') == 'engine.detection' for m in s.messages[len(before):])

            before = list(s.messages)
            p.items = [p.state]
            await e.step()
            assert not e._suspended and e.map_open and e.last_location is not None
            assert e.minimap_calibrator.reference == {'sentinel': 'map-frame'}
            resumed = s.messages[len(before):]
            # 창 메시지와 검출 상태를 강제로 다시 보내 앱이 즉시 오버레이를 켠다.
            assert any(m.get('type') == 'engine.game_window' and m.get('ok') is True for m in resumed)
            assert any(m.get('type') == 'engine.detection' and m.get('map_open') is True and m.get('resumed') is True for m in resumed)
            assert e.detector.resets == detector_resets
        finally: await e.close()
    asyncio.run(case())


def test_window_loss_still_resets_and_clears_state(monkeypatch):
    """창이 사라진 경우(window_lost)는 기존처럼 초기화한다."""
    monkeypatch.delenv('GENSHIN_OVERLAY_GUARD_NOCAPTURE', raising=False)
    async def case():
        e, s, p, _ = prepared_engine()
        try:
            await e.handle_command({'v':2,'type':'app.select_window','pid':101,'window_id':'window-1'}, s)
            await e.handle_command({'v':2,'type':'app.start_capture'}, s)
            await e.step()
            e.minimap_calibrator.reference = {'sentinel': 'map-frame'}
            p.items = []
            await e.step()
            assert not e._suspended and not e.map_open and e.last_location is None
            assert e.minimap_calibrator.reference is None
            assert any(m.get('type') == 'engine.game_window' and m.get('reason') == 'window_lost'
                       for m in s.messages)
        finally: await e.close()
    asyncio.run(case())


def test_window_lost_after_minimize_keeps_map_state(monkeypatch):
    """macOS가 최소화 창을 잠시 뒤 window_lost로 보고해도 같은 공백으로 본다.

    이 경로에서 상태를 지우면 앱이 복귀 직후 큰 지도 대신 미니맵 마커를
    표시한다. 최소화로 이미 일시정지된 뒤의 window_lost는 상태를 보존해야 한다.
    """
    monkeypatch.delenv('GENSHIN_OVERLAY_GUARD_NOCAPTURE', raising=False)
    async def case():
        e, s, p, _ = prepared_engine()
        try:
            await e.handle_command({'v':2,'type':'app.select_window','pid':101,'window_id':'window-1'}, s)
            await e.handle_command({'v':2,'type':'app.start_capture'}, s)
            await e.step()
            assert e.map_open and e.last_location
            e.minimap_calibrator.reference = {'sentinel': 'map-frame'}
            detector_resets = e.detector.resets

            p.items = [replace(p.state, minimized=True)]
            await e.step()
            assert e._suspended and e.map_open
            before = len(s.messages)

            # 최소화된 창이 OS 창 목록에서 빠져 window_lost가 온다.
            p.items = []
            await e.step()
            assert e._suspended and e.map_open and e.last_location is not None
            assert e.minimap_calibrator.reference == {'sentinel': 'map-frame'}
            assert e.detector.resets == detector_resets
            assert not any(m.get('type') == 'engine.detection' for m in s.messages[before:])

            p.items = [p.state]
            await e.step()
            assert not e._suspended and e.map_open and e.last_location is not None
            assert any(m.get('type') == 'engine.detection' and m.get('map_open') is True
                       and m.get('resumed') is True for m in s.messages[before:])
            assert e.detector.resets == detector_resets
        finally: await e.close()
    asyncio.run(case())


def test_minimize_preserves_minimap_calibration_when_big_map_is_closed(monkeypatch):
    """미니맵 추적 중 최소화해도 자동 보정 기준을 지우지 않는다(재방문 불필요)."""
    monkeypatch.delenv('GENSHIN_OVERLAY_GUARD_NOCAPTURE', raising=False)
    async def case():
        e, s, p, _ = prepared_engine()
        try:
            await e.handle_command({'v':2,'type':'app.select_window','pid':101,'window_id':'window-1'}, s)
            await e.handle_command({'v':2,'type':'app.start_capture'}, s)
            await e.step()
            # 큰 지도가 닫혀 미니맵 추적 중인 상태를 흉내 낸다.
            e.map_open = False
            e.last_location = None
            e.detector.detect = lambda *_a, **_k: {
                'map_open': False, 'method': 'template_anchors', 'score': 0.,
                'open_frames': 0, 'close_frames': 0, 'masked_regions': [],
            }
            e.minimap.dx, e.minimap.dy = 31.0, -7.0
            e.minimap.session = 9
            e.minimap.visible = True
            e.minimap_calibrator.reference = {'sentinel': 'minimap-reference'}
            p.items = [replace(p.state, minimized=True)]
            await e.step()
            assert e._suspended
            assert e.minimap_calibrator.reference == {'sentinel': 'minimap-reference'}
            assert (e.minimap.dx, e.minimap.dy, e.minimap.session) == (31.0, -7.0, 9)
            p.items = [p.state]
            await e.step()
            assert not e._suspended
            assert e.minimap_calibrator.reference == {'sentinel': 'minimap-reference'}
            assert (e.minimap.dx, e.minimap.dy, e.minimap.session) == (31.0, -7.0, 9)
        finally: await e.close()
    asyncio.run(case())


def test_blank_capture_during_resume_keeps_map_and_minimap_state(monkeypatch):
    """복귀 직후 한 프레임 빈 캡처가 와도 지도/미니맵 상태를 초기화하지 않는다."""
    monkeypatch.delenv('GENSHIN_OVERLAY_GUARD_NOCAPTURE', raising=False)
    async def case():
        e, s, p, g = prepared_engine()
        original_grab = g.grab
        try:
            await e.handle_command({'v':2,'type':'app.select_window','pid':101,'window_id':'window-1'}, s)
            await e.handle_command({'v':2,'type':'app.start_capture'}, s)
            await e.step()
            e.minimap_calibrator.reference = {'sentinel': 'map-frame'}
            p.items = [replace(p.state, minimized=True)]
            await e.step()
            assert e._suspended and e.map_open and e.last_location is not None

            before = list(s.messages)
            p.items = [p.state]
            def blank(_rect): raise RuntimeError('print_window_blank')
            g.grab = blank
            await e.step()
            assert e._suspended and e.map_open and e.last_location is not None
            assert e.minimap_calibrator.reference == {'sentinel': 'map-frame'}
            assert not any(m.get('type') == 'engine.detection' for m in s.messages[len(before):])

            g.grab = original_grab
            await e.step()
            assert not e._suspended and e.map_open and e.last_location is not None
        finally:
            await e.close()
    asyncio.run(case())
