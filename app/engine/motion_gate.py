"""Cheap camera settling detector. Never localizes a map or reads the screen."""
from dataclasses import dataclass
import math
import time
import cv2
import numpy as np
from detector import make_mask


# 날씨 보류 판단의 지형 윤곽 비교는 강한 경계만 사용한다. 눈·안개 입자의
# 부드러운 가장자리가 큰 미일치 성분으로 잡혀 지도 재인식을 반복시키는 것을 막는다.
STATIC_EDGE_LOW = 100
STATIC_EDGE_HIGH = 200
# 저장된 인식 프레임과 현재 지도 화면이 같은 정지 화면인지 판단하는 기준.
# 320px 폭으로 축소한 좌표계에서 0.9px 이상 움직였으면 실제 지도 이동으로 본다.
MAX_STATIC_SHIFT = .9
# 눈·안개가 지형 디테일을 가려 원본 텍스처 상관도는 낮아질 수 있다.
# 실제 이동·확대는 위상 이동/저상관으로 걸러지므로 정지 판정 기준을 완화한다.
MIN_STATIC_SIMILARITY = .55


@dataclass(frozen=True)
class MotionState:
    stable: bool
    changed: bool
    revision: int
    # changed일 때 원인. engine은 structure/uncertain/geometry 모두
    # same_map_view로 실제 같은 화면인지 확인한 뒤 날씨(눈·안개)로 인한
    # 오탐이면 이전 인식 결과를 유지하고, 실제 이동·확대만 재인식한다.
    reason: str = ''


@dataclass(frozen=True)
class MapView:
    """인식에 성공한 지도 화면의 축소 지형·윤곽과 색상 윤곽."""
    texture: np.ndarray
    edges: np.ndarray
    chroma_edges: tuple


def texture_of(small):
    # Remove the low-frequency fog field and normalize local contrast.
    raw=small.astype(np.float32)
    mean=cv2.GaussianBlur(raw,(0,0),5)
    detail=raw-mean
    spread=np.sqrt(cv2.GaussianBlur(detail*detail,(0,0),5)+9)
    return np.clip(128+detail/spread*28,0,255).astype(np.uint8)


def _chroma_of_small(small):
    lab=cv2.cvtColor(small,cv2.COLOR_BGR2LAB).astype(np.float32)
    return (texture_of(lab[:,:,1]),texture_of(lab[:,:,2]))


def _small_size(crop):
    width=min(320,crop.shape[1]);height=max(1,round(crop.shape[0]*width/crop.shape[1]))
    return width,height


def _gray_small(crop):
    # 모션 게이트의 기존 경로와 동일하게 밝기는 INTER_AREA로 줄인다.
    width,height=_small_size(crop)
    gray=cv2.cvtColor(crop,cv2.COLOR_BGR2GRAY)
    return cv2.GaussianBlur(cv2.resize(gray,(width,height),interpolation=cv2.INTER_AREA),(3,3),0)


def _color_small(crop):
    # 색상 윤곽은 coarse하게 보므로 INTER_LINEAR로 충분하고 훨씬 빠르다.
    width,height=_small_size(crop)
    return cv2.GaussianBlur(cv2.resize(crop,(width,height),interpolation=cv2.INTER_LINEAR),(3,3),0)


def _frame_features(frame):
    """모션 게이트와 같은 영역을 축소해 밝기·색상(a/b) 텍스처를 만든다."""
    h,w=frame.shape[:2]
    y0,y1=int(h*.16),max(int(h*.84),int(h*.16)+1)
    x0,x1=int(w*.14),max(int(w*.82),int(w*.14)+1)
    crop=frame[y0:y1,x0:x1]
    return texture_of(_gray_small(crop)),_chroma_of_small(_color_small(crop))


def _panel_ignored_region(shape, exclusions, box, width, height):
    """오른쪽 상세 패널 영역을 축소 텍스처 좌표의 무시 마스크로 만든다.

    워프/신상 클릭으로 패널이 열고 닫히면 화면과 제외 마스크가 바뀐다. 이
    영역을 모션 기준에서 무시해 패널 클릭만으로 마커가 페이드/재인식되지
    않게 한다. 작은 HUD 앵커나 일반 제외 영역은 대상이 아니다.
    """
    ignored=np.zeros((height,width),bool)
    h,w=shape[:2]
    if h<=0 or w<=0 or not exclusions:
        return ignored
    y0,y1,x0,x1=box
    ch,cw=y1-y0,x1-x0
    if ch<=0 or cw<=0:
        return ignored
    for r in exclusions:
        try:
            if isinstance(r,dict):
                x,y,rw,rh=(float(r[k]) for k in ("x","y","width","height"))
            else:
                x,y,rw,rh=(float(v) for v in r[:4])
        except (KeyError,TypeError,ValueError):
            continue
        if rw < w*.15 or rh < h*.5 or x < w*.45:
            continue
        px0=max(0.0,x-x0);px1=min(float(cw),x+rw-x0)
        py0=max(0.0,y-y0);py1=min(float(ch),y+rh-y0)
        if px1<=px0 or py1<=py0:
            continue
        sx0=max(0,int(np.floor(px0*width/cw))-8)
        sx1=min(width,int(np.ceil(px1*width/cw))+8)
        sy0=max(0,int(np.floor(py0*height/ch))-8)
        sy1=min(height,int(np.ceil(py1*height/ch))+8)
        if sx1>sx0 and sy1>sy0:
            ignored[sy0:sy1,sx0:sx1]=True
    return ignored


def _view_of(texture,chroma):
    return MapView(
        texture,
        cv2.Canny(texture,STATIC_EDGE_LOW,STATIC_EDGE_HIGH),
        tuple(cv2.Canny(c,60,120) for c in chroma),
    )


def frame_texture(frame):
    """MotionGate가 안정 판단에 쓰는 것과 같은 축소 지형 텍스처."""
    return _frame_features(frame)[0]


def make_map_view(frame):
    texture,chroma=_frame_features(frame)
    return _view_of(texture,chroma)


def _large_unmatched_edge(ref_edges, edges, min_area=60):
    kernel=np.ones((3,3),np.uint8)
    unmatched=((edges>0)&(cv2.dilate(ref_edges,kernel)==0))|((ref_edges>0)&(cv2.dilate(edges,kernel)==0))
    _,_,stats,_=cv2.connectedComponentsWithStats(unmatched.astype(np.uint8),connectivity=8)
    span=max(24,edges.shape[1]*.1)
    return any(s[cv2.CC_STAT_AREA]>=min_area and max(s[cv2.CC_STAT_WIDTH],s[cv2.CC_STAT_HEIGHT])>=span for s in stats[1:])


def same_map_view(view, current):
    """이전에 인식한 지도 화면과 현재 화면이 사실상 같은 정지 화면인지.

    LK 특징점이 날씨 효과 때문에 흔들려도, 축소 지형의 위상 상관 이동이
    거의 없고 밝기 정규화 상관도가 높으며 강한 지형 윤곽 변화가 없으면
    같은 화면으로 본다. 실제 팬·줌은 이동량/상관도에서 걸러진다.
    눈·안개는 주로 밝기만 바꾸므로 색상(a/b) 윤곽 변화로 층 전환을 구분한다.
    current는 MapView 또는 원본 프레임이다. 같은 프레임을 이미 관측한
    경우 MapView를 넘겨 축소·변환 비용을 다시 치르지 않는다.
    """
    if view is None:
        return False
    if isinstance(current,MapView):
        current_texture=current.texture
        current_edges=current.edges
        current_chroma_edges=current.chroma_edges
    else:
        current_texture,chroma=_frame_features(current)
        current_edges=cv2.Canny(current_texture,STATIC_EDGE_LOW,STATIC_EDGE_HIGH)
        current_chroma_edges=tuple(cv2.Canny(c,60,120) for c in chroma)
    if view.texture.shape!=current_texture.shape:
        return False
    ref=view.texture.astype(np.float32); cur=current_texture.astype(np.float32)
    if float(ref.std())<1 or float(cur.std())<1:
        return False
    # OpenCV 버전에 따라 phaseCorrelate가 입력 배열을 제자리에서 변형하므로
    # 상관도는 위상 상관 호출 전에 원본 텍스처로 먼저 계산한다.
    r=ref.ravel();c=cur.ravel()
    rm=float(r.mean());cm=float(c.mean())
    rv=float(((r-rm)**2).sum());cv=float(((c-cm)**2).sum())
    if rv<=0 or cv<=0:
        return False
    score=float(((r-rm)*(c-cm)).sum())/math.sqrt(rv*cv)
    if score<MIN_STATIC_SIMILARITY:
        return False
    win=cv2.createHanningWindow((cur.shape[1],cur.shape[0]),cv2.CV_32F)
    shift,response=cv2.phaseCorrelate(ref,cur,win)
    if not np.isfinite(response) or response<.2 or math.hypot(*shift)>MAX_STATIC_SHIFT:
        return False
    # 밝기 윤곽은 큰 변화만 본다. 안개 경계가 만드는 중간 크기 성분은
    # 통과시키고, 실제 지형/층의 큰 윤곽 변화는 막는다.
    if _large_unmatched_edge(view.edges,current_edges,min_area=200):
        return False
    # 눈·안개는 색상을 거의 바꾸지 않는다. 층 전환은 지도 선의 색이 바뀌어
    # 색상 윤곽에 뚜렷한 새 성분이 생긴다.
    for ref_edges,edges in zip(view.chroma_edges,current_chroma_edges):
        if _large_unmatched_edge(ref_edges,edges):
            return False
    return True


class MotionGate:
    def __init__(self, settle_ms=20):
        self.delay=max(0,float(settle_ms))/1000
        self.reset()

    def reset(self):
        self.edges=None
        self.points=None
        self.frame_shape=None
        self.reference=None
        self.mask=None
        self.since=0
        self.revision=0
        self._current_color=None
        self._current_texture=None
        self.ignored=None

    @staticmethod
    def _texture(small):
        return texture_of(small)

    @staticmethod
    def _terrain_mask(small, mask):
        # Compact bright flakes otherwise dominate corner selection. Broad
        # terrain shading is retained; excluded pixels are never motion evidence.
        bright=cv2.morphologyEx(small,cv2.MORPH_TOPHAT,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(9,9)))
        flakes=cv2.dilate((bright>35).astype(np.uint8),np.ones((3,3),np.uint8))
        return (mask & (flakes==0)).astype(np.uint8)*255

    def _structure_changed(self, current):
        # Same camera pose does not imply the same floor. New/removed long
        # contours are map structure; compact changing flake edges are ignored.
        # Floor detection keeps the established 60/120 edge response. The
        # weather-hold decision uses its own stricter threshold in
        # same_map_view() so a soft fog edge cannot suppress a floor change.
        edges=cv2.Canny(current,60,120)
        kernel=np.ones((3,3),np.uint8)
        unmatched=((edges>0)&(cv2.dilate(self.edges,kernel)==0))|((self.edges>0)&(cv2.dilate(edges,kernel)==0))
        unmatched&=self.mask
        if self.ignored is not None:
            unmatched&=~self.ignored
        _,_,stats,_=cv2.connectedComponentsWithStats(unmatched.astype(np.uint8),connectivity=8)
        span=max(24,current.shape[1]*.1)
        return any(s[cv2.CC_STAT_AREA]>=60 and max(s[cv2.CC_STAT_WIDTH],s[cv2.CC_STAT_HEIGHT])>=span for s in stats[1:])

    def _camera_changed(self, current, terrain):
        # 반환값: None=정지, geometry=실제 팬/줌, structure=층 윤곽 변화,
        # uncertain=특징점 부족·광류 실패. engine은 structure/uncertain일 때만
        # 이전 인식 화면과의 유사도를 확인해 재인식을 건너뛴다.
        points=self.points
        if points is None or len(points)<24:return 'uncertain'
        nxt,ok,_=cv2.calcOpticalFlowPyrLK(self.reference,current,points,None,winSize=(21,21),maxLevel=3)
        if nxt is None:return 'uncertain'
        back,reverse,_=cv2.calcOpticalFlowPyrLK(current,self.reference,nxt,None,winSize=(21,21),maxLevel=3)
        if back is None:return 'uncertain'
        src=points.reshape(-1,2);dst=nxt.reshape(-1,2)
        h,w=current.shape
        good=ok.ravel().astype(bool)&reverse.ravel().astype(bool)&(np.linalg.norm(src-back.reshape(-1,2),axis=1)<.8)
        ix=np.clip(np.round(dst[:,0]).astype(int),0,w-1);iy=np.clip(np.round(dst[:,1]).astype(int),0,h-1)
        good&=(dst[:,0]>=0)&(dst[:,0]<w)&(dst[:,1]>=0)&(dst[:,1]<h)&(terrain[iy,ix]>0)
        src,dst=src[good],dst[good]
        if len(src)<24:return 'uncertain'
        transform,inliers=cv2.estimateAffinePartial2D(src,dst,method=cv2.RANSAC,ransacReprojThreshold=1.,maxIters=500,confidence=.99)
        if transform is None or inliers is None:return 'uncertain'
        kept=inliers.ravel().astype(bool)
        if kept.sum()<24 or kept.mean()<.55:return 'uncertain'
        source=src[kept]
        # A tiny static HUD patch or a few snowflakes are insufficient evidence.
        if np.min(np.ptp(source,axis=0)/[w,h])<.4:return 'uncertain'
        error=np.linalg.norm(cv2.transform(source.reshape(-1,1,2),transform).reshape(-1,2)-dst[kept],axis=1)
        if np.median(error)>.45:return 'uncertain'
        center=np.float32([[[w/2,h/2]]])
        shift=np.linalg.norm(cv2.transform(center,transform)[0,0]-center[0,0])
        scale=float(np.hypot(transform[0,0],transform[1,0]))
        angle=abs(float(np.degrees(np.arctan2(transform[1,0],transform[0,0]))))
        if shift>.65 or abs(scale-1)>.003 or angle>.15:
            return 'geometry'
        return 'structure' if self._structure_changed(current) else None

    def live_view(self):
        """observe()가 방금 축소한 프레임으로 MapView를 만든다.

        같은 프레임을 다시 resize/grayscale하지 않으므로 날씨 보류 판단이
        캡처 파이프라인에 추가하는 비용이 작다.
        """
        if self._current_texture is None or self._current_color is None:
            return None
        return _view_of(self._current_texture,_chroma_of_small(self._current_color))

    def observe(self, frame, exclusions=(), *, now=None):
        now=time.monotonic() if now is None else now
        h,w=frame.shape[:2]
        y0,y1,x0,x1=int(h*.16),max(int(h*.84),int(h*.16)+1),int(w*.14),max(int(w*.82),int(w*.14)+1)
        crop=frame[y0:y1,x0:x1]
        width,height=_small_size(crop)
        gray=_gray_small(crop)
        mask=cv2.resize(make_mask(frame.shape,exclusions)[y0:y1,x0:x1],(width,height),interpolation=cv2.INTER_NEAREST)>0
        texture=self._texture(gray)
        self._current_color=_color_small(crop)
        self._current_texture=texture
        panel_ignored=_panel_ignored_region(frame.shape,exclusions,(y0,y1,x0,x1),width,height)
        shape_reset=(self.frame_shape!=frame.shape[:2] or self.reference is None
                     or self.reference.shape!=texture.shape
                     or self.ignored is None or self.ignored.shape!=panel_ignored.shape)
        if shape_reset:
            self.ignored=panel_ignored
            reset=True
        else:
            # 패널 영역은 이전/현재 모두 비교에서 제외한다. 패널 열림/닫힘만으로
            # 마스크가 달라졌다고 모션 기준을 재설정하지 않는다.
            compare_ignored=self.ignored|panel_ignored
            reset=not np.array_equal(mask&~compare_ignored,self.mask&~compare_ignored)
            self.ignored=compare_ignored
        terrain=self._terrain_mask(gray,mask)
        if self.ignored.any():
            terrain[self.ignored]=0
            if self.points is not None and len(self.points)>0:
                px=np.clip(np.round(self.points[:,0,0]).astype(int),0,width-1)
                py=np.clip(np.round(self.points[:,0,1]).astype(int),0,height-1)
                keep=~self.ignored[py,px]
                if not keep.all():
                    self.points=self.points[keep]
        reason='reset' if reset else (self._camera_changed(texture,terrain) if self.delay>0 else None)
        changed=reason is not None
        if changed:
            self.frame_shape=frame.shape[:2]
            self.reference=texture;self.mask=mask;self.since=now;self.revision+=1
            self.edges=cv2.Canny(texture,60,120)
            self.points=cv2.goodFeaturesToTrack(texture,maxCorners=320,qualityLevel=.02,minDistance=7,mask=terrain,blockSize=5)
        # Reference features remain anchored while stationary: slow cumulative
        # pans are detected even if each individual frame moves subpixel amounts.
        stable=(not changed and now-self.since>=self.delay) or self.delay==0
        return MotionState(stable,changed,self.revision,'' if stable else (reason or ''))
