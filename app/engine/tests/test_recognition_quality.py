from pathlib import Path
import cv2
import numpy as np
import pytest
from detector import MapUiDetector, make_mask
from matcher import fit_pairs, AtlasMatcher, FloorResolver

BASE = Path(__file__).resolve().parents[2] / 'game-data'


def controls(frame, *, close=True, zoom=True, scale=1):
    h,w = frame.shape[:2]
    spots=[('map_close',close,int(w*.87),int(h*.06)),('map_zoom_top',zoom,int(w*.019),int(h*.414)),('map_zoom_bottom',zoom,int(w*.019),int(h*.569))]
    for name, yes, x,y in spots:
        if yes:
            t=cv2.imread(str(BASE/'templates'/f'{name}.png'))
            t=cv2.resize(t,None,fx=scale,fy=scale)
            th,tw=t.shape[:2];frame[y:y+th,x:x+tw]=t
    return frame


def test_close_alone_or_controls_in_minimap_not_map():
    d=MapUiDetector(str(BASE/'templates'))
    a=controls(np.zeros((1080,1920,3),np.uint8),zoom=False)
    for _ in range(6): assert not d.detect(a)['map_open']
    b=np.zeros_like(a)
    t=cv2.imread(str(BASE/'templates/map_close.png'));b[100:128,100:128]=t
    for _ in range(6): assert not d.detect(b)['map_open']


def _paste(frame, name, x_frac, y_frac):
    h, w = frame.shape[:2]
    t = cv2.imread(str(BASE/'templates'/f'{name}.png'))
    th, tw = t.shape[:2]
    x, y = int(w*x_frac), int(h*y_frac)
    frame[y:y+th, x:x+tw] = t
    return frame


def test_world_compass_vetoes_map_anchors_on_gameplay():
    # 게임플레이 HUD 우상단 나침반(world_compass)이 보이면 지도 앵커가 함께
    # 걸려도 게임 화면으로 확정한다. 앵커만으로는 애매한 점수가 왔다갔다 했다.
    world = _paste(np.zeros((1080, 1920, 3), np.uint8), 'world_compass', .739, .016)
    d = MapUiDetector(str(BASE/'templates'))
    for _ in range(6):
        det = d.detect(world)
        assert not det['map_open']
    assert det['evidence']['world_compass']['score'] >= d.world_score_required
    # 월드 확정 시 나머지 앵커 스윕은 생략한다(판정에 영향이 없는 최적화).
    assert 'map_zoom_top' not in det['evidence'] and 'map_close' not in det['evidence']

    both = controls(world.copy())
    fresh = MapUiDetector(str(BASE/'templates'))
    for _ in range(6):
        assert not fresh.detect(both)['map_open']

    # 지도 열림으로 확정된 뒤에도 월드 나침반이 나타나면 닫힘 지지로 취급해
    # close_frames_required 프레임 안에 닫힌다.
    d2 = MapUiDetector(str(BASE/'templates')); d2.open_frames_required = 1
    opened = controls(np.zeros((1080, 1920, 3), np.uint8))
    assert d2.detect(opened)['map_open']
    for _ in range(d2.close_frames_required):
        det = d2.detect(both)
    assert not det['map_open'] and det['score'] < d2.close_score_required
    assert det['evidence']['world_compass']['score'] >= d2.world_score_required


def test_menu_back_button_detects_menu_screen():
    # ESC·전체화면 메뉴의 좌상단 뒤로가기 버튼(menu_back)이 보이면 메뉴 화면이다.
    # 게임/지도 어느 쪽도 아닌 화면이라 엔진이 미니맵 마커를 숨기는 데 쓴다.
    frame = np.zeros((2234, 3456, 3), np.uint8)
    t = cv2.imread(str(BASE/'templates/menu_back.png'))
    t = cv2.resize(t, (112, 112), interpolation=cv2.INTER_CUBIC)
    frame[28:140, 28:140] = t
    d = MapUiDetector(str(BASE/'templates'))
    det = d.detect(frame)
    assert det['menu_open'] is True
    assert det['evidence']['menu_back']['score'] >= d.menu_score_required
    assert not det['map_open']

    wrong = np.zeros_like(frame)
    wrong[1800:1912, 2900:3012] = t
    det2 = MapUiDetector(str(BASE/'templates')).detect(wrong)
    assert det2['menu_open'] is False


def test_close_button_alone_detects_fullscreen_menu():
    # 캐릭터·인벤토리 화면의 우상단 X(map_close)만 있고 줌 버튼이 없으면
    # 지도가 아닌 전체화면 메뉴다. 엔진이 마커를 숨기고 복귀 시 가드
    # 대조로 위치를 복원한다.
    frame = _paste(np.zeros((1080, 1920, 3), np.uint8), 'map_close', .87, .06)
    d = MapUiDetector(str(BASE/'templates'))
    det = d.detect(frame)
    assert det['menu_open'] is True
    assert not det['map_open']
    assert det['evidence']['map_close']['score'] >= d.menu_score_required


def test_map_zoom_and_close_are_the_only_map_evidence():
    # 지도 증거는 닫기 X와 왼쪽 확대/축소 버튼 두 개뿐이다. 나침반 별은
    # 더 이상 찾지 않고, 줌 버튼은 왼쪽 스트립 외 위치에서는 세지 않는다.
    d = MapUiDetector(str(BASE/'templates')); d.open_frames_required = 1
    with_star = _paste(_paste(np.zeros((1080, 1920, 3), np.uint8), 'map_close', .87, .06), 'map_star', .945, .925)
    for _ in range(4):
        det = d.detect(with_star)
        assert not det['map_open']
    assert 'map_star' not in det['evidence']

    wrong_place = _paste(_paste(np.zeros((1080, 1920, 3), np.uint8), 'map_close', .87, .06), 'map_zoom_top', .94, .6)
    det = d.detect(wrong_place)
    assert not det['map_open']
    assert det['evidence']['map_zoom_top']['score'] < d.close_score_required

    opened = controls(np.zeros((1080, 1920, 3), np.uint8))
    det = d.detect(opened)
    assert det['evidence']['map_zoom_top']['score'] >= d.open_score_required
    assert det['map_open']

    zoom_only = controls(np.zeros((1080, 1920, 3), np.uint8), close=False)
    d2 = MapUiDetector(str(BASE/'templates')); d2.open_frames_required = 1
    for _ in range(4):
        assert not d2.detect(zoom_only)['map_open']


def test_map_panel_close_counts_as_close_evidence():
    # 상세 패널이 열리면 일반 닫기 X 대신 패널 머리글의 반전 X가 보인다.
    # 반전 X + 왼쪽 줌 버튼이면 지도 화면으로 판단한다.
    d = MapUiDetector(str(BASE/'templates')); d.open_frames_required = 1
    frame = np.full((1080, 1920, 3), 90, np.uint8)
    frame[:, int(1920*.74):] = 230                       # 밝은 패널 본체
    frame[:int(1080*.07), int(1920*.74):] = 60           # 어두운 패널 머리글
    glyph = cv2.imread(str(BASE/'templates/map_close.png'), cv2.IMREAD_GRAYSCALE)
    frame[int(1080*.02):int(1080*.02)+glyph.shape[0], int(1920*.94):int(1920*.94)+glyph.shape[1]] = (255-glyph)[:,:,None]
    _paste(frame, 'map_zoom_top', .019, .414)
    det = d.detect(frame)
    assert det['evidence']['panel_close']['score'] >= d.open_score_required
    assert det['method'] == 'template_panel'
    assert det['map_open']


def test_quick_close_uses_cached_world_compass():
    # 월드 나침반 캐시는 지도 열림 detect가 지우지 않으므로, 앵커가 남아 있는
    # 전환 프레임에서도 quick_close가 즉시 닫힘으로 판단한다.
    d = MapUiDetector(str(BASE/'templates')); d.open_frames_required = 1
    world = _paste(np.zeros((1080, 1920, 3), np.uint8), 'world_compass', .739, .016)
    d.detect(world)
    opened = controls(np.zeros((1080, 1920, 3), np.uint8))
    assert d.detect(opened)['map_open']
    both = controls(world.copy())
    assert d.quick_close(both)
    assert not d.quick_close(opened)


def test_masks_really_exclude_anchor_and_reset_each_frame():
    d=MapUiDetector(str(BASE/'templates'));d.open_frames_required=1
    a=controls(np.zeros((1080,1920,3),np.uint8))
    assert d.detect(a)['map_open']
    d.reset()
    assert not d.detect(a,[{'x':1500,'y':0,'width':420,'height':1080}])['map_open']
    assert d.detect(a)['map_open']
    # Returned regions cannot accumulate indefinitely across frames.
    for _ in range(8): assert len(d.detect(a)['masked_regions']) <= 4


def test_hysteresis_requires_consecutive_frames():
    d=MapUiDetector(str(BASE/'templates'));d.open_frames_required=3
    d._update_streaks(.99);d._update_streaks(.74);d._update_streaks(.99);d._update_streaks(.99)
    assert not d.is_open
    d._update_streaks(.99);assert d.is_open


def test_small_corner_match_and_rotation_or_bad_scale_rejected():
    rng=np.random.default_rng(23)
    src=rng.uniform([10,10],[170,170],(40,2)).astype(np.float32)
    dst=src*.5+[10000,4000]
    assert fit_pairs(src,dst,1920,1080) is None
    src=rng.uniform([10,10],[1910,1070],(40,2)).astype(np.float32)
    dst=src*.5+[10000,4000]
    assert fit_pairs(src,dst,1920,1080) is not None
    a=cv2.getRotationMatrix2D((0,0),30,.5)
    assert fit_pairs(src,cv2.transform(src.reshape(-1,1,2),a).reshape(-1,2),1920,1080) is None


def test_invalid_index_never_unpickles_or_accepts_bad_schema(tmp_path):
    p=tmp_path/'bad.npz';np.savez(p,stamp=[1],pts=np.zeros((2,2)),des=np.zeros((2,32)))
    with pytest.raises(ValueError): AtlasMatcher(p)


def test_atlas_regions_unknown_and_ambiguous_fail_closed():
    m=object.__new__(AtlasMatcher)
    m.regions=[{'map_id':2,'rect':[0,0,100,100]},{'map_id':7,'rect':[90,90,200,200]}]
    assert m._map_id({'center_atlas':[50,50]}) == 2
    assert m._map_id({'center_atlas':[95,95]}) is None
    assert m._map_id({'center_atlas':[300,300]}) is None


def test_floor_identity_uses_features_not_first_overlapping_rect(tmp_path):
    # Same coordinate rect, wholly different floor images. Render the second
    # candidate; the first rect must never win simply through list order.
    rng=np.random.default_rng(42)
    imgs=[]
    for _ in range(2):
        img=np.zeros((400,600,4),np.uint8);img[:,:,3]=255
        for j in range(150):
            p=tuple(rng.integers([10,10],[590,390]).tolist())
            cv2.circle(img,p,int(rng.integers(2,9)),tuple(int(v) for v in rng.integers(50,255,3))+(255,),-1)
        imgs.append(img)
    import json
    f=[{'id':1,'group_id':11,'rect':[1000,1000,1600,1400]}, {'id':2,'group_id':11,'rect':[1000,1000,1600,1400]}]
    (tmp_path/'floors.json').write_text(json.dumps(f))
    for i,img in enumerate(imgs): cv2.imwrite(str(tmp_path/f'{i+1}.png'),img)
    sift=cv2.SIFT_create(nfeatures=2000)
    gray=cv2.cvtColor(imgs[1][:,:,:3],cv2.COLOR_BGR2GRAY)
    kp,des=sift.detectAndCompute(gray,None)
    resolver=FloorResolver(tmp_path/'floors.json',tmp_path,sift)
    result=resolver.resolve(np.float32([k.pt for k in kp]),des,{'center_atlas':[1300,1200]},600,400)
    assert result and result['floor_id']==2
    # Identical overlapping floors are ambiguous, not first-in-list.
    cv2.imwrite(str(tmp_path/'1.png'),imgs[1]);resolver.cache.clear()
    result=resolver.resolve(np.float32([k.pt for k in kp]),des,{'center_atlas':[1300,1200]},600,400)
    assert result['ambiguous'] is True


def test_user_supplied_map_file_detects_and_locates_teyvat():
    # This fixture is user-supplied and stays outside app packages. No screen IO.
    image=BASE.parents[1]/'screenshot-map.png'
    if not image.exists(): pytest.skip('user screenshot not present')
    frame=cv2.imread(str(image))
    d=MapUiDetector(str(BASE/'templates'));d.open_frames_required=1
    det=d.detect(frame)
    assert det['map_open'] and det['score'] >= .78
    import json
    regions=json.loads((Path(__file__).parents[1]/'map_regions.json').read_text(encoding='utf-8'))['regions']
    m=AtlasMatcher(BASE/'data/map_index.npz',BASE/'data/floor_index.npz',regions=regions,enable_flow=False)
    result=m.match(frame,det['masked_regions'])
    assert result and result['map_id']==2 and result['floor_id'] is None
    assert result['inliers']>=100 and result['ratio']>.8
    assert np.allclose(result['center_atlas'],[11562,9631],atol=4)


def test_high_zoom_fallback_retries_smaller_queries():
    # Close map zoom magnifies atlas art several times over the 1280px query,
    # so base SIFT fails the inlier-ratio gate. The fallback must recover the
    # exact pose from a downscaled query and convert it back to capture coords.
    import json
    import matcher as matcher_module
    from fixture_source import FixtureSource

    fixture = FixtureSource('', str(BASE / 'teyvat_full_map.png'), str(BASE / 'templates'), None)
    frame = fixture.make_frame({'scene': 'map_open', 'w': 1920, 'h': 1080,
                                'zoom': 5.4, 'center_atlas': [11575.0, 8706.0]})
    regions = json.loads((Path(__file__).parents[1] / 'map_regions.json').read_text(encoding='utf-8'))['regions']
    m = AtlasMatcher(BASE / 'data/map_index.npz', regions=regions, enable_flow=False)
    try:
        with pytest.MonkeyPatch.context() as mp:
            mp.setattr(matcher_module, 'FALLBACK_QUERY_FACTORS', ())
            m.match(frame, now=0)  # 일부 플랫폼/빌드에서는 축소 없이도 통과할 수 있다
        m.reset()
        result = m.match(frame, now=0)
    finally:
        m.close()
    assert result is not None, 'high-zoom fallback must locate the map'
    assert result['map_id'] == 2 and result['floor_id'] is None
    assert result['mode'] == 'sift'
    assert result['inliers'] >= 15 and result['ratio'] >= .45
    assert np.allclose(result['center_atlas'], [11575.0, 8706.0], atol=3)
    assert result['zoom'] == pytest.approx(5.4, abs=.05)


def test_panel_signature_detects_only_full_height_right_panel():
    from engine_main import panel_signature
    assert panel_signature([{'x':2573,'y':0,'width':883,'height':2234}],3456,2234) is not None
    assert panel_signature([{'x':60,'y':100,'width':60,'height':60}],3456,2234) is None
    assert panel_signature([],3456,2234) is None


def test_real_floor_assets_distinguish_overlapping_b1_b2():
    import json
    from fixture_source import FixtureSource
    f=FixtureSource('',str(BASE/'teyvat_full_map.png'),str(BASE/'templates'),None)
    m=AtlasMatcher(BASE/'data/map_index.npz',BASE/'data/floor_index.npz',enable_flow=False)
    floors=json.loads((BASE/'data/floors.json').read_text(encoding='utf-8'))
    for fid in (372,373):
        layer=next(v for v in floors if v['id']==fid)
        x0,y0,x1,y1=layer['rect']; center=[(x0+x1)/2,(y0+y1)/2]
        frame=f.make_frame({'scene':'map_open','w':1280,'h':720,'zoom':2.,'center_atlas':center,'floor_id':fid})
        result=m.match(frame)
        assert result and result['floor_id']==fid and result['group_id']==248
        assert np.allclose(result['center_atlas'],center,atol=3)


def test_flow_keeps_anchor_coordinates_and_noise_forces_reacquisition(tmp_path):
    rng=np.random.default_rng(62)
    frame=np.zeros((600,1000,3),np.uint8)
    for _ in range(400):
        center=tuple(int(v) for v in rng.integers([5,5],[995,595]))
        cv2.circle(frame,center,int(rng.integers(2,12)),tuple(int(v) for v in rng.integers(40,255,3)),-1)
    gray=cv2.createCLAHE(clipLimit=2,tileGridSize=(8,8)).apply(cv2.cvtColor(frame,cv2.COLOR_BGR2GRAY))
    kp,des=cv2.SIFT_create(nfeatures=4000).detectAndCompute(gray,None)
    pts=np.float32([k.pt for k in kp])+[10000,4500]
    index=tmp_path/'map.npz';np.savez(index,stamp=[1],pts=pts,des=des)
    matcher=AtlasMatcher(index,regions=[{'map_id':2,'rect':[9000,4000,12000,6000]}])
    first=matcher.match(frame,now=0)
    assert first and first['mode']=='sift'
    shifted=cv2.warpAffine(frame,np.float32([[1,0,8],[0,1,6]]),(1000,600))
    follow=matcher.match(shifted,now=.1)
    assert follow and follow['mode']=='flow' and follow['map_id']==2
    assert np.allclose(follow['center_atlas'],[10492,4794],atol=2)
    noise=rng.integers(0,255,frame.shape,dtype=np.uint8)
    assert matcher.match(noise,now=.2) is None
    again=matcher.match(frame,now=.3)
    assert again and again['mode']=='sift'


def test_surface_mode_uses_fast_tracking_after_anchor(tmp_path):
    rng=np.random.default_rng(62)
    frame=np.zeros((600,1000,3),np.uint8)
    for _ in range(400):
        cv2.circle(frame,tuple(rng.integers([5,5],[995,595]).tolist()),int(rng.integers(2,12)),tuple(int(v) for v in rng.integers(40,255,3)),-1)
    gray=cv2.createCLAHE(clipLimit=2,tileGridSize=(8,8)).apply(cv2.cvtColor(frame,cv2.COLOR_BGR2GRAY))
    kp,des=cv2.SIFT_create(nfeatures=4000).detectAndCompute(gray,None)
    index=tmp_path/'map.npz';np.savez(index,stamp=[1],pts=np.float32([k.pt for k in kp])+[10000,4500],des=des)
    m=AtlasMatcher(index)
    assert m.match(frame,surface_only=True,now=0)['mode']=='sift'
    shifted=cv2.warpAffine(frame,np.float32([[1,0,8],[0,1,6]]),(1000,600))
    result=m.match(shifted,surface_only=True,now=.1)
    assert result['mode']=='flow'
    assert np.allclose(result['center_atlas'],[10492,4794],atol=2)


def test_settled_engine_uses_absolute_evidence_across_skipped_zoom_animation(tmp_path):
    # The engine never matches animation frames. A successful LK fit between its
    # distant endpoints can belong to fixed HUD features and retain the old zoom.
    # Keep continuous-tracker tests above, but require fresh evidence at this seam.
    import json
    from types import SimpleNamespace
    from engine_main import Engine
    rng=np.random.default_rng(62);frame=np.zeros((600,1000,3),np.uint8)
    for _ in range(600):
        cv2.circle(frame,tuple(rng.integers([5,5],[995,595]).tolist()),int(rng.integers(2,12)),tuple(int(v) for v in rng.integers(40,255,3)),-1)
    gray=cv2.createCLAHE(clipLimit=2,tileGridSize=(8,8)).apply(cv2.cvtColor(frame,cv2.COLOR_BGR2GRAY))
    kp,des=cv2.SIFT_create(nfeatures=4000).detectAndCompute(gray,None)
    index=tmp_path/'map.npz';np.savez(index,stamp=[1],pts=np.float32([k.pt for k in kp])+[10000,4500],des=des)
    catalog=tmp_path/'regions.json';catalog.write_text(json.dumps({'regions':[{'map_id':2,'rect':[9000,4000,12000,6000]}]}))
    e=Engine(capture_factory=lambda _:SimpleNamespace(close=lambda:None))
    try:
        e._configure({'template_dir':str(BASE/'templates'),'index_paths':{'map':str(index)},'map_regions_path':str(catalog)})
        assert e.matcher.match(frame,surface_only=True,now=0)['mode']=='sift'
        motion=cv2.getRotationMatrix2D((500,300),0,.6);motion[:,2]+=[35,18]
        shifted=cv2.warpAffine(frame,motion,(1000,600))
        result=e.matcher.match(shifted,surface_only=True,now=.1)
        assert result and result['mode']=='sift', 'Skipped animation requires absolute reacquisition, not a possibly HUD-locked flow pose'
        expected=cv2.transform(np.float32([[[500,300]]]),cv2.invertAffineTransform(motion))[0,0]+[10000,4500]
        assert np.allclose(result['center_atlas'],expected,atol=2)
        assert abs(result['zoom']-.6)<.01
    finally:
        if e.matcher:e.matcher.close()
        e._worker.shutdown(wait=False,cancel_futures=True)


def test_late_anchor_rebases_current_flow_instead_of_rewinding_and_reset_fences_it():
    from concurrent.futures import Future
    m=object.__new__(AtlasMatcher);m._epoch=3;m._last_anchor=0;m.reanchor_count=0
    src=np.float32([[10,20],[30,40]])
    atlas=src+[1000,2000]
    last={'map_id':2,'floor_id':None}
    m._flow=(None,src,atlas,last)
    reference=np.float64([[1,0,1000],[0,1,2000]])
    f=Future();f.set_result({'affine':[1,0,1002,0,1,2003],'map_id':2,'floor_id':None})
    m._pending_anchor=(3,reference,f,.6)
    m._accept_anchor(.8)
    assert np.allclose(m._flow[2],atlas+[2,3])
    assert m._last_anchor==.8
    # A result from before a source/layer reset cannot revive an old pose.
    m._pending_anchor=(3,reference,f,.6);m.reset();m._accept_anchor(.9)
    assert m._flow is None


def test_flow_replenishes_depleted_tracks_before_pan_forces_slow_reacquisition(tmp_path):
    rng=np.random.default_rng(62);frame=np.zeros((600,1000,3),np.uint8)
    for _ in range(600):
        cv2.circle(frame,tuple(rng.integers([5,5],[995,595]).tolist()),int(rng.integers(2,12)),tuple(int(v) for v in rng.integers(40,255,3)),-1)
    gray=cv2.createCLAHE(clipLimit=2,tileGridSize=(8,8)).apply(cv2.cvtColor(frame,cv2.COLOR_BGR2GRAY))
    kp,des=cv2.SIFT_create(nfeatures=4000).detectAndCompute(gray,None)
    index=tmp_path/'map.npz';np.savez(index,stamp=[1],pts=np.float32([k.pt for k in kp])+[10000,4500],des=des)
    m=AtlasMatcher(index);assert m.match(frame,now=0)
    prev,source,atlas,last=m._flow
    # This is the production state after points leave the viewport during a pan.
    indices=np.linspace(0,len(source)-1,60,dtype=int)
    m._flow=(prev,source[indices],atlas[indices],last)
    shifted=cv2.warpAffine(frame,np.float32([[1,0,8],[0,1,6]]),(1000,600))
    result=m.match(shifted,now=.1)
    assert result and result['mode']=='flow'
    assert len(m._flow[1])>=128
    assert np.allclose(result['center_atlas'],[10492,4794],atol=2)
    m.close()


def test_large_pan_and_zoom_recovers_between_frames_without_global_sift(tmp_path):
    rng=np.random.default_rng(623);frame=np.zeros((600,1000,3),np.uint8)
    for _ in range(900):
        cv2.circle(frame,tuple(rng.integers([5,5],[995,595]).tolist()),int(rng.integers(2,12)),tuple(int(v) for v in rng.integers(40,255,3)),-1)
    gray=cv2.createCLAHE(clipLimit=2,tileGridSize=(8,8)).apply(cv2.cvtColor(frame,cv2.COLOR_BGR2GRAY))
    kp,des=cv2.SIFT_create(nfeatures=4000).detectAndCompute(gray,None)
    index=tmp_path/'map.npz';np.savez(index,stamp=[1],pts=np.float32([k.pt for k in kp])+[10000,4500],des=des)
    m=AtlasMatcher(index);assert m.match(frame,now=0)
    motion=cv2.getRotationMatrix2D((500,300),0,1.08);motion[:,2]+=[240,60]
    shifted=cv2.warpAffine(frame,motion,(1000,600))
    result=m.match(shifted,now=.1)
    assert result and result['mode']=='flow'
    expected=cv2.transform(np.float32([[[500,300]]]),cv2.invertAffineTransform(motion))[0,0]+[10000,4500]
    assert np.allclose(result['center_atlas'],expected,atol=3)
    m.close()


def test_failed_background_anchor_does_not_destroy_valid_flow_before_deadline():
    from concurrent.futures import Future
    m=object.__new__(AtlasMatcher);m._epoch=1;m._last_anchor=0;m.reanchor_count=0
    source=np.float32([[1,2],[3,4]]);flow=(None,source,source,{'map_id':2,'floor_id':None})
    m._flow=flow
    f=Future();f.set_result(None)
    m._pending_anchor=(1,np.float64([[1,0,0],[0,1,0]]),f,.6)
    m._accept_anchor(.8)
    assert m._flow is flow
    assert m._last_anchor==0  # failure cannot extend the safety deadline
