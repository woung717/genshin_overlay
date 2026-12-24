"""Explicit capture lifecycle + asynchronous, generation-checked map recognition.

All capture/CV work runs on a single worker thread (mss is thread-affine). Stop,
source changes and window changes invalidate in-flight results immediately.
Importing or starting a non-fixture engine does not start screen capture.
"""
from __future__ import annotations

import asyncio
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import math
import os
from pathlib import Path
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from server import EngineServer
from detector import MapUiDetector
from map_icons import MapIconDetector
from matcher import AtlasMatcher
from motion_gate import MotionGate, same_map_view
from frame_gate import FrameGate
from minimap_tracker import POST_CLOSE_GRACE_SECONDS, MinimapScaleChecker, MinimapTracker, detect_player_center, match_close_terrain, minimap_circle, terrain_shift, tracking_mask
from minimap_calibrator import MinimapCalibrator
from minimap_place_cache import (
    TRACK_MIN_ATLAS_PX,
    TRACK_MIN_INTERVAL_SECONDS,
    TRACK_WRITE_SOURCES,
    MinimapPlaceCache,
    place_candidates_consistent,
)
from minimap_place_store import MinimapPlaceStore
from player_marker import find_player_marker
from capture import WindowCapture, CaptureUnavailable
from fixture_source import FixtureSource

PROTOCOL_V = 2

# 미니맵 이동 추적 캡처 주기. 정지 UI/날씨로 LK가 흔들리지 않도록 이동 중에는
# 설정된 fps(기본 20, 최대 60)로 프레임을 받는다. 설정값은 이 범위로 제한한다.
MINIMAP_FPS_MIN = 20.0
MINIMAP_FPS_MAX = 60.0
DEFAULT_MINIMAP_FPS = 20.0
# 지도 열림/닫힘 전환은 빠른 반응을 위해 20fps 폴링을 유지한다.
TRANSITION_POLL_INTERVAL = .05


def minimap_capture_fps(config) -> float:
    """엔진 설정에서 미니맵 추적 캡처 fps를 읽어 20~60 범위로 제한한다."""
    raw = (config or {}).get("minimap_fps", DEFAULT_MINIMAP_FPS)
    if isinstance(raw, bool):
        return DEFAULT_MINIMAP_FPS
    try:
        value = float(raw)
    except (TypeError, ValueError):
        return DEFAULT_MINIMAP_FPS
    if not math.isfinite(value):
        return DEFAULT_MINIMAP_FPS
    return max(MINIMAP_FPS_MIN, min(MINIMAP_FPS_MAX, value))


def capture_interval_ms(config) -> float:
    """여러 인식 경로 중 가장 빠른 캡처 주기(ms).

    macOS ScreenCaptureKit 스트림은 고정 fps로 돌지 않고, 지도 열림/닫힘
    전환(20fps), 큰 지도 fps, 미니맵 추적 fps 중 가장 짧은 주기를 따른다.
    """
    cfg = config or {}
    raw_fps = cfg.get("fps", 10)
    try:
        map_fps = float(raw_fps)
    except (TypeError, ValueError):
        map_fps = 10.0
    if isinstance(raw_fps, bool) or not math.isfinite(map_fps) or map_fps <= 0:
        map_fps = 10.0
    map_interval = 1.0 / max(1.0, map_fps)
    minimap_interval = 1.0 / minimap_capture_fps(cfg)
    return max(1.0, min(TRANSITION_POLL_INTERVAL, map_interval, minimap_interval) * 1000.0)

# 지도 닫힘 직후 열림 오탐 유예. 닫힘 애니메이션이 화면에 남아 있는 동안
# full detect가 지도 UI를 다시 '열림'으로 읽으면 앱이 방금 표시한 미니맵
# 마커를 지운다. 실측 로그에서 닫힘 0.6~1.7초 뒤 재열림이 반복됐다.
MAP_CLOSE_OPEN_HOLD_SECONDS = 2.5
# 지도 닫힘 애니메이션 동안 첫 미니맵 프레임을 기준으로 쓰지 않는 시간.
# 열림 오탐 억제(2.5초)와 분리한다. 너무 길면 지도가 닫힌 뒤 플레이어가
# 움직인 거리를 LK가 놓쳐 마커가 이동 방향으로 밀려난다.
MAP_CLOSE_MINIMAP_HOLD_SECONDS = .75

# 장소 캐시 조회는 lost 상태에서만 1초 이상 간격으로 시도한다. 첫 후보는
# 0.6초 뒤 같은 장소인지 한 번 더 확인한 뒤에만 앱에 보낸다.
MINIMAP_PLACE_CONFIRM_SECONDS = .6
MINIMAP_PLACE_RETRY_BACKOFF = (1.0, 2.0, 4.0, 8.0, 15.0)
MINIMAP_PLACE_AFTER_CLOSE_FAILURE_SECONDS = .5
MINIMAP_PLACE_ACK_TIMEOUT_SECONDS = 3.0
MINIMAP_PLACE_LOG_INTERVAL_SECONDS = 10.0


# Windows 파이프/리디렉션에서도 한글 로그가 cp1252 등으로 실패하지 않게 UTF-8로 맞춘다.
for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass


def log(msg):
    print(f"[engine] {msg}", flush=True)


def configure_cv_threads():
    """Bound OpenCV's internal thread pool.

    The engine already serializes capture/CV on one worker and overlaps the two
    atlas indexes. Letting OpenCV fan every small template match across all
    cores raises total CPU and wakes efficiency cores without improving the
    frame cadence. The value stays overridable for benchmarking.
    """
    import cv2
    raw = os.environ.get("GENSHIN_OVERLAY_CV_THREADS", "2")
    try:
        threads = max(1, min(32, int(raw)))
    except (TypeError, ValueError):
        threads = 2
    cv2.setNumThreads(threads)
    log(f"cv2 threads={threads}")


def detail_panel(rects, width, height):
    """검출 마스크 중 실제 오른쪽 상세 패널만 골라낸다.

    masked_regions에는 닫기·톱니 같은 작은 UI 앵커도 포함된다. 이걸 패널로
    넘기면 플레이어 마커 검출이 화면 대부분을 지워 버리므로, 폭 15%·높이
    50% 이상이면서 화면 오른쪽 절반에서 시작하는 사각형만 인정한다.
    """
    if not width or not height:
        return None
    for r in rects or ():
        try:
            x = float(r["x"])
            rw = float(r["width"])
            rh = float(r["height"])
        except (KeyError, TypeError, ValueError):
            continue
        if rw >= width * .15 and rh >= height * .5 and x >= width * .45:
            return r
    return None


def panel_signature(rects, width, height):
    """Identify a full-height right-side detail panel among detection masks.

    The signature is used only to notify the app when the panel appears or
    disappears; it intentionally ignores small UI anchor rectangles and
    quantizes the edge so a one-pixel wobble does not cause message spam.
    """
    if not width or not height:
        return None
    for r in rects or ():
        if r["width"] >= width * .15 and r["height"] >= height * .5:
            return (round(r["x"] / 4), round(r["width"] / 4))
    return None


def frame_preview(frame):
    """Reuse a captured game frame; never starts another screen capture."""
    import cv2, base64
    h, w = frame.shape[:2]
    scale = min(1., 320 / w, 180 / h)
    small = cv2.resize(frame, (max(1, round(w * scale)), max(1, round(h * scale))))
    sh, sw = small.shape[:2]
    interior = small[sh // 20:sh - sh // 20, sw // 20:sw - sw // 20]
    if float(interior.std(axis=(0, 1)).max()) < 2:
        return None
    ok, jpeg = cv2.imencode('.jpg', small, [cv2.IMWRITE_JPEG_QUALITY, 65])
    return 'data:image/jpeg;base64,' + base64.b64encode(jpeg).decode() if ok else None


class Engine:
    def __init__(self, capture_factory=WindowCapture):
        self.config = {}
        self.detector = self.matcher = self.capture = self.fixture = None
        self.source = "fixture" if os.environ.get("GENSHIN_OVERLAY_FIXTURE") == "1" else "window"
        self.capture_enabled = False
        self.running = False
        self.fps = 0.0
        self.frame_count = self.last_frame_at = 0
        self.frame_size = [0, 0]
        self.last_detection_score = 0.0
        self.timings = {}
        self._last_status_at = 0.0
        self._last_preview_at = 0.0
        self._last_precheck_at = 0.0
        self.status, self.status_detail = "starting", ""
        self.seq = 0
        self.generation = 0
        self.game_pid = self.game_id = None
        self.game_hint = ""
        self.game_rect = None
        self.map_open = False
        self.last_location = None
        # 지도 이동 중 마커 페이드를 위해 provisional 위치 무효 메시지를
        # 한 번만 보내기 위한 플래그. 실제 위치 확정/지도 닫힘에서 해제한다.
        self._location_provisional = False
        self.engine_hello_sent = False
        self.engine_version = "0.2.3"
        self.clients = set()
        self._fixture_iter = None
        self._capture_factory = capture_factory
        self._worker = ThreadPoolExecutor(max_workers=1, thread_name_prefix="capture-cv")
        self._last_window = None
        self._last_window_at = 0
        self._masks = []
        self.floor_hint = None
        self.surface_only = False
        self.map_hint = None
        self.motion = MotionGate(20)
        self._settled_location = None
        # 게임 지도 위 네이티브 아이콘(워프/신상) 검출. 템플릿이 없으면 조용히
        # 비활성 상태로 남고 위치 추적에는 영향을 주지 않는다.
        self.map_icon_detector = None
        self.map_icons_enabled = True
        self._map_icon_last_at = -1e9
        self._map_icon_last_log_at = 0.0
        # 마지막으로 위치 인식에 성공한 지도 화면. 눈·안개로 모션 게이트가
        # 흔들려도 이 화면과 사실상 같으면 이전 위치를 그대로 유지한다.
        self._location_view = None
        self._weather_hold_at = 0.0
        self._last_match_attempt = -1e9
        self.match_count = 0
        self._panel_sig = None
        self.minimap = MinimapTracker()
        # 자동 보정은 맵 닫힘 직후 연속 프레임에서 같은 사유로 실패하기 쉬우므로,
        # 보정기 기본 재시도 예산(0.8초 간격, 최대 8회)으로 여유를 둔다. 실패가
        # 줄어야 게임 미니맵 확대 상태가 바뀐 세션에서도 실측 배율이 적용된다.
        self.minimap_calibrator = MinimapCalibrator()
        # 표시 중 배율·위치 보정 체커. 큰 지도 자동 보정이 우선이며, 지도
        # 열림/닫힘/복귀 유예 동안에는 참조 프레임을 폐기한다.
        self.minimap_checker = MinimapScaleChecker()
        self._minimap_check_log_at = 0.0
        # 검증된 장소 키프레임 캐시. 자동 보정/추적 경로에서 저장하고, lost
        # 또는 앵커 없음 상태에서 현재 크롭을 매칭해 앵커를 복구한다.
        self.minimap_places = MinimapPlaceCache()
        self.minimap_places_store: MinimapPlaceStore | None = None
        self._minimap_place_dir = ""
        self._minimap_place_stamp = ""
        self._minimap_place_loaded = False
        self._minimap_place_track_at = 0.0
        self._minimap_place_track_atlas: tuple[float, float] | None = None
        self._minimap_place_lookups = 0
        self._minimap_place_hits = 0
        self._minimap_place_restores = 0
        # 앱이 마지막으로 동기화한 앵커. dx/dy는 수신 시점의 엔진 추적값이며
        # 현재 플레이어 = anchor - (dx - anchor_dx) * scale 로 계산한다.
        self._minimap_anchor: dict | None = None
        self._minimap_anchor_known = False
        self._minimap_anchor_track_valid = False
        self._minimap_place_enabled = False
        self._minimap_place_manual = False
        self._minimap_place_lost_latched = False
        self._minimap_place_candidate: dict | None = None
        self._minimap_place_candidate_at = 0.0
        self._minimap_place_next_at = 0.0
        self._minimap_place_backoff = 0
        self._minimap_place_waiting_ack = False
        self._minimap_place_wait_until = 0.0
        self._minimap_place_last_reason = ""
        self._minimap_place_last_log_at = 0.0
        # 미니맵 보정 payload에 실을 마지막 지도/층 범위. 큰 지도 인식이나
        # 수동 층 선택에서 갱신하고, 모르면 None으로 보낸다.
        self._minimap_map_id: int | None = None
        self._minimap_floor_id: int | None = None
        self._marker_retry_at = 0.0
        self._marker_retries = 0
        self._minimap_sig = None
        self._minimap_live = False
        # 마지막 실측 메뉴 화면 여부. 절전 합성 프레임도 이 값을 물려받아
        # 안전망 전체 detect 사이에도 메뉴 숨김이 풀리지 않게 한다.
        self._menu_open = False
        # 메뉴 진입 전 마지막 깨끗한 지형 프레임(가드)과 그때의 누적 이동량.
        # 패널 열림/닫힘 애니메이션 동안 LK가 오염시킨 dx/dy는 복귀 시
        # 가드 크롭과 현재 크롭의 SIFT 이동량으로 절대 재대조해 되돌린다.
        self._menu_guard: dict | None = None
        self._menu_verify_pending = False
        self._menu_verify_confident = False
        self._menu_verify_tries = 0
        self._menu_clean_streak = 0
        self._guard_clean_streak = 0
        self._tracking_abnormal_prev = False
        self._menu_was_open = False
        self._hud_was_present = True
        # 마지막 전체 detect가 월드 HUD(나침반)를 확인했는지. 절전 합성
        # 프레임에서도 이 값을 유지해 받침 검출 실패만으로 HUD를 숨기지 않는다.
        self._hud_world_confirmed = False
        self._minimap_resume_at = 0.0
        # 지도창 모드에서 5초마다 미니맵 지형을 atlas 지도 이미지와 대조해
        # 누적 위치 오차를 절대 위치로 보정한다.
        self._minimap_self_check_enabled = False
        self._minimap_self_check_interval = 5.0
        self._minimap_self_check_next_at = 0.0
        self._minimap_self_check_id = 0
        self._minimap_self_check_last: dict | None = None
        self._minimap_open_hold_logged = False
        # 지도 닫힘 직후 옛 앵커 검증. 지도 열기 직전 프레임을 보관했다가 첫
        # 안정 월드 프레임과 비교한다. 다르면 텔레포트로 보고 lost 처리한다.
        self._minimap_close_guard = None
        self._minimap_close_verify = False
        self._minimap_close_verify_tries = 0
        self._minimap_close_pending = False
        # 절전 프리게이트 상태: 마지막 활성 프레임 시각과 절전 폴링 카운터.
        self._active_at = 0.0
        self._idle_polls = 0
        # 정지 프레임 힌트. 큰 지도 정지 화면에서 detect/motion을 건너뛴다.
        self.frames = FrameGate()
        self._last_full_at = time.monotonic()
        self._last_map_full_at = 0.0
        # 지도 열림/닫힘 전환 동안 폴링을 20fps로 단축한다.
        self._fast_until = 0.0
        self._last_detection = None
        # 게임 창 최소화/숨김처럼 곧 돌아올 수 있는 캡처 공백. 이때는 검출기
        # 스트릭·스케일 잠금·미니맵 추적/보정 기준을 지우지 않고, 복귀 첫
        # 프레임에서 같은 세션으로 이어서 마커가 즉시 다시 보이게 한다.
        self._suspended = False
        self._suspended_reason = ""
        # 복귀 직후 검은/로딩 프레임을 지도 닫힘으로 확정하지 않는 유예.
        self._resume_open_hold_until = 0.0
        # 방금 닫힌 지도의 닫힘 애니메이션을 새 열림으로 오인하지 않는 유예.
        self._map_close_hold_until = 0.0

    async def work(self, fn, *args):
        return await asyncio.get_running_loop().run_in_executor(self._worker, fn, *args)

    def envelope(self, msg):
        result = {**msg, "v": PROTOCOL_V, "seq": self.seq, "generation": self.generation}
        self.seq += 1
        return result

    async def send(self, socket, msg):
        await socket.send(json.dumps(self.envelope(msg)))

    async def broadcast(self, msg):
        payload = json.dumps(self.envelope(msg))
        for s in list(self.clients):
            try:
                await s.send(payload)
            except Exception:
                self.clients.discard(s)

    def status_message(self, state, detail=""):
        return {"v": PROTOCOL_V, "type": "engine.status", "seq": 0, "state": state, "detail": detail, "fps": self.fps, "capture_enabled": self.capture_enabled, "frame_count": self.frame_count, "last_frame_at": self.last_frame_at, "frame_width": self.frame_size[0], "frame_height": self.frame_size[1], "detection_score": self.last_detection_score, "timings": self.timings, "match_count":self.match_count,
                "minimap_place": {"entries": len(self.minimap_places.entries), "lookups": self._minimap_place_lookups, "hits": self._minimap_place_hits, "restores": self._minimap_place_restores, "last_reason": self.minimap_places.last_reason, "disk": self._minimap_place_loaded}}

    async def set_status(self, state, detail=""):
        changed = (state, detail) != (self.status, self.status_detail)
        self.status, self.status_detail = state, detail
        if changed:
            log(f"status={state} detail={detail}")
        if changed or time.monotonic() - self._last_status_at >= 1:
            self._last_status_at = time.monotonic()
            await self.broadcast(self.status_message(state, detail))

    async def send_error(self, socket, scope, msg, circum=None):
        await self.send(socket, {"type": "engine.error", "scope": scope, "message": msg, "circumstance": circum or {}})

    def _configure(self, cfg):
        if cfg == self.config and self.matcher is not None:
            return
        self.config = cfg
        self._minimap_place_enabled = bool(cfg.get("minimap_place_cache", False))
        self._minimap_place_loaded = False
        self._minimap_place_stamp = ""
        self._minimap_place_dir = str(cfg.get("minimap_place_dir") or os.environ.get(
            "GENSHIN_OVERLAY_MINIMAP_PLACES",
            str(Path.home() / ".genshin-overlay" / "minimap-places"),
        ))
        self._minimap_place_track_at = 0.0
        self._minimap_place_track_atlas = None
        self._minimap_anchor = None
        self._minimap_anchor_known = False
        self._minimap_anchor_track_valid = False
        self._minimap_self_check_next_at = 0.0
        # atlas/인덱스가 바뀌면 키프레임의 atlas 좌표도 다른 기준이다.
        self.minimap_places.clear("configure")
        self.minimap_places_store = None
        self._reset_minimap_place_schedule()
        if self.matcher: self.matcher.close()
        self.matcher = None  # failed reconfiguration must not reuse old indices
        self.detector = MapUiDetector(cfg["template_dir"])
        self.detector.configure(cfg.get("tracker", {}))
        # 지도 아이콘 템플릿은 선택 사항이다. 설정/파일이 없거나 깨져도 위치
        # 추적을 막지 않고 검출만 비활성화한다.
        self.map_icon_detector = None
        self.map_icons_enabled = bool(cfg.get("map_icons_enabled", True))
        self._map_icon_last_at = -1e9
        self._map_icon_last_log_at = 0.0
        try:
            icon_dir = Path(cfg["template_dir"]) / "map_icons"
            self.map_icon_detector = MapIconDetector(
                str(icon_dir), str(icon_dir / "map_icons.json")
            )
            if not self.map_icon_detector.available:
                log(f"map icons disabled: {self.map_icon_detector.reason or 'no templates'}")
            elif not self.map_icons_enabled:
                log("map icons disabled by setting")
        except Exception as exc:
            log(f"map icons disabled: {type(exc).__name__}: {exc}")
            self.map_icon_detector = None
        index = cfg["index_paths"]
        regions_path = cfg.get("map_regions_path", str(Path(__file__).with_name("map_regions.json")))
        catalog = json.loads(Path(regions_path).read_text(encoding="utf-8")) if Path(regions_path).exists() else {"regions": []}
        # Only settled endpoints reach this matcher; animation frames are skipped.
        # LK/ORB can lock onto fixed HUD across a large zoom and return the old
        # scale, which would then be cached indefinitely as a stationary pose.
        # Reacquire absolute SIFT evidence once per changed, settled view. The
        # local atlas index and unchanged-view cache still avoid repeated work.
        matcher = AtlasMatcher(index["map"], index.get("floors"), regions=catalog["regions"], enable_flow=False, background_reanchor=False)
        self.motion = MotionGate(cfg.get("settle_ms",20))
        self._settled_location = None
        self._last_match_attempt = -1e9
        if catalog.get("surface_index_stamp") is not None and matcher.stamp.tolist() != catalog["surface_index_stamp"]:
            raise ValueError("atlas map catalog/index version mismatch; 인덱스와 지도 영역 데이터를 함께 갱신해야 합니다")
        self.matcher = matcher
        self._minimap_place_stamp = hashlib.sha1(matcher.stamp.tobytes()).hexdigest()
        self.minimap_places_store = MinimapPlaceStore(self._minimap_place_dir, self._minimap_place_stamp)
        if self._minimap_place_enabled:
            self._load_minimap_places()
        if self.capture is None:
            self.capture = self._capture_factory(cfg.get("window_hint", ""))
        self._sync_capture_interval()
        if self.source == "fixture":
            self._make_fixture()

    def _sync_capture_interval(self):
        setter = getattr(self.capture, "set_capture_interval_ms", None)
        if callable(setter):
            setter(capture_interval_ms(self.config))

    def _make_fixture(self):
        if self.fixture is None:
            self.fixture = FixtureSource(str(Path(__file__).parent), self.config["atlas_path"], self.config["template_dir"], self.config.get("fixture_manifest"))
        self._fixture_iter = iter(self.fixture.frames_iter())

    def _reset(self):
        self.motion.reset()
        self._location_provisional=False
        self._settled_location=None
        self._map_icon_last_at=-1e9
        self._location_view=None
        self._last_match_attempt=-1e9
        if self.detector: self.detector.reset()
        if self.matcher: self.matcher.reset()
        self.minimap.reset()
        self._invalidate_minimap_anchor_track()
        self.minimap_calibrator.clear()
        self.minimap_checker.clear("reset")
        self._reset_minimap_place_schedule()
        self._marker_retry_at = 0.0
        self._marker_retries = 0
        self._minimap_resume_at = 0.0
        self._menu_open = False
        self._menu_guard = None
        self._menu_verify_pending = False
        self._menu_verify_confident = False
        self._menu_verify_tries = 0
        self._menu_clean_streak = 0
        self._guard_clean_streak = 0
        self._tracking_abnormal_prev = False
        self._menu_was_open = False
        self._hud_was_present = True
        self._hud_world_confirmed = False
        self._minimap_open_hold_logged = False
        self._minimap_close_guard = None
        self._minimap_close_verify = False
        self._minimap_close_verify_tries = 0
        self._minimap_close_pending = False
        self._idle_polls = 0
        self._last_full_at = 0.0
        self._last_map_full_at = 0.0
        self._last_precheck_at = 0.0
        self._fast_until = 0.0
        self.frames.reset()
        self._last_detection = None
        self._suspended = False
        self._suspended_reason = ""
        self._resume_open_hold_until = 0.0
        self._map_close_hold_until = 0.0

    @staticmethod
    def _unavailable_reason(state):
        try:
            return str(state.message().get("reason") or "")
        except Exception:
            return str(getattr(state, "reason", "") or "")

    def _transient_capture_loss(self, state):
        """곧 복귀할 수 있는 캡처 공백인가(최소화·비활성·창 숨김).

        창이 사라졌거나(window_lost) 캡처 자체가 실패한 경우는 다른 창/장소일
        수 있으므로 기존처럼 상태를 지운다. 최소화는 Windows에서 'minimized',
        macOS에서 화면 목록에서 빠져 'not_visible', 다른 앱을 띄운 경우는
        'inactive'로 보고된다. 어느 쪽이든 게임 화면 자체는 그대로이므로
        검출기·미니맵 상태를 보존하면 복귀 첫 프레임에서 즉시 이어진다.
        """
        if bool(getattr(state, "minimized", False)):
            return True
        reason = self._unavailable_reason(state)
        if reason in ("minimized", "not_visible", "inactive", "empty_rect"):
            return True
        # macOS는 최소화된 창을 몇 초 뒤 창 목록에서 제거해 window_lost로
        # 보고할 수 있다. 이미 최소화·숨김으로 일시정지 중이면 같은 공백의
        # 연장으로 보고 지도/미니맵 상태를 유지한다. 진짜 창 소실은
        # 일시정지 없이 window_lost가 먼저 오므로 기존처럼 초기화된다.
        return reason == "window_lost" and self._suspended

    def _keep_suspended_on_capture_error(self, state):
        """이미 일시정지 중이면 복귀 중 캡처 오류(빈 프레임 등)도 상태를 지우지 않는다.

        최소화에서 돌아온 직후 PrintWindow가 한두 프레임 검은 화면을 돌려주는
        경우가 있다. 이를 창 소실로 오인해 검출기·미니맵 기준을 초기화하면
        지도가 잠깐 닫혔다 다시 열린 것처럼 마커가 깜빡인다.
        """
        if self._transient_capture_loss(state):
            return True
        return ((self._suspended or time.monotonic() < self._resume_open_hold_until)
                and self._unavailable_reason(state).startswith("capture_failed"))

    def _suspend_capture(self, state):
        """일시적 캡처 공백 동안 인식 상태를 보존한다."""
        reason = self._unavailable_reason(state) or "창 숨김"
        if not self._suspended:
            self._suspended = True
            self._suspended_reason = reason
            # 복귀 감지를 10fps로 유지한다. map_open/미니맵 상태가 보존되므로
            # 다시 열린 첫 프레임에서 즉시 기존 세션으로 이어진다.
            self._minimap_live = False
            log(f"capture suspended: {reason} · 지도/미니맵 상태 유지")
        return {"unavailable": state.message(), "suspended": True}

    def _resume_capture(self):
        """최소화에서 돌아온 첫 성공 프레임. 누적 상태는 그대로 둔다."""
        if not self._suspended:
            return False
        self._suspended = False
        self._suspended_reason = ""
        if not self.map_open:
            # 최소화 동안 화면이 바뀌었더라도(검은 화면·로딩) 이를 큰 이동으로
            # 누적하지 않는다. dx/dy와 세션은 유지해 앱의 앵커가 그대로 이어진다.
            self.minimap.resume()
            self.minimap_checker.clear("resume")
        self._active_at = time.monotonic()
        self._idle_polls = 0
        self.frames.reset()
        self._last_full_at = 0.0
        self._last_map_full_at = 0.0
        self._last_precheck_at = 0.0
        self._resume_open_hold_until = time.monotonic() + 1.0
        log("capture resumed: 지도/미니맵 상태 유지")
        return True

    def _invalidate_view(self):
        # Keep map-open hysteresis, capture selection and local SIFT index.
        self.motion.reset()
        self._settled_location=None
        self._location_view=None
        self._last_match_attempt=-1e9
        self.minimap.reset()
        self._invalidate_minimap_anchor_track()
        self.minimap_checker.clear("invalidate_view")
        self._reset_minimap_place_schedule()
        self.frames.reset()
        self._last_full_at=0.0
        self._last_map_full_at=0.0

    async def invalidate(self, reason, *, window=False):
        self.generation += 1
        self.map_open = False
        self.last_location = None
        self._location_provisional = False
        self._panel_sig = None
        self._suspended = False
        self._suspended_reason = ""
        self._resume_open_hold_until = 0.0
        self._map_close_hold_until = 0.0
        self.minimap.reset()
        self._invalidate_minimap_anchor_track()
        self.minimap_calibrator.clear()
        self.minimap_checker.clear("invalidate")
        self._reset_minimap_place_schedule()
        self._minimap_sig = None
        self._minimap_resume_at = 0.0
        self._minimap_open_hold_logged = False
        await self.broadcast({"type": "engine.detection", "map_open": False, "method": "template_anchors", "score": 0., "open_frames": 0, "close_frames": 0, "masked_regions": []})
        await self.broadcast(self.minimap_message(visible=False, lost=False, reason=reason))
        await self.broadcast(self.lost_location(reason))
        if window:
            await self.broadcast({"type": "engine.game_window", "window_title": self.game_hint,
                                  "content_rect": {"x": 0, "y": 0, "width": 0, "height": 0},
                                  "scale_x": 1., "scale_y": 1., "coordinate_space": "dip",
                                  "visible": False, "minimized": False, "active": False, "ok": False, "reason": reason})

    def lost_location(self, reason, *, provisional=False):
        msg = {"type": "engine.location", "affine": [1., 0., 0., 0., 1., 0.], "zoom": 1.,
               "inliers": 0, "score": 0., "floor_id": None, "map_id": None,
               "layer_known": False, "seeded": False, "reason": reason}
        if provisional:
            # 앱은 이 메시지로 기존 마커 목록은 유지한 채 렌더러만 부드럽게
            # 투명하게 만들고, 새 위치가 확정되면 다시 원래 투명도로 돌린다.
            msg["provisional"] = True
        return msg

    def _reset_minimap_place_schedule(self):
        """장소 캐시 조회 예약만 초기화한다. 저장된 키프레임은 유지한다."""
        self._minimap_place_lost_latched = False
        self._minimap_place_candidate = None
        self._minimap_place_candidate_at = 0.0
        self._minimap_place_next_at = 0.0
        self._minimap_place_backoff = 0
        self._minimap_place_waiting_ack = False
        self._minimap_place_wait_until = 0.0
        self._minimap_place_last_reason = ""

    def _load_minimap_places(self):
        """디스크 캐시를 읽어 세션 캐시를 채운다. 실패해도 빈 캐시로 계속한다."""
        if not self._minimap_place_enabled or self.minimap_places_store is None:
            return
        entries = self.minimap_places_store.load()
        self.minimap_places.replace_entries(entries)
        self._minimap_place_loaded = True
        self._minimap_place_track_at = 0.0
        self._minimap_place_track_atlas = None
        error = self.minimap_places_store.last_error
        log(
            "minimap place cache load "
            f"entries={len(entries)} stamp={self._minimap_place_stamp[:10]} "
            f"dir={self._minimap_place_dir}"
            + (f" error={error}" if error else "")
        )

    def _save_minimap_places(self, *, data_ids=()) -> bool:
        """현재 키프레임을 디스크에 저장한다. 실패는 로그만 남긴다."""
        if not self._minimap_place_enabled or self.minimap_places_store is None:
            return False
        ok = self.minimap_places_store.save(self.minimap_places.entries, data_ids=data_ids)
        if not ok and self.minimap_places_store.last_error:
            log(f"minimap place cache save failed error={self.minimap_places_store.last_error}")
        return ok

    def _set_minimap_place_enabled(self, enabled: bool):
        """설정 변경을 worker 스레드에서 캐시 로드/해제에 반영한다."""
        enabled = bool(enabled)
        changed = enabled != self._minimap_place_enabled
        self._minimap_place_enabled = enabled
        if not changed:
            return
        self._reset_minimap_place_schedule()
        if not enabled:
            self.minimap_places.clear("disabled")
            self._minimap_place_loaded = False
            self._minimap_place_track_at = 0.0
            self._minimap_place_track_atlas = None
            return
        if self.minimap_places_store is None and self.matcher is not None and self._minimap_place_stamp:
            self.minimap_places_store = MinimapPlaceStore(
                self._minimap_place_dir or str(Path.home() / ".genshin-overlay" / "minimap-places"),
                self._minimap_place_stamp,
            )
        if not self._minimap_place_loaded:
            self._load_minimap_places()

    def _clear_minimap_places(self, reason: str = "manual") -> int:
        """메모리와 디스크의 장소 캐시를 모두 삭제한다(설정 UI의 캐시 삭제)."""
        count = len(self.minimap_places.entries)
        self.minimap_places.clear(reason)
        store = self.minimap_places_store
        if store is None and self._minimap_place_dir:
            # configure 전에 삭제 요청이 와도 디스크 캐시는 비운다.
            store = MinimapPlaceStore(
                self._minimap_place_dir,
                self._minimap_place_stamp or "manual",
            )
        if store is not None and not store.clear():
            log(
                "minimap place cache clear failed "
                f"reason={reason} error={store.last_error or '-'}"
            )
        else:
            log(f"minimap place cache clear reason={reason} entries={count}")
        self._minimap_place_loaded = True
        self._minimap_place_track_at = 0.0
        self._minimap_place_track_atlas = None
        self._reset_minimap_place_schedule()
        return count

    def _invalidate_minimap_anchor_track(self):
        """추적 기준이 바뀌어 앱 앵커의 dx/dy 기준이 더 이상 유효하지 않다."""
        self._minimap_anchor_track_valid = False

    def _minimap_anchor_player(self) -> tuple[float, float] | None:
        anchor = self._minimap_anchor
        if not anchor or not self._minimap_anchor_track_valid:
            return None
        if anchor.get("session") != self.minimap.session:
            return None
        try:
            scale = float(anchor["scale"])
            x = float(anchor["x"]) - (float(self.minimap.dx) - float(anchor["dx"])) * scale
            y = float(anchor["y"]) - (float(self.minimap.dy) - float(anchor["dy"])) * scale
        except (KeyError, TypeError, ValueError):
            return None
        if not (math.isfinite(x) and math.isfinite(y) and scale > 0):
            return None
        return x, y

    def _maybe_minimap_self_check(self, mm, packet, capture_width):
        """5초마다 미니맵 지형을 atlas 지도 이미지와 대조해 위치를 보정한다.

        지도창이 열려 있을 때만 켜진다. 미니맵 크롭과 atlas 특징점 인덱스의
        국소 매칭이 충분히 일치하고 이동량이 한 미니맵 반경 안일 때만 적용해,
        비슷한 지형으로 튀는 오매칭을 막는다. 성공하면 엔진의 추적 기준을
        새 절대 위치로 재기준화하고 같은 패킷에 resync를 실어 앱에 알린다.
        """
        if not self._minimap_self_check_enabled or self.map_open:
            return
        if self._suspended or not mm.get("visible") or mm.get("lost") or mm.get("warmup"):
            return
        if self._minimap_place_waiting_ack or self._minimap_close_pending:
            return
        anchor = self._minimap_anchor
        if not anchor or not self._minimap_anchor_track_valid or self.matcher is None:
            return
        if anchor.get("source") == "manual":
            return
        if anchor.get("floor_id") is not None:
            # atlas 전체 지도는 지상 기준이다. 층 지도는 큰 지도 보정에 맡긴다.
            return
        now = time.monotonic()
        if now < self._minimap_self_check_next_at:
            return
        self._minimap_self_check_next_at = now + max(2.0, float(self._minimap_self_check_interval))
        message = packet.get("minimap") or {}
        if message.get("calibration") or message.get("correction") or message.get("close_verify"):
            return
        expected = self._minimap_anchor_player()
        gray = getattr(self.minimap, "last_gray", None)
        if expected is None or gray is None:
            return
        try:
            anchor_scale = float(anchor["scale"])
            raw_map_id = anchor.get("map_id") or self._minimap_map_id
            if not isinstance(raw_map_id, int) or isinstance(raw_map_id, bool) or raw_map_id <= 0:
                return
            map_id = int(raw_map_id)
            floor_id = anchor.get("floor_id")
            if not math.isfinite(anchor_scale) or anchor_scale <= 0:
                return
            size = int(min(gray.shape[:2]))
            size -= size % 2
            if size < 80:
                return
            crop = gray[:size, :size]
            radius = size // 2
            player_center = None
            center = getattr(self.minimap, "center", None)
            origin = getattr(self.minimap, "last_crop_origin", None)
            if center and origin:
                px, py = float(center[0]) - float(origin[0]), float(center[1]) - float(origin[1])
                if 0 <= px < size and 0 <= py < size:
                    player_center = (px, py)
            search_radius = max(80.0, radius * anchor_scale * 1.2)
            result = self.matcher.localize_minimap(
                crop,
                expected=expected,
                expected_scale=anchor_scale,
                mask=tracking_mask(radius, player_center),
                search_radius=search_radius,
                min_inliers=10,
                max_scale_error=0.18,
            )
        except Exception as exc:
            log(f"minimap self check failed error={type(exc).__name__}: {exc}")
            return
        if result is None and not self._minimap_place_manual:
            # atlas 인덱스는 넓은 지도에 비해 성글 수 있다. 최근 경로에서
            # 저장한 미니맵 키프레임이 있으면 그 절대 위치를 보조로 쓴다.
            try:
                place = self.minimap_places.match(
                    crop,
                    map_id=map_id,
                    floor_id=None,
                    capture_width=float(capture_width),
                )
            except Exception:
                place = None
            if place is not None:
                px, py = float(place["x"]), float(place["y"])
                pscale = float(place["scale"])
                shift = (px - expected[0], py - expected[1])
                if (math.hypot(*shift) <= search_radius
                        and abs(pscale / anchor_scale - 1.0) <= 0.20):
                    result = {
                        "x": px, "y": py, "scale": pscale, "shift": shift,
                        "inliers": int(place.get("inliers") or 0),
                        "score": float(place.get("score") or 0),
                        "rotation": float(place.get("rotation") or 0),
                    }
        if result is None:
            return
        shift = result["shift"]
        max_shift = max(40.0, radius * anchor_scale * 0.9)
        shift_length = math.hypot(float(shift[0]), float(shift[1]))
        if shift_length > max_shift or shift_length < 1.5:
            # 1.5 atlas px 미만은 지도 중심에서 보이지 않는 흔들림이라
            # 추적 기준만 불필요하게 재설정하지 않는다.
            return
        old_x, old_y = expected
        self._minimap_anchor.update({
            "x": float(result["x"]),
            "y": float(result["y"]),
            "dx": 0.0,
            "dy": 0.0,
            "session": int(self.minimap.session),
        })
        self._minimap_anchor_track_valid = True
        self.minimap.rebase_after_correction(crop)
        self._minimap_self_check_id += 1
        resync = {
            "id": int(self._minimap_self_check_id),
            "session": int(self.minimap.session),
            "map_id": int(map_id),
            "floor_id": floor_id if isinstance(floor_id, int) and floor_id > 0 else None,
            "x": float(result["x"]),
            "y": float(result["y"]),
            "scale": float(result["scale"]),
            "shift": [float(shift[0]), float(shift[1])],
            "inliers": int(result["inliers"]),
            "score": float(result["score"]),
            "captured_at": packet.get("captured_at"),
        }
        if resync["captured_at"] is None:
            resync.pop("captured_at")
        message["dx"] = 0.0
        message["dy"] = 0.0
        message["reason"] = "지도 이미지 위치 보정"
        message["resync"] = resync
        packet["minimap"] = message
        self._minimap_self_check_last = resync
        log(
            "minimap self check applied "
            f"map={map_id} floor={floor_id or '-'} "
            f"shift={float(shift[0]):.1f},{float(shift[1]):.1f} "
            f"inliers={result['inliers']} score={float(result['score']):.2f} "
            f"anchor={old_x:.1f},{old_y:.1f}->{result['x']:.1f},{result['y']:.1f} "
            f"scale={result['scale']:.3f}"
        )

    def _arm_minimap_place_after_failure(self, delay: float = MINIMAP_PLACE_AFTER_CLOSE_FAILURE_SECONDS):
        """지도 닫힘/보정 실패로 앵커를 버린 직후 캐시 조회를 예약한다.

        지도가 닫힌 직후에는 앱이 아직 닫힘 검증/자동 보정 결과를 반영하는
        중일 수 있으므로 0.5초 뒤부터 시도한다. 이 함수는 lost를 직접 바꾸지
        않고, 이미 lost로 설정된 프레임에서 안전망 조회만 앞당긴다.
        """
        if not self._minimap_place_enabled:
            return
        self._minimap_place_lost_latched = True
        self._minimap_place_candidate = None
        self._minimap_place_candidate_at = 0.0
        self._minimap_place_backoff = 0
        self._minimap_place_waiting_ack = False
        self._minimap_place_next_at = time.monotonic() + max(0.0, float(delay))

    def _apply_minimap_place_ack(self):
        """앱이 장소 캐시 앵커를 적용했다고 확인한 뒤 추적 기준을 재설정한다.

        worker 스레드에서 실행해 프레임 처리 중인 tracker와 경합하지 않는다.
        """
        self.minimap.lost = False
        self.minimap.rebase_after_correction(getattr(self.minimap, "last_gray", None))
        self.minimap_checker.clear("place")
        anchor = self._minimap_anchor
        if anchor is not None:
            anchor["dx"] = 0.0
            anchor["dy"] = 0.0
            anchor["session"] = int(self.minimap.session)
        self._minimap_anchor_track_valid = True
        self._minimap_place_restores += 1
        self._save_minimap_places()
        log(
            "minimap place cache ack "
            f"map={self._minimap_map_id or '-'} floor={self._minimap_floor_id or '-'} "
            f"session={self.minimap.session}"
        )

    def _add_minimap_place_from_calibration(self, frame, circle, calibration):
        """자동 보정 성공 프레임을 장소 키프레임으로 저장한다.

        보정 결과의 anchor는 미니맵 크롭 중심의 atlas 좌표이므로, 같은 원/반경
        크롭을 그대로 캐시에 넣으면 저장 위치와 매칭 기준이 일치한다.
        """
        if not self._minimap_place_enabled:
            return
        try:
            map_id = int(calibration["map_id"])
            scale = float(calibration["scale"])
            ax = float(calibration["anchor_x"])
            ay = float(calibration["anchor_y"])
            inliers = int(calibration.get("inliers") or 0)
            score = float(calibration.get("score") or 0.0)
            rotation = float(calibration.get("rotation") or 0.0)
        except (KeyError, TypeError, ValueError):
            return
        radius = int(round(float(circle.get("radius", 0))))
        cx = int(round(float(circle.get("x", 0))))
        cy = int(round(float(circle.get("y", 0))))
        height, width = frame.shape[:2]
        if radius < 32 or cx - radius < 0 or cy - radius < 0 or cx + radius > width or cy + radius > height:
            return
        crop = frame[cy - radius:cy + radius, cx - radius:cx + radius]
        floor = calibration.get("floor_id")
        floor = int(floor) if isinstance(floor, int) and not isinstance(floor, bool) and floor > 0 else None
        entry = self.minimap_places.add_crop(
            crop,
            center_atlas=(ax, ay),
            scale=scale,
            capture_width=float(width),
            map_id=map_id,
            floor_id=floor,
            source="calibration",
            inliers=inliers,
            score=score,
            rotation=rotation,
        )
        if entry is not None:
            self._save_minimap_places(data_ids=(entry.id,))
            log(
                "minimap place cache add "
                f"id={entry.id} map={entry.map_id} floor={entry.floor_id or '-'} "
                f"atlas={entry.atlas_x:.1f},{entry.atlas_y:.1f} "
                f"scale={entry.scale:.4f} zoom={entry.zoom_level} "
                f"source=calibration inliers={entry.inliers} score={entry.score:.3f} "
                f"features={len(entry.keypoints)}"
            )

    def _maybe_add_minimap_place_from_tracking(self, mm, *, capture_width: float,
                                               now: float | None = None):
        """정상 추적 중 현재 프레임을 경로 키프레임 후보로 저장한다.

        앱이 동기화한 앵커·배율이 검증된 경우에만 쓴다. 수동 앵커와 장소
        캐시로 복원한 앵커는 다시 저장하지 않는다(자기 강화 방지). 같은
        장소는 dedupe되어 대부분의 호출이 저장 없이 끝난다.
        """
        if not self._minimap_place_enabled or self._minimap_place_manual or self.map_open:
            return None
        anchor = self._minimap_anchor
        if not anchor or not self._minimap_anchor_track_valid:
            return None
        if anchor.get("session") != self.minimap.session:
            return None
        if anchor.get("source") not in TRACK_WRITE_SOURCES or not anchor.get("scale_verified"):
            return None
        if not mm.get("visible") or mm.get("lost") or mm.get("warmup"):
            return None
        gray = getattr(self.minimap, "last_gray", None)
        if gray is None or gray.size == 0 or min(gray.shape[:2]) < 40:
            return None
        player = self._minimap_anchor_player()
        if player is None:
            return None
        if now is None:
            now = time.monotonic()
        last_at = self._minimap_place_track_at
        last_atlas = self._minimap_place_track_atlas
        moved = None if last_atlas is None else math.hypot(player[0] - last_atlas[0], player[1] - last_atlas[1])
        if (last_at and now - last_at < TRACK_MIN_INTERVAL_SECONDS
                and (moved is None or moved < TRACK_MIN_ATLAS_PX)):
            return None
        # dedupe로 저장이 생략돼도 다음 후보 시각은 갱신한다. 그렇지 않으면
        # 같은 장소에서 매 프레임 SIFT를 돌게 된다.
        self._minimap_place_track_at = now
        self._minimap_place_track_atlas = player
        map_id = anchor.get("map_id")
        if not isinstance(map_id, int) or isinstance(map_id, bool) or map_id <= 0:
            return None
        entry = self.minimap_places.add_crop(
            gray,
            center_atlas=player,
            scale=float(anchor["scale"]),
            capture_width=float(capture_width),
            map_id=map_id,
            floor_id=anchor.get("floor_id"),
            source="tracking",
            inliers=0,
            score=0.0,
            rotation=0.0,
        )
        if entry is not None:
            self._save_minimap_places(data_ids=(entry.id,))
            log(
                "minimap place cache add "
                f"id={entry.id} map={entry.map_id} floor={entry.floor_id or '-'} "
                f"atlas={entry.atlas_x:.1f},{entry.atlas_y:.1f} "
                f"scale={entry.scale:.4f} zoom={entry.zoom_level} "
                f"source=tracking features={len(entry.keypoints)}"
            )
        return entry

    def _add_minimap_place_from_map_anchor(self, anchor: dict):
        """큰 지도 앵커가 확정된 순간, 열기 직전 월드 프레임을 키프레임으로 쓴다.

        지도가 열려 있는 동안 플레이어는 움직이지 않으므로 close guard의
        마지막 월드 미니맵 중심은 방금 확인한 플레이어 atlas 좌표와 같다.
        """
        if not self._minimap_place_enabled or self._minimap_place_manual:
            return None
        guard = self._minimap_close_guard
        if not guard or not anchor.get("scale_verified"):
            return None
        if anchor.get("source") not in TRACK_WRITE_SOURCES:
            return None
        gray = guard.get("gray")
        if gray is None or gray.size == 0 or min(gray.shape[:2]) < 40:
            return None
        map_id = anchor.get("map_id")
        if not isinstance(map_id, int) or isinstance(map_id, bool) or map_id <= 0:
            return None
        entry = self.minimap_places.add_crop(
            gray,
            center_atlas=(float(anchor["x"]), float(anchor["y"])),
            scale=float(anchor["scale"]),
            capture_width=float(self.frame_size[0] or 1920),
            map_id=map_id,
            floor_id=anchor.get("floor_id"),
            source="tracking",
            inliers=0,
            score=0.0,
            rotation=0.0,
        )
        if entry is not None:
            self._save_minimap_places(data_ids=(entry.id,))
            log(
                "minimap place cache add "
                f"id={entry.id} map={entry.map_id} floor={entry.floor_id or '-'} "
                f"atlas={entry.atlas_x:.1f},{entry.atlas_y:.1f} "
                f"scale={entry.scale:.4f} zoom={entry.zoom_level} "
                f"source=map_anchor features={len(entry.keypoints)}"
            )
        return entry

    def _log_minimap_place_miss(self, reason: str, now: float):
        if reason == self._minimap_place_last_reason and now - self._minimap_place_last_log_at < MINIMAP_PLACE_LOG_INTERVAL_SECONDS:
            return
        self._minimap_place_last_reason = reason
        self._minimap_place_last_log_at = now
        log(
            "minimap place cache miss "
            f"reason={reason or '-'} entries={len(self.minimap_places.entries)} "
            f"map={self._minimap_map_id or '-'} floor={self._minimap_floor_id or '-'}"
        )

    def _schedule_minimap_place_retry(self, now: float, reason: str):
        delay = MINIMAP_PLACE_RETRY_BACKOFF[min(self._minimap_place_backoff, len(MINIMAP_PLACE_RETRY_BACKOFF) - 1)]
        self._minimap_place_backoff += 1
        self._minimap_place_next_at = now + delay
        self._log_minimap_place_miss(reason, now)

    def _minimap_place_message(self, candidate: dict, captured_at) -> dict:
        message = {
            "type": "engine.minimap.place",
            "session": int(self.minimap.session),
            "cache_id": str(candidate["cache_id"]),
            "map_id": int(candidate["map_id"]),
            "floor_id": candidate.get("floor_id"),
            "x": round(float(candidate["x"]), 3),
            "y": round(float(candidate["y"]), 3),
            "scale": round(float(candidate["scale"]), 6),
            "method": "sift",
            "inliers": int(candidate["inliers"]),
            "score": round(float(candidate["score"]), 4),
            "rotation": round(float(candidate["rotation"]), 5),
            "stable": True,
        }
        scale_1920 = candidate.get("scale_1920")
        if isinstance(scale_1920, (int, float)) and not isinstance(scale_1920, bool):
            message["scale_1920"] = round(float(scale_1920), 6)
        if captured_at is not None:
            message["captured_at"] = captured_at
        return message

    def _minimap_place_poll(self, mm, captured_at, *, capture_width: int | float,
                            now: float | None = None):
        """lost 상태에서 캐시 후보를 찾고, 0.6초 뒤 재확인까지 통과하면 전송한다.

        정상 추적/지도 열림/닫힘 검증/자동 보정 우선 상태에서는 아무 일도 하지
        않는다. 첫 후보만으로 앵커를 바꾸지 않아 오탐을 줄인다.
        """
        if not self._minimap_place_enabled or self._minimap_place_manual:
            return None
        if not isinstance(capture_width, (int, float)) or isinstance(capture_width, bool) or capture_width <= 0:
            return None
        if now is None:
            now = time.monotonic()
        lost = bool(mm.get("lost"))
        # 추적은 정상이지만 앱에 앵커가 없는 경우(앱 재시작 직후)도 디스크
        # 캐시로 복구할 수 있다. 앱이 아직 앵커 상태를 보내지 않았다면
        # 섣불리 덮지 않도록 조회하지 않는다.
        unattached = self._minimap_anchor_known and self._minimap_anchor is None
        if not lost and not unattached:
            self._minimap_place_lost_latched = False
            self._minimap_place_candidate = None
            return None
        if not self._minimap_place_lost_latched:
            # 새 lost/앵커 없음 구간. 이전 구간의 backoff를 이어받지 않는다.
            self._minimap_place_lost_latched = True
            self._minimap_place_candidate = None
            self._minimap_place_candidate_at = 0.0
            self._minimap_place_next_at = 0.0
            self._minimap_place_backoff = 0
            self._minimap_place_last_reason = ""
        if not mm.get("visible") or not self.minimap_places.has_entries:
            return None
        if self._minimap_close_pending or self._minimap_close_verify:
            return None
        if self.minimap_calibrator.has_reference:
            # 자동 보정이 아직 현재 지형을 확인 중이면 그 결과가 우선이다.
            return None
        if self._minimap_place_waiting_ack:
            if now < self._minimap_place_wait_until:
                return None
            # 앱 ack가 유실됐거나 적용이 거부됐다. 같은 후보를 매 프레임
            # 재전송하지 않고 1초 뒤부터 다시 조회한다.
            self._minimap_place_waiting_ack = False
            self._minimap_place_backoff = 0
            self._minimap_place_next_at = now + MINIMAP_PLACE_RETRY_BACKOFF[0]
        gray = getattr(self.minimap, "last_gray", None)
        if gray is None:
            return None
        # 확인 단계는 첫 후보 시각 기준 0.6초만 기다린다. 일반 backoff
        # next_at은 첫 조회에만 적용해야 재확인이 불필요하게 밀리지 않는다.
        if self._minimap_place_candidate is not None:
            if now - self._minimap_place_candidate_at < MINIMAP_PLACE_CONFIRM_SECONDS:
                return None
            first = self._minimap_place_candidate
            self._minimap_place_lookups += 1
            second = self.minimap_places.match(
                gray, map_id=self._minimap_map_id, floor_id=self._minimap_floor_id,
                capture_width=float(capture_width),
            )
            self._minimap_place_candidate = None
            if second is None or not place_candidates_consistent(first, second):
                reason = "confirm_mismatch" if second is not None else (self.minimap_places.last_reason or "no_match")
                self._schedule_minimap_place_retry(now, reason)
                return None
            self._minimap_place_backoff = 0
            self._minimap_place_hits += 1
            self._minimap_place_waiting_ack = True
            self._minimap_place_wait_until = now + MINIMAP_PLACE_ACK_TIMEOUT_SECONDS
            # 매칭 성공은 LRU/TTL 근거가 되므로 last_used_at을 디스크에 남긴다.
            self._save_minimap_places()
            message = self._minimap_place_message(second, captured_at)
            log(
                "minimap place cache emit "
                f"id={message['cache_id']} map={message['map_id']} "
                f"floor={message['floor_id'] or '-'} "
                f"atlas={message['x']:.1f},{message['y']:.1f} "
                f"scale={message['scale']:.4f} zoom={second.get('zoom_level', '-')} "
                f"entry_zoom={second.get('entry_zoom_level', '-')} "
                f"inliers={message['inliers']} "
                f"score={message['score']:.3f} session={message['session']}"
            )
            return message
        if now < self._minimap_place_next_at:
            return None
        self._minimap_place_lookups += 1
        result = self.minimap_places.match(
            gray, map_id=self._minimap_map_id, floor_id=self._minimap_floor_id,
            capture_width=float(capture_width),
        )
        if result is None:
            self._schedule_minimap_place_retry(now, self.minimap_places.last_reason or "no_match")
            return None
        self._minimap_place_candidate = result
        self._minimap_place_candidate_at = now
        self._minimap_place_next_at = now + MINIMAP_PLACE_CONFIRM_SECONDS
        log(
            "minimap place cache candidate "
            f"id={result['cache_id']} map={result['map_id']} floor={result['floor_id'] or '-'} "
            f"atlas={result['x']:.1f},{result['y']:.1f} "
            f"scale={result['scale']:.4f} zoom={result.get('zoom_level', '-')} "
            f"entry_zoom={result.get('entry_zoom_level', '-')} "
            f"inliers={result['inliers']} score={result['score']:.3f}"
        )
        return None

    def _snapshot_minimap_close_guard(self):
        """지도가 열리는 순간의 마지막 월드 미니맵을 보관한다.

        지도가 열려 있는 동안 플레이어는 움직이지 않으므로, 이 프레임과 지도
        닫힌 뒤 첫 안정 프레임은 같은 지형이어야 한다. 텔레포트했다면 다르다.
        """
        gray = getattr(self.minimap, "last_clean_gray", None)
        if gray is None:
            gray = getattr(self.minimap, "last_gray", None)
        if (gray is None or gray.size == 0 or min(gray.shape[:2]) < 40
                or not getattr(self.minimap, "visible", False)
                or getattr(self.minimap, "lost", False)):
            self._minimap_close_guard = None
            return
        self._minimap_close_guard = {
            "gray": gray.copy(),
            "dx": float(self.minimap.dx),
            "dy": float(self.minimap.dy),
            "session": int(self.minimap.session),
            "map_id": self._minimap_map_id,
            "floor_id": self._minimap_floor_id,
        }

    def _resolve_minimap_close_verify(self, mm):
        """지도 닫힘 직후 지형 비교를 한 번 수행하고 결과를 돌려준다.

        첫 안정 프레임이 아직 닫힘 애니메이션에 가려져 있으면 몇 프레임 더
        시도한다. 비교가 계속 실패하면 텔레포트로 확정해 lost로 만든다.
        """
        if not self._minimap_close_verify:
            return None
        current = getattr(self.minimap, "last_clean_gray", None)
        if current is None:
            current = getattr(self.minimap, "last_gray", None)
        if (not mm.get("visible") or mm.get("lost") or mm.get("warmup")
                or current is None):
            return None
        guard = self._minimap_close_guard
        if guard is None or guard["gray"].shape != current.shape:
            self._minimap_close_verify = False
            self._minimap_close_guard = None
            self._minimap_close_pending = False
            log("minimap close verify skipped reason=no_reference")
            return {"ok": None, "reason": "비교 기준 없음"}
        result = match_close_terrain(guard["gray"], current)
        if result is not None and result.get("same"):
            self._minimap_close_verify = False
            self._minimap_close_guard = None
            self._minimap_close_pending = False
            # 앱은 이 패킷의 shift로 앵커를 현재 위치에 맞추고 track을 0으로
            # 시작한다. 엔진도 같은 프레임을 새 기준으로 삼아야 다음 프레임의
            # dx/dy가 그 앵커와 일치한다.
            self.minimap.rebase_after_correction(self.minimap.last_gray)
            self._invalidate_minimap_anchor_track()
            mm["dx"] = 0.0
            mm["dy"] = 0.0
            sx, sy = result["center_shift"]
            log(
                "minimap close verify same "
                f"method={result['method']} inliers={result['inliers']} "
                f"shift={sx:.1f},{sy:.1f} scale={result['scale']:.4f}"
            )
            return {
                "ok": True,
                "method": result["method"],
                "scale_factor": round(float(result["scale"]), 6),
                "center_shift": [round(float(sx), 3), round(float(sy), 3)],
                "inliers": int(result["inliers"]),
                "score": round(float(result["score"]), 4),
                "reference_track": {"dx": round(guard["dx"], 3), "dy": round(guard["dy"], 3)},
                "reference_session": guard["session"],
                "map_id": guard["map_id"],
                "floor_id": guard["floor_id"],
            }
        self._minimap_close_verify_tries += 1
        if self._minimap_close_verify_tries < 3:
            # 닫힘 애니메이션이 아직 미니맵을 덮고 있을 수 있다. 다음 안정
            # 프레임에서 다시 비교한다.
            return None
        self._minimap_close_verify = False
        self._minimap_close_guard = None
        if result is None:
            log("minimap close verify skipped reason=compare_failed")
            self._minimap_close_pending = False
            return {"ok": None, "reason": "비교 불가"}
        if self.minimap_calibrator.has_reference:
            # 작은 미니맵 두 장 비교는 닫힌 뒤 크게 이동하면 겹치는 지형이
            # 줄어 실패할 수 있다. 큰 지도 기준을 가진 보정기는 더 넓은
            # 문맥으로 같은 지형인지 확인할 수 있으므로, 그 결과를 기다린다.
            # 앱은 이 동안 마커를 숨긴 채 유지한다.
            log(
                "minimap close verify mismatch · waiting for calibration "
                f"score={result.get('score', 0):.3f} inliers={result.get('inliers', 0)}"
            )
            return None
        # 큰 지도 기준도 없으면 옛 앵커를 검증할 방법이 없다. 잘못된 위치를
        # 표시하지 않도록 앵커를 버린다.
        self._minimap_close_pending = False
        self.minimap.lost = True
        self.minimap_checker.clear("teleport")
        self.minimap_calibrator.clear()
        self._arm_minimap_place_after_failure()
        mm["lost"] = True
        mm["reason"] = "텔레포트 감지 · 지도 재개방 필요"
        log(
            "minimap close verify mismatch · teleport "
            f"score={result.get('score', 0):.3f} inliers={result.get('inliers', 0)}"
        )
        return {
            "ok": False,
            "reason": "지형 불일치 · 텔레포트 의심",
            "score": round(float(result.get("score", 0.0)), 4),
            "inliers": int(result.get("inliers", 0)),
        }

    def minimap_message(self, *, visible, lost, circle=None, dx=0., dy=0., reason=None, captured_at=None, calibration=None, correction=None, close_verify=None, resync=None, hud=True):
        if circle is None:
            circle = {"x": 0., "y": 0., "radius": 0.}
        msg = {"type": "engine.minimap", "visible": bool(visible), "hud": bool(hud), "lost": bool(lost),
               "circle": circle, "dx": float(dx), "dy": float(dy),
               "session": int(self.minimap.session)}
        if reason:
            msg["reason"] = str(reason)
        if captured_at is not None:
            msg["captured_at"] = captured_at
        if calibration is not None:
            msg["calibration"] = calibration
        if correction is not None:
            msg["correction"] = correction
        if close_verify is not None:
            msg["close_verify"] = close_verify
        if resync is not None:
            msg["resync"] = resync
        return msg

    async def handle_command(self, cmd, socket):
        kind = cmd.get("type")
        if cmd.get("v") != PROTOCOL_V:
            raise ValueError("unsupported protocol version")
        if kind == "app.ping":
            await self.send(socket, self.status_message(self.status, self.status_detail)); return
        forbidden = kind in ("app.list_windows", "app.select_window") or (kind in ("app.set_source", "app.start_capture") and cmd.get("source", self.source) != "fixture")
        if forbidden and os.environ.get("GENSHIN_OVERLAY_GUARD_NOCAPTURE") == "1":
            await self.send_error(socket, "capture", f"fixture 가드: {kind} 금지"); return
        if kind == "app.configure":
            cfg = cmd.get("config")
            if not isinstance(cfg, dict): raise ValueError("config required")
            requested = cfg.get("capture_source", self.source)
            if requested not in ("fixture", "window"): raise ValueError("invalid capture_source")
            if os.environ.get("GENSHIN_OVERLAY_GUARD_NOCAPTURE") == "1" and requested != "fixture": raise ValueError("fixture-only configuration")
            self.source = requested
            if cfg != self.config:
                self.capture_enabled = False
                await self.invalidate("configure")
                await self.work(self._configure, cfg)
            # Fixture is a deterministic test source, never a live screen. Kept
            # auto-start for existing fixture tools and protocol integration tests.
            if self.source == "fixture": self.capture_enabled = True
            await self.set_status("idle", "configured")
            if not self.engine_hello_sent:
                import cv2, numpy
                self.engine_hello_sent = True
                await self.send(socket, {"type": "engine.hello", "engine": self.engine_version, "python": sys.version.split()[0], "cv2": cv2.__version__, "numpy": numpy.__version__})
            return
        if kind == "app.list_windows":
            if self.capture is None: self.capture = self._capture_factory("")
            await self.send(socket, await self.work(self.capture.gamewindows_message)); return
        if kind == "app.select_window":
            pid = cmd.get("pid")
            if not isinstance(pid, int) or isinstance(pid, bool) or pid <= 0: raise ValueError("invalid pid")
            self.capture_enabled = False
            await self.invalidate("window_changed", window=True)
            if self.capture is None: self.capture = self._capture_factory("")
            await self.work(self.capture.close)
            error = await self.work(self.capture.connect, pid, cmd.get("title", ""), cmd.get("window_id"))
            await self.work(self._reset)
            self.frame_count = self.last_frame_at = 0
            self._last_preview_at = 0.0
            self.frame_size = [0, 0]
            self.game_pid, self.game_id, self.game_hint = (None, None, "") if error else (pid, self.capture.window_id, cmd.get("title", ""))
            await self.set_status("failed" if error else "primary_ok", error or "게임 창 선택됨; 캡처 시작을 눌러야 합니다")
            return
        if kind in ("app.set_source", "app.start_capture"):
            source = cmd.get("source", self.source)
            if source not in ("fixture", "window"): raise ValueError("invalid source")
            if source != self.source:
                self.capture_enabled = False
                await self.invalidate("source_changed", window=True)
                await self.work(self._reset)
                if self.capture: await self.work(self.capture.close)
                self.source = source
                if source == "fixture" and self.config: await self.work(self._make_fixture)
            if kind == "app.start_capture":
                if not self.config or self.matcher is None: raise ValueError("engine not configured")
                if source == "window" and (not self.capture or self.capture.window_id is None):
                    await self.set_status("failed", "먼저 게임 창을 선택해야 합니다"); return
                if source == "fixture" and self._fixture_iter is None: await self.work(self._make_fixture)
                self.last_frame_at = 0
                self.capture_enabled = True
                if source == "window":
                    # 첫 지도 열기에서 100MB floor index를 기다리지 않도록
                    # 캡처 시작 시 백그라운드로 준비한다.
                    warm = getattr(self.matcher, "warm_floor_index", None)
                    if callable(warm):
                        warm()
                await self.set_status("capturing", f"{source} 캡처 시작")
            return
        if kind == "app.stop_capture":
            self.capture_enabled = False
            await self.invalidate("stopped", window=True)
            if self.capture: await self.work(self.capture.close)
            await self.work(self._reset)
            if self.matcher and hasattr(self.matcher, "release_floor_index"):
                await self.work(self.matcher.release_floor_index)
            await self.set_status("idle", "캡처 중지")
            return
        if kind == "app.invalidate_view":
            if not self.capture_enabled:return
            # Fence an old worker result immediately, before waiting for it.
            self.generation+=1
            self.last_location=None
            self._location_provisional=False
            await self.broadcast(self.lost_location("지도 조작 시작 · 마커 숨김"))
            await self.work(self._invalidate_view)
            return
        if kind == "app.set_masks":
            rects = cmd.get("rects", [])
            if not isinstance(rects, list) or len(rects) > 64: raise ValueError("invalid masks")
            for r in rects:
                if not isinstance(r, dict) or any(not isinstance(r.get(k), (int, float)) or not 0 <= r[k] <= 1 for k in ("x", "y", "width", "height")):
                    raise ValueError("mask coordinates must be normalized")
            self._masks = rects; return
        if kind == "app.set_map_icons":
            enabled = cmd.get("enabled")
            if not isinstance(enabled, bool): raise ValueError("invalid map icons enabled")
            self.map_icons_enabled = enabled
            self._map_icon_last_at = -1e9
            log(f"map icons {'enabled' if enabled else 'disabled'} by command")
            return
        if kind == "app.set_layer":
            fid, mid = cmd.get("floor_id"), cmd.get("map_id")
            if cmd.get("mode") not in ("auto", "surface", "floor"): raise ValueError("invalid layer mode")
            if cmd.get("mode") == "floor" and fid is None: raise ValueError("floor_id required")
            if fid is not None and (not isinstance(fid, int) or fid <= 0): raise ValueError("invalid floor_id")
            if mid is not None and (not isinstance(mid, int) or mid <= 0): raise ValueError("invalid map_id")
            self.floor_hint, self.map_hint = fid, mid
            self.surface_only = cmd.get("mode") == "surface"
            self._minimap_map_id = mid
            self._minimap_floor_id = fid
            await self.invalidate("manual_layer_changed")
            await self.work(self._reset)
            return
        if kind == "app.minimap_place_clear":
            await self.work(self._clear_minimap_places, "manual")
            await self.send(socket, self.status_message(self.status, self.status_detail))
            return
        if kind == "app.minimap_self_check":
            enabled = cmd.get("enabled")
            if not isinstance(enabled, bool):
                raise ValueError("minimap self check enabled required")
            interval = cmd.get("interval_s", 5.0)
            if (not isinstance(interval, (int, float)) or isinstance(interval, bool)
                    or not math.isfinite(float(interval))):
                raise ValueError("invalid minimap self check interval")
            self._minimap_self_check_enabled = enabled
            self._minimap_self_check_interval = min(60.0, max(2.0, float(interval)))
            self._minimap_self_check_next_at = 0.0
            log(
                f"minimap self check {'enabled' if enabled else 'disabled'} "
                f"interval={self._minimap_self_check_interval:.1f}s"
            )
            return
        if kind == "app.set_minimap_fps":
            fps = cmd.get("fps")
            if (not isinstance(fps, (int, float)) or isinstance(fps, bool)
                    or not math.isfinite(float(fps)) or float(fps) <= 0):
                raise ValueError("invalid minimap fps")
            clamped = minimap_capture_fps({"minimap_fps": float(fps)})
            self.config = {**self.config, "minimap_fps": clamped}
            self._sync_capture_interval()
            log(f"minimap capture fps={clamped:.0f}")
            return
        if kind == "app.minimap_anchor":
            anchored = cmd.get("anchored")
            if not isinstance(anchored, bool):
                raise ValueError("anchored required")
            enabled = cmd.get("enabled")
            if enabled is not None:
                if not isinstance(enabled, bool):
                    raise ValueError("invalid minimap place cache flag")
            source = cmd.get("source")
            if source is not None and source not in ("player", "center", "manual", "auto", "place"):
                raise ValueError("invalid minimap anchor source")
            scale_verified = cmd.get("scale_verified")
            if scale_verified is not None and not isinstance(scale_verified, bool):
                raise ValueError("invalid minimap anchor scale flag")
            for key in ("map_id", "floor_id"):
                value = cmd.get(key)
                if value is not None and (not isinstance(value, int) or isinstance(value, bool) or value <= 0):
                    raise ValueError(f"invalid {key}")
            if anchored:
                for key in ("x", "y"):
                    value = cmd.get(key)
                    if not isinstance(value, (int, float)) or isinstance(value, bool) or not math.isfinite(float(value)):
                        raise ValueError(f"invalid minimap anchor {key}")
                scale = cmd.get("scale")
                if not isinstance(scale, (int, float)) or isinstance(scale, bool) or not math.isfinite(float(scale)) or scale <= 0:
                    raise ValueError("invalid minimap anchor scale")
            else:
                for key in ("x", "y", "scale"):
                    value = cmd.get(key)
                    if value is not None and (not isinstance(value, (int, float)) or isinstance(value, bool) or not math.isfinite(float(value))):
                        raise ValueError(f"invalid minimap anchor {key}")
            if "map_id" in cmd:
                self._minimap_map_id = cmd.get("map_id")
            if "floor_id" in cmd:
                self._minimap_floor_id = cmd.get("floor_id")
            was_anchored = self._minimap_anchor is not None
            was_waiting = self._minimap_place_waiting_ack
            self._minimap_anchor_known = True
            if enabled is not None and enabled != self._minimap_place_enabled:
                await self.work(self._set_minimap_place_enabled, enabled)
            if anchored:
                if source == "manual":
                    self._minimap_place_manual = True
                elif source in ("player", "center", "auto", "place"):
                    self._minimap_place_manual = False
                self._minimap_anchor = {
                    "x": float(cmd["x"]),
                    "y": float(cmd["y"]),
                    "scale": float(cmd["scale"]),
                    "map_id": cmd.get("map_id", self._minimap_map_id),
                    "floor_id": cmd.get("floor_id", self._minimap_floor_id),
                    "source": source,
                    "scale_verified": bool(scale_verified),
                    "dx": float(self.minimap.dx),
                    "dy": float(self.minimap.dy),
                    "session": int(self.minimap.session),
                }
                self._minimap_anchor_track_valid = True
                self._reset_minimap_place_schedule()
                if was_waiting and source == "place":
                    # 장소 캐시 앵커를 앱이 적용했다. 이제부터 현재 프레임을
                    # 새 추적 기준으로 삼아 dx/dy를 0에서 누적한다. 프레임
                    # worker와 tracker를 동시에 만지지 않도록 worker에서 실행한다.
                    await self.work(self._apply_minimap_place_ack)
                elif self.map_open and not was_anchored:
                    # 큰 지도 앵커 확정 직후, 열기 직전 월드 프레임을 저장한다.
                    await self.work(self._add_minimap_place_from_map_anchor, dict(self._minimap_anchor))
            else:
                self._minimap_place_manual = False
                self._minimap_anchor = None
                self._minimap_anchor_track_valid = False
                if was_anchored:
                    self._reset_minimap_place_schedule()
            return
        if kind == "app.shutdown":
            self.running = self.capture_enabled = False
            await self.invalidate("shutdown", window=True)
            if self.capture: await self.work(self.capture.close)
            return
        raise ValueError(f"unknown command {kind}")

    def _map_icons_for_frame(self, frame, capture_width, mask_rects, now, location):
        """Detect native map icons for a validated pose (best effort).

        Returns ``None`` when detection is disabled/throttled/pose-gated, or a
        list of protocol-ready icon dicts (possibly empty).  Callers attach the
        list to the location dict; no separate message is sent.
        """
        if not self.map_icons_enabled:
            return None
        detector = self.map_icon_detector
        if detector is None or not getattr(detector, "available", False):
            return None
        if not isinstance(location, dict):
            return None
        if now - self._map_icon_last_at < .5:
            return None
        if not (float(location.get("inliers", 0) or 0) >= 12
                and float(location.get("ratio", 0) or 0) >= .45
                and location.get("layer_known") is not False):
            return None
        self._map_icon_last_at = now
        started = time.perf_counter()
        try:
            icons = detector.detect(
                frame, capture_width=capture_width, mask_rects=mask_rects, now=now,
            )
            elapsed_ms = (time.perf_counter() - started) * 1000
            payload = [
                {"kind": icon.kind, "x": round(float(icon.x), 2),
                 "y": round(float(icon.y), 2), "confidence": round(float(icon.confidence), 3)}
                for icon in icons
            ]
            if now - self._map_icon_last_log_at >= 1.0:
                self._map_icon_last_log_at = now
                counts = {}
                for icon in payload:
                    counts[icon["kind"]] = counts.get(icon["kind"], 0) + 1
                kinds = ",".join(f"{kind}:{count}" for kind, count in sorted(counts.items())) or "-"
                log(f"map icons detect count={len(payload)} kinds={kinds} ms={elapsed_ms:.1f}")
            return payload
        except Exception as exc:
            # Icon detection must never affect location tracking.
            if now - self._map_icon_last_log_at >= 1.0:
                self._map_icon_last_log_at = now
                log(f"map icons detect failed {type(exc).__name__}: {exc}")
            return None

    def _process(self, masks, floor_hint, surface_only):
        begun=time.perf_counter()
        captured_at=time.time()*1000
        resumed = False
        if self.source == "fixture":
            try:
                entry = next(self._fixture_iter)
            except StopIteration:
                return {"ended": True}
            frame = self.fixture.make_frame(entry)
            window = None
        else:
            try:
                frame, rect = self.capture.capture()
                window = self.capture.state.message()
                window["capture_width"], window["capture_height"] = frame.shape[1], frame.shape[0]
                if time.monotonic() - self._last_preview_at >= 5:
                    self._last_preview_at = time.monotonic()
                    preview = frame_preview(frame)
                    if preview:
                        window["preview"] = preview
                        window["preview_at"] = int(time.time() * 1000)
                resumed = self._resume_capture()
            except CaptureUnavailable as e:
                if self._keep_suspended_on_capture_error(e.state):
                    return self._suspend_capture(e.state)
                self._reset()
                return {"unavailable": e.state.message()}
        capture_done=time.perf_counter()
        if window is not None:
            client=getattr(self.capture.provider,'screenkit',None)
            captured_at=getattr(client,'last_header',{}).get('captured_at',captured_at)
        h, w = frame.shape[:2]
        excluded = [{"x": r["x"] * w, "y": r["y"] * h, "width": r["width"] * w, "height": r["height"] * h} for r in masks]
        isolated = self.source == "fixture" or bool(getattr(self.capture.provider, "isolated", False)) or bool(self.config.get("capture_excludes_overlay", False))
        exclusions_detect = () if isolated else excluded
        now_mono = time.monotonic()
        # 변화 없는 프레임 힌트. 큰 지도 정지 화면에서 detect/motion을 건너뛴다.
        # fixture는 결정적 테스트 소스라 항상 전체 경로를 돈다.
        changed = self.frames.update(frame) if self.source == "window" else True
        static_map = (self.source == "window" and self.map_open
                      and self._settled_location is not None and not changed
                      and now_mono - self._last_map_full_at < .5)
        if static_map:
            # 정지 지도: 마지막 검출 결과를 그대로 유지한다. 0.5초마다 아래 전체
            # 경로가 한 번씩 돌아 패널 전환/느린 변화/지도 닫힘을 확인한다.
            base = self._last_detection or {}
            detection = {**base, "map_open": True, "close_frames": 0,
                         "open_frames": getattr(self.detector, "open_streak", 0),
                         "method": base.get("method", "template_anchors"),
                         "score": float(base.get("score", self.last_detection_score)),
                         "masked_regions": list(base.get("masked_regions", [])),
                         "evidence": dict(base.get("evidence", {}))}
            packet = {"window": window, "detection": detection, "location": self._settled_location,
                      "frame_size": [w, h], "captured_at": captured_at, "resumed": resumed,
                      "unchanged": True,
                      "timings": {"capture_ms": (capture_done - begun) * 1000,
                                  "detect_ms": 0.0, "match_ms": 0.0}}
            self.minimap.reset()
            self._invalidate_minimap_anchor_track()
            packet["minimap"] = self.minimap_message(
                visible=False, lost=False, circle=minimap_circle(w, h),
                reason="지도 정지", captured_at=captured_at,
            )
            return packet
        # 지도 열림 중 닫힘 증거만 싸게 확인: 전체 detect(수백 ms)를 기다리지
        # 않고 첫 증거 소실 프레임에 마커를 숨긴다. 닫힘 상태 확정은 기존
        # 히스테리시스가 이어서 담당한다.
        quick_closed = False
        if (self.source == "window" and self.map_open and changed
                and self._last_detection is not None
                and now_mono >= self._resume_open_hold_until):
            # 복귀 직후 1초는 검은/로딩 프레임을 닫힘으로 확정하지 않는다.
            # 전체 detect의 hold 가드와 같은 이유로 quick_close도 건너뛴다.
            quick = getattr(self.detector, "quick_close", None)
            if callable(quick):
                try:
                    quick_closed = bool(quick(frame, exclusions_detect))
                except Exception:
                    quick_closed = False
        # 절전(딥 아이들): window 소스에서만. fixture는 결정적 셀프테스트 소스라 그대로 둔다.
        deep = (self.source == "window" and not self.map_open
                and getattr(self.detector, "has_lock", False)
                and now_mono - self._active_at >= 2.0)
        full_reason = "active"
        if quick_closed:
            # 첫 고신뢰 닫힘 증거(닫기·톱니·별 앵커가 모두 사라지고 상세 패널도
            # 없음)에서 바로 숨긴다. 상세 패널 전환은 quick_close가 반전 글리프/
            # 패널 본체로 걸러 내므로 한 프레임만으로도 오탐이 낮다. 기존 닫힘
            # 히스테리시스는 다음 전체 detect를 위한 내부 상태로만 채운다.
            base = self._last_detection or {}
            required = max(1, int(getattr(self.detector, "close_frames_required", 1)))
            if hasattr(self.detector, "close_streak"):
                self.detector.close_streak = required
            if hasattr(self.detector, "open_streak"):
                self.detector.open_streak = 0
            if hasattr(self.detector, "is_open"):
                self.detector.is_open = False
            if getattr(self.detector, "last_quick_close_scene_cut", False):
                # 장면 전환(텔레포트/로딩/컷신)으로 즉시 닫힌 프레임: 합성 결과도
                # 장면 전환 닫힘으로 표시해 앱이 같은 전환으로 처리하게 한다.
                detection = {**base, "map_open": False, "method": "scene_cut",
                             "score": 0.0, "close_frames": required,
                             "open_frames": 0, "menu_open": False,
                             "masked_regions": [], "evidence": {},
                             "scene_cut": True}
            else:
                detection = {**base, "map_open": False, "close_frames": required,
                             "open_frames": 0,
                             "masked_regions": list(base.get("masked_regions", [])),
                             "evidence": dict(base.get("evidence", {}))}
            self._last_detection = detection
        elif deep:
            self._idle_polls += 1
            # 미니맵 이동 중에는 30~60fps 폴링이므로 안전망 전체 detect를 2초에 한 번만
            # 돌린다. 저가 precheck는 화면이 실제로 바뀐 프레임에서만 호출한다.
            safety = 2.0 if self._minimap_live else 4.0
            # 추적 캡처는 30~60fps를 유지하되, 지도 열림을 찾는 precheck는 별도 간격으로
            # 낮춘다. 매 캡처마다 전체 템플릿 스윕을 돌리면 이동 중 CPU의 큰 부분을
            # 차지한다. 100ms(10fps)면 지도 열림 감지 지연에 미치는 영향이 작다.
            precheck_interval = .10 if self._minimap_live else .25
            if now_mono - self._last_full_at >= safety:
                full_reason = "periodic"
            elif changed and now_mono - self._last_precheck_at >= precheck_interval:
                self._last_precheck_at = now_mono
                full_reason = "precheck" if self.detector.precheck(frame, exclusions_detect) else None
            else:
                full_reason = None             # 저가 검사/정지 힌트로 닫힘 유지
        elif (self.source == "window" and not self.map_open
              and not getattr(self.detector, "has_lock", False)
              and hasattr(self.detector, "precheck")):
            # 첫 지도 열기 전에는 잠금이 없어 precheck가 fail-open이다. 매 프레임
            # 전체 detect(수백 ms)를 돌리지 않고 3폴링마다 확인해 첫 열림을 잡는다.
            # precheck가 없는 구형 detector는 계약대로 절전하지 않는다.
            self._idle_polls += 1
            full_reason = "periodic" if self._idle_polls % 3 == 0 else None
        else:
            self._idle_polls = 0
        if quick_closed:
            pass  # 위에서 만든 닫힘 증거 detection을 그대로 쓴다.
        elif full_reason is not None:
            self._last_full_at = now_mono
            detection = self.detector.detect(frame, exclusions_detect)
            self._menu_open = bool(detection.get("menu_open", False))
            if self.map_open:
                self._last_map_full_at = now_mono
            self._last_detection = detection
            if (not detection["map_open"] and self.map_open
                    and now_mono < self._resume_open_hold_until):
                # 최소화에서 돌아온 직후의 검은/로딩 프레임으로 지도가 닫혔다고
                # 확정하지 않는다. 잠깐의 재렌더링을 지도 닫힘으로 오인하면
                # 앱이 오버레이를 숨겼다가 4프레임 뒤 다시 여는 깜빡임이 생긴다.
                detection["map_open"] = True
                detection["close_frames"] = 0
                if hasattr(self.detector, "is_open"):
                    self.detector.is_open = True
                if hasattr(self.detector, "close_streak"):
                    self.detector.close_streak = 0
            if detection["map_open"] and now_mono < self._map_close_hold_until:
                # 방금 닫힌 지도의 애니메이션 프레임을 새 열림으로 확정하지 않는다.
                # 이 오탐이 앱의 미니맵 마커를 지우고, 다시 닫힘/열림을 반복시켰다.
                detection = {**detection, "map_open": False, "open_frames": 0,
                             "close_frames": max(1, int(getattr(self.detector, "close_frames_required", 1))),
                             "masked_regions": [], "evidence": {}}
                self._last_detection = detection
                if hasattr(self.detector, "is_open"):
                    self.detector.is_open = False
                if hasattr(self.detector, "open_streak"):
                    self.detector.open_streak = 0
                if hasattr(self.detector, "strong_open_streak"):
                    self.detector.strong_open_streak = 0
                log("map open suppressed during close hold "
                    f"score={float(detection.get('score', 0.0)):.3f} "
                    f"method={detection.get('method')} remaining={self._map_close_hold_until - now_mono:.2f}s")
            if detection["map_open"] or full_reason == "precheck":
                # 실제 열림 또는 precheck 힌트(오탐 포함) 후에는 0.25s 폴링으로 빠르게 수렴.
                # 열림이 아니면 2초 후 다시 절전된다.
                self._active_at = now_mono
            _world_ev = (detection.get("evidence", {}) or {}).get("world_compass")
            if _world_ev is not None:
                _world_thr = max(float(getattr(self.detector, "world_score_required", 0.85)),
                                 float(getattr(self.detector, "open_score_required", 0.78)))
                self._hud_world_confirmed = float(_world_ev.get("score", 0.0) or 0.0) >= _world_thr
            else:
                # 월드 나침반 증거가 없는 전체 detect(메뉴·인벤토리 등)는 미확정.
                self._hud_world_confirmed = False
        else:
            # 스트릭/상태를 건드리지 않는 합성 닫힘 결과 — 이 프레임은 detect를 돌리지 않았다.
            # 메뉴 상태는 마지막 실측값을 물려받는다(합성 프레임에서 메뉴 숨김이 풀리면 깜빡인다).
            detection = {"map_open": False, "method": "template_anchors", "score": 0.0,
                         "menu_open": self._menu_open,
                         "open_frames": getattr(self.detector, "open_streak", 0),
                         "close_frames": getattr(self.detector, "close_streak", 0),
                         "masked_regions": [], "evidence": {}}
        detected_at=time.perf_counter()
        packet={"window":window,"detection":detection,"location":None,"frame_size":[w,h],"captured_at":captured_at,
                "resumed": resumed, "timings":{"capture_ms":(capture_done-begun)*1000,"detect_ms":(detected_at-capture_done)*1000,"match_ms":0.}}
        if detection["map_open"] and not self.map_open:
            # 새 큰 지도 세션. 이전 세션의 기준 프레임으로 미니맵을 보정하지 않는다.
            self._snapshot_minimap_close_guard()
            self._minimap_close_verify = False
            self._minimap_close_verify_tries = 0
            self._minimap_close_pending = False
            self.minimap_calibrator.clear()
            self.minimap_checker.clear("map_open")
            self._location_view = None
            self._marker_retry_at = 0.0
            self._marker_retries = 0
            self._map_icon_last_at = -1e9
            self._menu_was_open = False
            self._menu_guard = None
            self._menu_verify_pending = False
            self._menu_verify_confident = False
            self._menu_verify_tries = 0
            self._menu_clean_streak = 0
            self._guard_clean_streak = 0
            self._tracking_abnormal_prev = False
            self._hud_was_present = True
            self._hud_world_confirmed = False
        if self.map_open and not detection["map_open"]:
            # 닫힘 애니메이션 프레임은 미니맵 추적·자동 보정 기준으로 쓰지 않는다.
            # step()이 강제 세션 리셋과 0.35초 유예를 시작한다.
            self.matcher.reset(); self.motion.reset(); self._settled_location=None
            if hasattr(self.matcher, "release_caches"):
                self.matcher.release_caches()
            self._location_view=None
            self._last_match_attempt=-1e9
            packet["minimap"] = self.minimap_message(
                visible=False, lost=False, circle=minimap_circle(w, h),
                reason="지도 닫힘", captured_at=packet.get("captured_at"),
            )
            return packet
        if not detection["map_open"]:
            self.matcher.reset();self.motion.reset();self._settled_location=None;self._location_view=None
            self._last_match_attempt=-1e9
            if time.monotonic() < self._minimap_resume_at:
                # The big-map close animation still shows map UI in the corner.
                # Do not use those frames as the minimap tracking baseline.
                packet["minimap"] = self.minimap_message(
                    visible=False, lost=False, circle=minimap_circle(w, h),
                    reason="미니맵 준비 중", captured_at=packet.get("captured_at"),
                )
                return packet
            open_frames = int(detection.get("open_frames", 0) or 0)
            if open_frames > 0:
                # 지도 열림 애니메이션이 미니맵 위를 덮는 동안 LK는 지도 UI의
                # 이동을 지형 이동으로 오인한다. 그 이동량을 dx/dy에 더하면
                # 지도가 열리기 직전 마커가 수십 px 밀려난다. 마지막 안정
                # 위치를 유지하고 추적 기준만 다음 월드 프레임에서 새로 잡는다.
                self.minimap.hold(reason="지도 여는 중")
                if not self._minimap_open_hold_logged:
                    self._minimap_open_hold_logged = True
                    log(
                        "minimap hold during map open transition "
                        f"open_frames={open_frames} "
                        f"score={float(detection.get('score', 0.0)):.3f}"
                    )
                packet["minimap"] = self.minimap_message(
                    visible=False, lost=False, circle=minimap_circle(w, h),
                    reason="지도 여는 중", captured_at=packet.get("captured_at"),
                )
                return packet
            self._minimap_open_hold_logged = False
            if detection.get("menu_open"):
                # ESC·메뉴 화면: 게임도 지도도 아닌 화면이므로 마커를 숨기고
                # 추적 기준만 동결한다(복귀 시 같은 앵커로 이어지게 hold()).
                # 진입 첫 프레임이면 복귀 시 가드 재대조를 예약한다. 열림
                # 애니메이션 동안 이미 오염된 dx/dy는 여기서 되돌리지 않고,
                # 복귀 후 가드 프레임과의 절대 대조로 되돌린다.
                if not self._menu_was_open:
                    self._menu_verify_pending = self._menu_guard is not None
                    self._menu_verify_confident = self._menu_guard is not None
                    self._menu_verify_tries = 0
                    self._menu_clean_streak = 0
                    if self._menu_guard is not None:
                        log(f"menu entry: guard=yes age={now_mono - float(self._menu_guard['at']):.2f}s")
                    else:
                        log("menu entry: guard=none")
                self._menu_was_open = True
                self.minimap.hold(reason="메뉴 화면")
                packet["minimap"] = self.minimap_message(
                    visible=False, lost=self.minimap.lost, hud=False,
                    circle=minimap_circle(w, h),
                    dx=self.minimap.dx, dy=self.minimap.dy,
                    reason="메뉴 화면", captured_at=packet.get("captured_at"),
                )
                return packet
            self._menu_was_open = False
            if (self._menu_verify_pending and not self._hud_world_confirmed
                    and detect_player_center(frame, minimap_circle(w, h)) is None):
                # 복귀 대조 대기 중 받침이 없는 프레임(닫힘 페이드/블러)은
                # step()에 넣지 않고 동결한다. 밟으면 failures/blank가 쌓여
                # lost가 확정되고 대조가 무효화된다. 월드 HUD가 확인된
                # 프레임은 설원 받침 미검출이어도 정상 월드로 보고 진행한다.
                self.minimap.hold(reason="메뉴 복귀 확인 중")
                packet["minimap"] = self.minimap_message(
                    visible=False, lost=False, hud=False, circle=minimap_circle(w, h),
                    dx=self.minimap.dx, dy=self.minimap.dy,
                    reason="메뉴 복귀 확인 중", captured_at=packet.get("captured_at"),
                )
                return packet
            mm = self.minimap.step(
                frame,
                hud_confirmed=self._hud_world_confirmed,
                map_close_wait=self._minimap_close_pending,
            )
            mm_circle = mm.get("circle") or minimap_circle(w, h)
            # 깨끗한 프레임: 받침 검출 + 광류 성공 + (기준 프레임이거나 적용
            # 이동량이 작음). 메뉴 애니메이션 구간은 이 조건을 통과하지 못한다.
            _delta = mm.get("delta")
            _clean = bool(mm["visible"] and not mm["lost"] and mm.get("hud", True)
                          and mm.get("pedestal") and mm.get("flow_ok")
                          and (_delta is None or math.hypot(_delta[0], _delta[1]) <= float(mm_circle["radius"]) * 0.12))
            # HUD 부재로 동결되는 전이(인벤토리·캐릭터·퀘스트창 등 menu_open이
            # 켜지지 않는 메뉴 화면)에서도 복귀 재대조를 예약한다.
            if (not mm.get("hud", True) and self._hud_was_present
                    and not self._hud_world_confirmed
                    and self._menu_guard is not None and not self._menu_verify_pending
                    and not mm["lost"]):
                self._menu_verify_pending = True
                self._menu_verify_confident = True
                self._menu_verify_tries = 0
                self._menu_clean_streak = 0
                log("hud absent: guard verify armed")
            self._hud_was_present = bool(mm.get("hud", True))
            # 트래커 이상 신호(큰 이동량·광류 실패) 전이 시에도 재대조를
            # 예약한다. ESC를 빠르게 두 번 눌러 패널이 안정화되기 전에
            # 닫히면 menu_open/HUD 부재가 끝까지 성립하지 않지만, 애니메이션
            # 스텝의 큰 이동량·실패는 남는다. 확정 신호(메뉴/HUD 부재)와 달리
            # 대조 실패 시 폴백 적용 없이 폐기한다(LK 누적 유지).
            _delta_mag = math.hypot(_delta[0], _delta[1]) if _delta is not None else 0.0
            _abnormal = bool(mm["visible"] and not _clean
                             and (not mm.get("flow_ok")
                                  or _delta_mag > float(mm_circle["radius"]) * 0.12))
            if (_abnormal and not self._tracking_abnormal_prev
                    and self._menu_guard is not None and not self._menu_verify_pending
                    and int(self.minimap.session) == int(self._menu_guard["session"])):
                self._menu_verify_pending = True
                self._menu_verify_confident = False
                self._menu_verify_tries = 0
                self._menu_clean_streak = 0
                log("tracking disruption: guard verify armed")
            self._tracking_abnormal_prev = _abnormal
            # 가드 갱신: 월드 나침반이 확정된 전체 detect 프레임이 기본이다.
            # 절전 합성 프레임(evidence 없음)에서는 깨끗한 프레임이 2연속
            # 쌓였을 때만 캡처한다 — 지도 닫기 직후처럼 전체 detect가 드문
            # 짧은 구간에서도 가드가 비지 않게 한다. evidence가 있는데 월드
            # 점수가 약하면(메뉴 구간) 캡처하지 않는다.
            self._guard_clean_streak = self._guard_clean_streak + 1 if _clean else 0
            if _clean and not self._menu_verify_pending and self.minimap.last_gray is not None:
                _world_ev = (detection.get("evidence", {}) or {}).get("world_compass")
                _world_thr = max(float(getattr(self.detector, "world_score_required", 0.85)),
                                 float(getattr(self.detector, "open_score_required", 0.78)))
                _world_score = float(_world_ev.get("score", 0.0) or 0.0) if _world_ev else None
                _capture_ok = (_world_score >= _world_thr if _world_score is not None
                               else self._guard_clean_streak >= 2)
                if _capture_ok:
                    if self._menu_guard is None:
                        log(f"guard captured world={_world_score if _world_score is not None else -1:.2f}")
                    self._menu_guard = {"gray": self.minimap.last_gray.copy(),
                                        "dx": float(self.minimap.dx), "dy": float(self.minimap.dy),
                                        "session": int(self.minimap.session), "at": now_mono}
            # 메뉴 복귀 재대조: 받침이 잡히는 프레임이 2연속 쌓이면 가드와
            # 현재 지형의 절대 이동량으로 dx/dy를 되돌린다. 애니메이션 구간에
            # lost가 확정됐어도 대조 자체는 가능하므로 무효화하지 않고,
            # 적용 시점에 clear_lost()로 끊김 상태를 해제한다.
            if self._menu_verify_pending:
                if mm.get("hud", True) and mm.get("pedestal"):
                    self._menu_clean_streak += 1
                else:
                    self._menu_clean_streak = 0
                if (self._menu_guard is None
                        or int(self.minimap.session) != int(self._menu_guard["session"])):
                    self._menu_guard = None
                    self._menu_verify_pending = False
                    self._menu_verify_confident = False
                    self._menu_clean_streak = 0
                    log("menu exit: guard invalidated (session changed)")
                elif (self._menu_clean_streak >= 2 and self.minimap.last_gray is not None
                        and self.minimap.last_gray.shape == self._menu_guard["gray"].shape):
                    self._menu_verify_tries += 1
                    _applied = None
                    _shift = terrain_shift(self._menu_guard["gray"], self.minimap.last_gray)
                    if _shift is not None:
                        _sx, _sy = _shift["center_shift"]
                        if math.hypot(_sx, _sy) <= float(mm_circle["radius"]) * 1.2:
                            _applied = (self._menu_guard["dx"] + float(_sx),
                                        self._menu_guard["dy"] + float(_sy))
                            log(f"menu exit: realigned dxdy={_applied[0]:.1f},{_applied[1]:.1f} "
                                f"shift={_sx:.1f},{_sy:.1f} inliers={_shift['inliers']} method={_shift['method']}")
                    if _applied is None and self._menu_verify_tries >= 30:
                        if self._menu_verify_confident:
                            _applied = (self._menu_guard["dx"], self._menu_guard["dy"])
                            log(f"menu exit: fallback to guard dxdy={_applied[0]:.1f},{_applied[1]:.1f} "
                                f"after {self._menu_verify_tries} tries")
                        else:
                            # 비확정 예약(트래커 이상 신호)은 대조 실패 시
                            # LK 누적을 그대로 둔다. 가드 이동량으로 되돌리면
                            # 정당한 이동까지 지워진다.
                            log("tracking disruption: guard verify discarded (no match)")
                            self._menu_verify_pending = False
                            self._menu_verify_confident = False
                            self._menu_verify_tries = 0
                            self._menu_clean_streak = 0
                    if _applied is not None:
                        self.minimap.dx, self.minimap.dy = _applied
                        mm["dx"] = round(_applied[0], 3)
                        mm["dy"] = round(_applied[1], 3)
                        mm["lost"] = False
                        self.minimap.clear_lost()
                        # 옛 기준 프레임과의 체커 보정이 같은 이동을 이중
                        # 적용하지 않게 기준을 폐기한다(다음 체크 때 재설정).
                        self.minimap_checker.clear("guard_realign")
                        self._menu_verify_pending = False
                        self._menu_verify_confident = False
                        self._menu_verify_tries = 0
                        self._menu_clean_streak = 0
                        # 대조가 끝난 깨끗한 현재 프레임을 즉시 새 가드로 삼는다.
                        # 안전망 전역 detect를 기다리지 않으므로, 메뉴를 곧바로
                        # 다시 열어도 가드가 없어 대조가 비는 일이 없다.
                        self._menu_guard = {"gray": self.minimap.last_gray.copy(),
                                            "dx": float(_applied[0]), "dy": float(_applied[1]),
                                            "session": int(self.minimap.session), "at": now_mono}
            close_verify = self._resolve_minimap_close_verify(mm)
            packet["minimap"] = self.minimap_message(
                # 대조 대기 중의 lost는 앱 앵커를 버리게 하지 않는다(적용 시 해제).
                visible=mm["visible"], lost=mm["lost"] and not self._menu_verify_pending,
                dx=mm["dx"], dy=mm["dy"],
                circle=mm_circle, reason=mm.get("reason"), hud=mm.get("hud", True),
                captured_at=packet.get("captured_at"), close_verify=close_verify,
            )
            # fast guard가 표시한 배율 변화 의심은 매 프레임 소비한다. 큰 지도
            # 자동 보정 중에는 체커 기준을 폐기하고 트리거만 버린다.
            scale_suspect = self.minimap.consume_scale_suspect()
            if (mm["visible"] and not mm["lost"] and not mm.get("warmup")
                    and self.minimap_calibrator.has_reference and not self._menu_verify_pending):
                self.minimap_checker.clear("calibration_priority")
                try:
                    calibration = self.minimap_calibrator.calibrate(
                        frame, mm_circle, dx=mm["dx"], dy=mm["dy"],
                        # 지도 닫힘 위치 확인 중이면 4회(약 2.4초) 안에
                        # 결론을 내려 텔레포트 후 빈 화면을 줄인다.
                        max_attempts=4 if self._minimap_close_pending else None,
                    )
                except Exception as exc:
                    # 자동 보정 실패가 캡처 전체를 무효화하지 않게 한다.
                    self.minimap_calibrator.clear()
                    calibration = {"ok": False, "reason": f"보정 예외: {type(exc).__name__}: {exc}"}
                if calibration is not None:
                    log(
                        "minimap calibration "
                        f"ok={calibration.get('ok')} scale={calibration.get('scale')} "
                        f"floor={calibration.get('floor_id', '-')} "
                        f"inliers={calibration.get('inliers')} score={calibration.get('score')} "
                        f"reason={calibration.get('reason', '-')}"
                    )
                    # 실패해도 재시도 횟수를 모두 쓴 경우에만 앱에 알린다.
                    if calibration.get("ok") or not self.minimap_calibrator.has_reference:
                        packet["minimap"]["calibration"] = calibration
                    if calibration.get("ok"):
                        self._minimap_map_id = calibration.get("map_id", self._minimap_map_id)
                        self._minimap_floor_id = calibration.get("floor_id", self._minimap_floor_id)
                        # 절대 앵커 보정이 성공했으므로 닫힘 지형 비교는 필요 없다.
                        self._minimap_close_verify = False
                        self._minimap_close_guard = None
                        self._minimap_close_pending = False
                        # 이 프레임은 위치·배율이 atlas 기준으로 검증됐다.
                        # 같은 크롭을 장소 캐시에 저장해 이후 lost 복구에 쓴다.
                        self._add_minimap_place_from_calibration(frame, mm_circle, calibration)
                        # 앱 앵커가 새 보정값으로 동기화될 때까지 경로 저장을
                        # 멈춘다(옛 앵커로 잘못된 키프레임을 쓰지 않게).
                        self._invalidate_minimap_anchor_track()
                    elif (not self.minimap_calibrator.has_reference
                          and self._minimap_close_pending):
                        # 큰 지도 기준으로도 현재 지형을 확인하지 못했다. 옛
                        # 앵커를 유지하면 텔레포트 후 잘못된 마커가 남으므로
                        # 앱이 재앵커할 때까지 숨긴다.
                        self._minimap_close_pending = False
                        self.minimap.lost = True
                        self._arm_minimap_place_after_failure()
                        mm["lost"] = True
                        mm["reason"] = "지도 닫힘 위치 확인 실패 · 지도 재개방 필요"
                        packet["minimap"]["lost"] = True
                        packet["minimap"]["reason"] = mm["reason"]
                        log("minimap close verify failed · anchor dropped")
            if (mm["visible"] and not mm["lost"] and not mm.get("warmup")
                    and not self.minimap_calibrator.has_reference
                    and not self._menu_verify_pending):
                if scale_suspect:
                    trigger = "fast_guard"
                elif self.minimap.failures >= 2:
                    trigger = "tracking_failure"
                else:
                    trigger = "periodic"
                correction = self.minimap_checker.maybe_check(
                    self.minimap.last_gray,
                    dx=self.minimap.dx, dy=self.minimap.dy,
                    session=self.minimap.session,
                    map_id=self._minimap_map_id, floor_id=self._minimap_floor_id,
                    captured_at=packet.get("captured_at"), trigger=trigger,
                )
                if correction is not None:
                    packet["minimap"]["correction"] = correction
                    # 엔진도 보정 직후 dx/dy를 0에서 다시 누적하고 LK 기준을
                    # 현재 프레임으로 교체한다. 앱은 track=0으로 원자 적용한다.
                    self.minimap.rebase_after_correction(self.minimap.last_gray)
                    self._invalidate_minimap_anchor_track()
                    packet["minimap"]["dx"] = 0.0
                    packet["minimap"]["dy"] = 0.0
                    packet["minimap"]["reason"] = "미니맵 배율·위치 보정"
                    log(
                        "minimap scale correction "
                        f"id={correction['id']} method={correction['method']} "
                        f"z={correction['scale_factor']} shift={correction['center_shift']} "
                        f"inliers={correction['inliers']} rot={correction['rotation']} "
                        f"trigger={trigger} session={self.minimap.session}"
                    )
                result = getattr(self.minimap_checker, "last_result", None)
                check_at = float(getattr(self.minimap_checker, "last_result_at", 0.0) or 0.0)
                if result is not None and check_at and check_at != self._minimap_check_log_at:
                    self._minimap_check_log_at = check_at
                    log(
                        "minimap scale check "
                        f"ok={result.get('ok')} corrected={result.get('corrected')} "
                        f"method={result.get('method', '-')} z={result.get('scale', '-')} "
                        f"inliers={result.get('inliers', '-')} trigger={trigger}"
                        + (f" reason={result.get('reason')}" if result.get("reason") else "")
                    )
            # 지도창 모드: 미니맵 지형을 atlas 지도 이미지와 5초마다 대조해
            # 누적된 절대 위치 오차를 보정한다.
            self._maybe_minimap_self_check(mm, packet, w)
            # 정상 추적 중에는 방문 경로를 따라 키프레임을 쌓는다. 앵커·배율이
            # 검증된 경우에만 쓰고, lost/보정 직후에는 건너뛴다.
            self._maybe_add_minimap_place_from_tracking(
                mm, capture_width=w, now=now_mono,
            )
            # 닫힘 검증/자동 보정보다 우선순위가 낮은 마지막 안전망. lost이고
            # 캐시가 있을 때만 0.6초 간격 2회 확인을 통과한 후보를 보낸다.
            if self._minimap_place_enabled and not self.map_open:
                place = self._minimap_place_poll(
                    mm, packet.get("captured_at"), capture_width=w,
                )
                if place is not None:
                    packet["minimap_place"] = place
            return packet
        # The minimap is the world-view HUD; once the big map opens it is gone.
        self.minimap.reset()
        self._invalidate_minimap_anchor_track()
        self.minimap_checker.clear("map_open")
        packet["minimap"] = self.minimap_message(visible=False, lost=False, circle=minimap_circle(w, h),
                                                reason="지도 열림", captured_at=packet.get("captured_at"))
        if detection.get("close_frames",0)>0:
            # Hide on the first missing-anchor frame, without waiting for the
            # close hysteresis to finish or matching a partially closing map.
            self._settled_location=None;self._location_view=None;self._last_match_attempt=-1e9
            packet["pending"]="map_uncertain"
            return packet
        exclusions=excluded+detection["masked_regions"]
        if resumed and self._settled_location is not None:
            # 복귀 첫 프레임은 최소화 전과 픽셀이 조금 달라도 실제 지도 이동이
            # 아니다. 이 프레임을 이동으로 오판해 마커를 지우지 않도록 모션
            # 기준만 새로 잡고 마지막 확정 위치를 그대로 유지한다.
            self.motion.reset()
            self.motion.observe(frame, exclusions)
            packet.update(location=self._settled_location, unchanged=True)
            return packet
        motion=self.motion.observe(frame,exclusions)
        # 지도 열림 직후 첫 관측(reset)은 이동 증거가 아니라 모션 기준을 새로
        # 잡는 과정이다. 여기서 한 폴링을 통째로 버리면 지도 화면이 정지해
        # 있어도 첫 인식이 한 프레임(수백 ms) 늦어지므로 바로 인식을 시도한다.
        initial_map_frame = (motion.reason == 'reset' and self._settled_location is None)
        if not motion.stable and not initial_map_frame:
            # 눈·안개가 지도 위를 지나가면 모션 게이트가 지형 이동/구조 변화로
            # 오판할 수 있다. 특히 스네즈나야처럼 안개가 강한 지도에서는 LK가
            # 가짜 geometry 변환을 만들기도 한다. 마지막 인식 화면과 지형이
            # 사실상 같으면(실제 팬/줌·층 전환은 same_map_view가 거부한다)
            # 원인과 무관하게 재인식하지 않고 기존 위치·마커를 유지한다.
            if (self._settled_location is not None and motion.reason in ('structure','uncertain','geometry')
                    and same_map_view(self._location_view, self.motion.live_view())):
                now=time.monotonic()
                if now-self._weather_hold_at>=5:
                    self._weather_hold_at=now
                    log(f"weather hold: 지도 화면 동일 reason={motion.reason} · 재인식 생략")
                packet.update(location=self._settled_location, unchanged=True)
                return packet
            self._settled_location=None;self._last_match_attempt=-1e9
            packet["pending"]="moving"
            return packet
        if self._settled_location is not None:
            ref = self.minimap_calibrator.reference
            floor = self._settled_location.get("floor_id")
            needs_player = self._settled_location.get("player") is None and (
                (ref is not None and ref.get("player") is None) or floor not in (None, 0)
            )
            if needs_player and self._marker_retries < 3 and time.monotonic() >= self._marker_retry_at:
                # 지도 열림 애니메이션 때문에 첫 프레임에서 마커를 놓쳤을 수 있다.
                # 화면이 정지한 동안 1초 간격으로 몇 번만 다시 찾는다. 지하층도
                # 같은 재시도로 플레이어 기준을 확보한다.
                self._marker_retries += 1
                self._marker_retry_at = time.monotonic() + 1.0
                player = find_player_marker(frame, panel_rect=detail_panel(detection.get("masked_regions", []), w, h))
                if player:
                    self._settled_location = {**self._settled_location, "player": player}
                    if ref is not None:
                        ref["player"] = player
                    packet.update(location=self._settled_location, unchanged=False)
                    return packet
            packet.update(location=self._settled_location,unchanged=True)
            return packet
        if time.monotonic()-self._last_match_attempt<.5:
            packet["pending"]="retry"
            return packet
        self._last_match_attempt=time.monotonic()
        match_started=time.perf_counter()
        location=self.matcher.match(frame,exclusions,floor_hint=floor_hint,surface_only=surface_only)
        self.match_count+=1
        packet["timings"]["match_ms"]=(time.perf_counter()-match_started)*1000
        if location is not None and self.source=="window":
            # SIFT can take hundreds of ms. Never publish an old settled pose if
            # a new drag/zoom started while matching was in flight.
            try:
                latest,_=self.capture.capture()
                latest_window=self.capture.state.message()
                latest_window["capture_width"],latest_window["capture_height"]=latest.shape[1],latest.shape[0]
            except CaptureUnavailable as e:
                if self._keep_suspended_on_capture_error(e.state):
                    return self._suspend_capture(e.state)
                self._reset();return {"unavailable":e.state.message()}
            lh,lw=latest.shape[:2]
            latest_excluded=[{"x":r["x"]*lw,"y":r["y"]*lh,"width":r["width"]*lw,"height":r["height"]*lh} for r in masks]
            latest_detection=self.detector.detect(latest,() if isolated else latest_excluded)
            validated=self.motion.observe(latest,latest_excluded+latest_detection["masked_regions"])
            packet.update(window=latest_window,detection=latest_detection,frame_size=[lw,lh])
            uncertain=latest_detection.get("close_frames",0)>0
            if not validated.stable or validated.revision!=motion.revision or not latest_detection["map_open"] or uncertain:
                self._settled_location=None;self._location_view=None;self._last_match_attempt=-1e9
                packet["pending"]="map_uncertain" if uncertain else "moving"
                return packet
        if location is not None and location.get("map_id") is not None:
            floor_id = location.get("floor_id")
            if not isinstance(floor_id, int) or isinstance(floor_id, bool) or floor_id <= 0:
                floor_id = None
            if (self._minimap_map_id, self._minimap_floor_id) != (location.get("map_id"), floor_id):
                self._minimap_map_id = location.get("map_id")
                self._minimap_floor_id = floor_id
                self.minimap_checker.clear("scope")
            panel_rect = detail_panel(detection.get("masked_regions", []), w, h)
            ref = self.minimap_calibrator.reference
            if ref is not None and (ref.get("map_id") != location.get("map_id")
                                    or (ref.get("floor_id") or None) != floor_id):
                # 같은 큰 지도 세션에서 지도나 층이 바뀌면 이전 기준 프레임은 무효다.
                self.minimap_calibrator.clear()
                ref = None
            player = location.get("player")
            # 미니맵 앵커는 지상/지하 모두 플레이어 화살표를 우선한다. 지하층은
            # 플레이어 화살표가 없으면 화면 중심만으로 앵커를 잡게 되므로 인식
            # 프레임마다 보강한다. 기준 프레임을 아직 못 잡은 경우에도 찾는다.
            if player is None and (floor_id is not None or ref is None or ref.get("player") is None):
                player = find_player_marker(frame, panel_rect=panel_rect)
                if player:
                    location["player"] = player
                    log(f"map player map={location.get('map_id')} floor={location.get('floor_id')} "
                        f"x={player['x']:.0f} y={player['y']:.0f} score={player.get('score', 0):.2f}")
            if ref is None or (ref.get("player") is None and player is not None):
                # 지도가 플레이어 중심이 아닐 수 있으므로 화면 중심 대신 실제
                # 플레이어 마커를 우선한다.
                if self.minimap_calibrator.set_reference(
                    frame_bgr=frame,
                    affine=location["affine"],
                    zoom=location.get("zoom", 0.0),
                    map_id=location["map_id"],
                    floor_id=floor_id,
                    player=player,
                    panel_rect=panel_rect,
                    captured_at=packet.get("captured_at"),
                ):
                    player_text = f"{player['x']:.0f},{player['y']:.0f} score={player.get('score', 0):.2f}" if player else "-"
                    log(f"minimap reference map={location.get('map_id')} floor={floor_id or '-'} player={player_text}")
        if (location is not None and detection.get("map_open")
                and not packet.get("pending")):
            # 위치가 검증된 같은 프레임에서 게임 아이콘을 찾는다. 결과는
            # location에 실려 기존 engine.location 메시지로 함께 나간다.
            # 상세 패널·지도 UI도 아이콘 검출에서 제외한다. 마스크는 모두
            # 캡처 px 기준이며 detector가 템플릿 박스 겹침으로 거른다.
            icon_masks = list(exclusions) + list(detection.get("masked_regions", []))
            icons = self._map_icons_for_frame(
                frame, w, icon_masks, time.monotonic(), location,
            )
            if icons is not None:
                location["icons"] = icons
        self._settled_location=location
        self._location_view=self.motion.live_view() if location is not None else None
        packet["location"]=location
        return packet

    async def step(self):
        if not self.capture_enabled or self.matcher is None:
            return
        generation = self.generation
        packet = await self.work(self._process, list(self._masks), self.floor_hint, self.surface_only)
        if generation != self.generation or not self.capture_enabled:
            return  # stop/selection changed while CV was busy: discard old result
        if packet.get("ended"):
            self.capture_enabled = False
            await self.invalidate("fixture_ended")
            await self.set_status("idle", "fixture 종료"); return
        if "unavailable" in packet:
            await self.broadcast(packet["unavailable"])
            if packet.get("suspended"):
                # 최소화/숨김은 곧 돌아올 수 있는 공백이다. 검출기·미니맵
                # 기준을 지우지 않아 복귀 즉시 같은 세션으로 이어진다.
                reason = packet["unavailable"].get("reason") or self._suspended_reason or "게임 창 비활성"
                await self.set_status("idle", f"{reason} · 인식 상태 유지")
                return
            if self.map_open or self.last_location:
                await self.invalidate(packet["unavailable"]["reason"] or "window_unavailable")
            await self.set_status("idle", packet["unavailable"]["reason"] or "게임 창 비활성")
            return
        self.frame_count += 1
        self.last_frame_at = int(time.time() * 1000)
        self.frame_size = packet.get("frame_size", [0, 0])
        self.last_detection_score = float(packet["detection"].get("score", 0))
        resume = bool(packet.get("resumed"))
        window = packet.get("window")
        if window:
            key = json.dumps(window, sort_keys=True)
            # 복귀 첫 창 메시지는 키가 최소화 전과 같아도 반드시 보낸다.
            # 앱이 '최소화됨' 상태에 머물다 오버레이를 늦게 다시 켜지 않게 한다.
            # 좌표가 바뀌면 key가 달라져 다음 프레임(월드 추적 중 30~60fps)에 바로
            # 보내고, 변하지 않으면 4Hz keepalive만 보낸다.
            if resume or key != self._last_window or time.monotonic() - self._last_window_at >= .25:
                self._last_window, self._last_window_at = key, time.monotonic()
                await self.broadcast(window)
        if generation != self.generation or not self.capture_enabled:
            return
        self.timings=packet.get("timings",{})
        det = packet["detection"]
        opening_score = (self.source == "window" and not self.map_open
                         and float(det.get("score", 0.0))
                         >= float(getattr(self.detector, "open_score_required", 1.0)))
        if (det["map_open"] != self.map_open or det.get("close_frames", 0) > 0
                or resume or opening_score):
            # 지도 열림/닫힘/패널 전환은 짧은 20fps 폴링으로 수렴시킨다.
            # 10fps 한 프레임(100ms)을 기다리면 숨김·초기 표시 목표를 놓친다.
            # 열림 확정 전이라도 고득점 프레임이 보이면 다음 프레임을 빨리 본다.
            self._fast_until = time.monotonic() + .5
        frame_w, frame_h = packet.get("frame_size", [0, 0])
        panel_sig = panel_signature(det.get("masked_regions", []), frame_w, frame_h)
        if det["map_open"] != self.map_open or panel_sig != self._panel_sig or resume:
            was_open = self.map_open
            self.map_open = det["map_open"]
            self._panel_sig = panel_sig
            if was_open and not det["map_open"]:
                # Force a new session so the app rebases its old anchor with the
                # last accumulated movement before the first fresh minimap frame.
                # 닫힘 애니메이션·검은 프레임이 끝날 때까지는 추적 공백을 lost로
                # 확정하지 않는다. 그렇지 않으면 앱이 방금 표시한 미니맵 마커를
                # 1초 안에 지워 버린다.
                self.minimap.reset(force_session=True)
                self._invalidate_minimap_anchor_track()
                self.minimap_checker.clear("map_close")
                self.minimap.grace(POST_CLOSE_GRACE_SECONDS)
                self._minimap_resume_at = time.monotonic() + MAP_CLOSE_MINIMAP_HOLD_SECONDS
                # 첫 안정 월드 프레임에서 지도 열기 직전 지형과 비교한다.
                self._minimap_close_verify = True
                self._minimap_close_verify_tries = 0
                self._minimap_close_pending = True
                # 닫힘 애니메이션이 끝나기 전의 '열림'은 새 지도 세션이 아니다.
                self._map_close_hold_until = time.monotonic() + MAP_CLOSE_OPEN_HOLD_SECONDS
            log("map transition "
                f"{'open' if was_open else 'closed'}->{'open' if det['map_open'] else 'closed'} "
                f"score={float(det.get('score', 0.0)):.3f} method={det.get('method')} "
                f"open_frames={det.get('open_frames')} close_frames={det.get('close_frames')}")
            payload = {"type": "engine.detection", **det}
            if resume:
                # 앱이 복귀 첫 검출을 '새 지도 세션'으로 오인해 마커를 비우지
                # 않도록 명시한다.
                payload["resumed"] = True
            await self.broadcast(payload)
        mm = packet.get("minimap")
        if mm:
            calibration = mm.get("calibration")
            correction = mm.get("correction")
            close_verify = mm.get("close_verify")
            resync = mm.get("resync")
            circle = mm.get("circle") or {}
            sig = (self.minimap.session, mm["visible"], mm["lost"], round(mm["dx"], 1), round(mm["dy"], 1),
                   round(float(circle.get("x", 0)), 1), round(float(circle.get("y", 0)), 1),
                   round(float(circle.get("radius", 0)), 1), mm.get("reason"), bool(calibration),
                   correction.get("id") if correction else None,
                   None if close_verify is None else bool(close_verify.get("ok")),
                   resync.get("id") if isinstance(resync, dict) else None)
            if sig != self._minimap_sig or resume:
                self._minimap_sig = sig
                await self.broadcast(self.minimap_message(
                    visible=mm["visible"], lost=mm["lost"], circle=mm["circle"],
                    dx=mm["dx"], dy=mm["dy"], reason=mm.get("reason"), hud=mm.get("hud", True),
                    captured_at=mm.get("captured_at"), calibration=calibration,
                    correction=correction, close_verify=close_verify, resync=resync,
                ))
            # HUD 없음(메뉴 화면)은 마커만 숨기고 추적은 동결되므로 폴링 간격은
            # 라이브로 유지한다(복귀 감지가 안전망 주기만큼 늦어지지 않게).
            self._minimap_live = bool((mm["visible"] or not mm.get("hud", True)) and not mm["lost"] and not self.map_open)
        else:
            self._minimap_live = False
        if generation != self.generation or not self.capture_enabled:
            return
        # 장소 캐시 후보는 항상 engine.minimap(lost=true) 뒤에 보낸다. 앱은
        # 그 메시지로 옛 앵커를 버린 뒤 place를 적용한다.
        place = packet.get("minimap_place")
        if place:
            await self.broadcast(place)
        if not self.map_open:
            self.last_location = None
            self._location_provisional = False
            if mm and mm["visible"]:
                if mm["lost"]:
                    await self.set_status("idle", mm.get("reason") or "미니맵 추적 끊김")
                else:
                    await self.set_status("idle", "미니맵 위치 추적 중")
            else:
                await self.set_status("idle", "지도 닫힘")
            return
        if packet.get("pending") in ("moving","map_uncertain","retry"):
            reason="지도 화면 전환 중 · 기존 마커 유지" if packet["pending"]=="map_uncertain" else "지도 이동·확대축소 중 · 기존 마커 유지"
            # 패널 열림/닫힘·지도 이동 중에는 새 위치가 확정되기 전까지
            # 마지막으로 표시한 마커를 그대로 유지한다. 이동이 시작될 때
            # provisional 신호를 한 번만 보내 앱이 마커 목록은 유지한 채
            # 부드럽게 투명해지도록 한다. 새 위치가 확정되면 located=true로
            # 다시 원래 투명도로 돌아온다.
            if not self._location_provisional:
                self._location_provisional = True
                await self.broadcast(self.lost_location(reason, provisional=True))
            await self.set_status("map_open_no_position",reason)
            return
        if packet.get("unchanged") and self.last_location is not None:
            await self.set_status("tracking","지도 정지 · 기존 마커 유지")
            return
        result = packet["location"]
        if result is None or result.get("layer_known") is False:
            self.last_location = None
            self._location_provisional = False
            await self.broadcast(self.lost_location("위치 또는 층 판별 실패"))
            await self.set_status("map_open_no_position", "위치 또는 층 판별 실패"); return
        mid = result.get("map_id")
        if self.map_hint is not None and mid is not None and mid != self.map_hint:
            result = None
        elif mid is None:
            mid = self.map_hint
        if mid is None or result is None:
            self.last_location = None
            self._location_provisional = False
            await self.broadcast(self.lost_location("지도 ID 미확정; 지도 수동 선택 필요"))
            await self.set_status("map_open_no_position", "지도 ID 미확정; 지도 수동 선택 필요"); return
        msg = {"type": "engine.location", "affine": result["affine"], "zoom": result["zoom"],
               "inliers": result["inliers"], "score": result["ratio"], "floor_id": result.get("floor_id"),
               "flow_failure":getattr(self.matcher,"last_flow_failure",None), "anchor_failure":getattr(self.matcher,"last_anchor_failure",None), "map_id": mid, "layer_known": True, "captured_at":packet.get("captured_at"), "timings":self.timings, "seeded": result.get("mode") == "flow", "mode": result.get("mode", "sift")}
        if result.get("player"):
            msg["player"] = result["player"]
        if "icons" in result:
            msg["icons"] = result["icons"]
        self.last_location = msg
        self._location_provisional = False
        await self.broadcast(msg)
        if generation != self.generation or not self.capture_enabled:
            return
        await self.set_status("tracking", f"map={mid} floor={msg['floor_id']} {msg['mode']} zoom={msg['zoom']:.2f} inliers={msg['inliers']}")

    def _frame_interval(self) -> float:
        """run_loop 폴링 간격. 화면 상태별로 간격을 정한다."""
        if time.monotonic() < self._fast_until:
            # 지도 열림/닫힘 전환 직후: 숨김과 첫 마커가 빨리 나오도록 20fps.
            return TRANSITION_POLL_INTERVAL
        if time.monotonic() < self._map_close_hold_until:
            # 닫힘 애니메이션 동안 열림 오탐을 빨리 지나가고, 실제 재개방도
            # 유예가 끝나는 즉시 잡을 수 있게 10fps를 유지한다.
            return .1
        if self._suspended:
            # 최소화 중에도 10fps로 창 상태를 확인해 복귀를 빠르게 감지한다.
            # 캡처 실패는 프레임 처리 없이 즉시 반환하므로 비용이 작다.
            return .1
        if self.map_open:
            # 큰 지도는 마커가 고정되는 정지 화면이라 기본 10fps로 충분하다.
            # 정지 프레임 게이트가 실제 detect/motion 비용을 생략한다.
            return 1 / max(1, float(self.config.get("fps", 10)))
        if self._minimap_close_pending:
            # 지도 닫힘 검증/텔레포트 로딩 중에는 월드 복귀를 10fps로 기다린다.
            # 로딩 화면에서 미니맵 고FPS 추적·캡처를 돌리지 않는다.
            return .1
        if self._minimap_live:
            # 미니맵 이동 추적은 설정된 20~60fps로 캡처한다.
            return 1.0 / minimap_capture_fps(self.config)
        if (self.source == "window" and getattr(self.detector, "has_lock", False)
                and time.monotonic() - self._active_at >= 2.0):
            return 1.0
        return .25

    async def run_loop(self):
        self.running = True
        while self.running:
            start = time.monotonic()
            try:
                await self.step()
            except Exception as e:
                await self.invalidate("processing_failed", window=True)
                await self.work(self._reset)
                await self.set_status("failed", f"{type(e).__name__}: {e}")
            elapsed = time.monotonic() - start
            await asyncio.sleep(max(.001, self._frame_interval() - elapsed))
            self.fps = 1 / max(.001,time.monotonic()-start)

    async def close(self):
        self.running = self.capture_enabled = False
        if self.capture: await self.work(self.capture.close)
        if self.matcher and hasattr(self.matcher,"close"): self.matcher.close()
        self._worker.shutdown(wait=False, cancel_futures=True)


async def main():
    import websockets
    configure_cv_threads()
    engine = Engine()
    server = EngineServer(engine)
    try:
        async with websockets.serve(server.handler, "127.0.0.1", int(os.environ.get("GENSHIN_OVERLAY_WS_PORT", "8765")), max_size=1 << 20):
            log("engine ws listening")
            await engine.run_loop()
    finally:
        await engine.close()


if __name__ == "__main__":
    try: asyncio.run(main())
    except KeyboardInterrupt: pass
