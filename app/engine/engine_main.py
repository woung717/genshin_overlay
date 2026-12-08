"""Explicit capture lifecycle + asynchronous, generation-checked map recognition.

All capture/CV work runs on a single worker thread (mss is thread-affine). Stop,
source changes and window changes invalidate in-flight results immediately.
Importing or starting a non-fixture engine does not start screen capture.
"""
from __future__ import annotations

import asyncio
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from server import EngineServer
from detector import MapUiDetector
from matcher import AtlasMatcher
from motion_gate import MotionGate, same_map_view
from frame_gate import FrameGate
from minimap_tracker import POST_CLOSE_GRACE_SECONDS, MinimapScaleChecker, MinimapTracker, minimap_circle
from minimap_calibrator import MinimapCalibrator
from minimap_anchor import MinimapAnchorFinder
from player_marker import find_player_marker
from capture import WindowCapture, CaptureUnavailable
from fixture_source import FixtureSource

PROTOCOL_V = 2

# 지도 닫힘 직후 열림 오탐 유예. 닫힘 애니메이션이 화면에 남아 있는 동안
# full detect가 지도 UI를 다시 '열림'으로 읽으면 앱이 방금 표시한 미니맵
# 마커를 지운다. 실측 로그에서 닫힘 0.6~1.7초 뒤 재열림이 반복됐다.
MAP_CLOSE_OPEN_HOLD_SECONDS = 2.5


def log(msg):
    print(f"[engine] {msg}", flush=True)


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
        self.status, self.status_detail = "starting", ""
        self.seq = 0
        self.generation = 0
        self.game_pid = self.game_id = None
        self.game_hint = ""
        self.game_rect = None
        self.map_open = False
        self.last_location = None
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
        # 앵커가 없을 때 atlas 절대 매칭으로 부트스트랩하고, 표시 중에는
        # 10초 간격으로 절대 위치를 재확인한다. 배율 변경 없는 위치 drift도
        # 체커의 상대 결과와 교차 검증할 단발 후보를 함께 얻는다.
        self.minimap_anchor_finder = MinimapAnchorFinder()
        self._app_anchor_known = False
        self._minimap_check_log_at = 0.0
        # 미니맵 보정 payload에 실을 마지막 지도/층 범위. 큰 지도 인식이나
        # 수동 층 선택에서 갱신하고, 모르면 None으로 보낸다.
        self._minimap_map_id: int | None = None
        self._minimap_floor_id: int | None = None
        self._marker_retry_at = 0.0
        self._marker_retries = 0
        self._minimap_sig = None
        self._minimap_live = False
        self._minimap_resume_at = 0.0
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
        return {"v": PROTOCOL_V, "type": "engine.status", "seq": 0, "state": state, "detail": detail, "fps": self.fps, "capture_enabled": self.capture_enabled, "frame_count": self.frame_count, "last_frame_at": self.last_frame_at, "frame_width": self.frame_size[0], "frame_height": self.frame_size[1], "detection_score": self.last_detection_score, "timings": self.timings, "match_count":self.match_count}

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
        if self.matcher: self.matcher.close()
        self.matcher = None  # failed reconfiguration must not reuse old indices
        self.detector = MapUiDetector(cfg["template_dir"])
        self.detector.configure(cfg.get("tracker", {}))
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
            raise ValueError("atlas map catalog/index version mismatch; 인덱스와 지도 영역 데이터를 함께 갱신하세요")
        self.matcher = matcher
        self.minimap_anchor_finder.set_matcher(matcher)
        if self.capture is None:
            self.capture = self._capture_factory(cfg.get("window_hint", ""))
        if self.source == "fixture":
            self._make_fixture()

    def _make_fixture(self):
        if self.fixture is None:
            self.fixture = FixtureSource(str(Path(__file__).parent), self.config["atlas_path"], self.config["template_dir"], self.config.get("fixture_manifest"))
        self._fixture_iter = iter(self.fixture.frames_iter())

    def _reset(self):
        self.motion.reset()
        self._settled_location=None
        self._location_view=None
        self._last_match_attempt=-1e9
        if self.detector: self.detector.reset()
        if self.matcher: self.matcher.reset()
        self.minimap.reset()
        self.minimap_calibrator.clear()
        self.minimap_checker.clear("reset")
        self.minimap_anchor_finder.clear("reset")
        self.minimap_anchor_finder.set_anchored(False)
        self._app_anchor_known = False
        self._marker_retry_at = 0.0
        self._marker_retries = 0
        self._minimap_resume_at = 0.0
        self._idle_polls = 0
        self._last_full_at = 0.0
        self._last_map_full_at = 0.0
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
            self.minimap_anchor_finder.clear("resume")
        self._active_at = time.monotonic()
        self._idle_polls = 0
        self.frames.reset()
        self._last_full_at = 0.0
        self._last_map_full_at = 0.0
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
        self.minimap_checker.clear("invalidate_view")
        self.minimap_anchor_finder.clear("invalidate_view")
        self.frames.reset()
        self._last_full_at=0.0
        self._last_map_full_at=0.0

    async def invalidate(self, reason, *, window=False):
        self.generation += 1
        self.map_open = False
        self.last_location = None
        self._panel_sig = None
        self._suspended = False
        self._suspended_reason = ""
        self._resume_open_hold_until = 0.0
        self._map_close_hold_until = 0.0
        self.minimap.reset()
        self.minimap_calibrator.clear()
        self.minimap_checker.clear("invalidate")
        self.minimap_anchor_finder.clear("invalidate")
        self._minimap_sig = None
        self._minimap_resume_at = 0.0
        await self.broadcast({"type": "engine.detection", "map_open": False, "method": "template_anchors", "score": 0., "open_frames": 0, "close_frames": 0, "masked_regions": []})
        await self.broadcast(self.minimap_message(visible=False, lost=False, reason=reason))
        await self.broadcast(self.lost_location(reason))
        if window:
            await self.broadcast({"type": "engine.game_window", "window_title": self.game_hint,
                                  "content_rect": {"x": 0, "y": 0, "width": 0, "height": 0},
                                  "scale_x": 1., "scale_y": 1., "coordinate_space": "dip",
                                  "visible": False, "minimized": False, "active": False, "ok": False, "reason": reason})

    def lost_location(self, reason):
        return {"type": "engine.location", "affine": [1., 0., 0., 0., 1., 0.], "zoom": 1.,
                "inliers": 0, "score": 0., "floor_id": None, "map_id": None,
                "layer_known": False, "seeded": False, "reason": reason}

    def minimap_message(self, *, visible, lost, circle=None, dx=0., dy=0., reason=None, captured_at=None, calibration=None, correction=None, absolute=None):
        if circle is None:
            circle = {"x": 0., "y": 0., "radius": 0.}
        msg = {"type": "engine.minimap", "visible": bool(visible), "lost": bool(lost),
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
        if absolute is not None:
            msg["absolute"] = absolute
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
            await self.set_status("failed" if error else "primary_ok", error or "게임 창 선택됨; 캡처 시작을 누르세요")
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
                    await self.set_status("failed", "먼저 게임 창을 선택하세요"); return
                if source == "fixture" and self._fixture_iter is None: await self.work(self._make_fixture)
                self.last_frame_at = 0
                self.capture_enabled = True
                await self.set_status("capturing", f"{source} 캡처 시작")
            return
        if kind == "app.stop_capture":
            self.capture_enabled = False
            await self.invalidate("stopped", window=True)
            if self.capture: await self.work(self.capture.close)
            await self.work(self._reset)
            await self.set_status("idle", "캡처 중지")
            return
        if kind == "app.invalidate_view":
            if not self.capture_enabled:return
            # Fence an old worker result immediately, before waiting for it.
            self.generation+=1
            self.last_location=None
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
        if kind == "app.minimap_anchor":
            anchored = cmd.get("anchored")
            if not isinstance(anchored, bool): raise ValueError("invalid anchored")
            enabled = cmd.get("enabled", True)
            if not isinstance(enabled, bool): raise ValueError("invalid enabled")
            map_id = cmd.get("map_id", self._minimap_map_id)
            floor_id = cmd.get("floor_id", self._minimap_floor_id)
            if map_id is not None and (
                not isinstance(map_id, int) or isinstance(map_id, bool) or map_id <= 0
            ):
                raise ValueError("invalid map_id")
            if floor_id is not None and (
                not isinstance(floor_id, int) or isinstance(floor_id, bool) or floor_id <= 0
            ):
                raise ValueError("invalid floor_id")
            self._app_anchor_known = anchored
            # 체커의 보정 scope는 앱 앵커와 같아야 한다. 앱이 절대 앵커 후보를
            # 거부해도 엔진이 후보의 지도/층으로 scope를 바꾸지 않는다.
            if anchored:
                self._minimap_map_id = map_id
                self._minimap_floor_id = floor_id
            else:
                self._minimap_map_id = None
                self._minimap_floor_id = None
            self.minimap_anchor_finder.set_enabled(enabled)
            self.minimap_anchor_finder.set_anchored(anchored)
            return
        if kind == "app.shutdown":
            self.running = self.capture_enabled = False
            await self.invalidate("shutdown", window=True)
            if self.capture: await self.work(self.capture.close)
            return
        raise ValueError(f"unknown command {kind}")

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
            detection = {**base, "map_open": False, "close_frames": required,
                         "open_frames": 0,
                         "masked_regions": list(base.get("masked_regions", [])),
                         "evidence": dict(base.get("evidence", {}))}
            self._last_detection = detection
        elif deep:
            self._idle_polls += 1
            # 미니맵 이동 중에는 20fps 폴링이므로 안전망 전체 detect를 2초에 한 번만
            # 돌린다. 저가 precheck는 화면이 실제로 바뀐 프레임에서만 호출한다.
            safety = 2.0 if self._minimap_live else 4.0
            if now_mono - self._last_full_at >= safety:
                full_reason = "periodic"
            elif changed and self.detector.precheck(frame, exclusions_detect):
                full_reason = "precheck"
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
        else:
            # 스트릭/상태를 건드리지 않는 합성 닫힘 결과 — 이 프레임은 detect를 돌리지 않았다.
            detection = {"map_open": False, "method": "template_anchors", "score": 0.0,
                         "open_frames": getattr(self.detector, "open_streak", 0),
                         "close_frames": getattr(self.detector, "close_streak", 0),
                         "masked_regions": [], "evidence": {}}
        detected_at=time.perf_counter()
        packet={"window":window,"detection":detection,"location":None,"frame_size":[w,h],"captured_at":captured_at,
                "resumed": resumed, "timings":{"capture_ms":(capture_done-begun)*1000,"detect_ms":(detected_at-capture_done)*1000,"match_ms":0.}}
        if detection["map_open"] and not self.map_open:
            # 새 큰 지도 세션. 이전 세션의 기준 프레임으로 미니맵을 보정하지 않는다.
            self.minimap_calibrator.clear()
            self.minimap_checker.clear("map_open")
            self._location_view = None
            self._marker_retry_at = 0.0
            self._marker_retries = 0
        if self.map_open and not detection["map_open"]:
            # 닫힘 애니메이션 프레임은 미니맵 추적·자동 보정 기준으로 쓰지 않는다.
            # step()이 강제 세션 리셋과 0.35초 유예를 시작한다.
            self.matcher.reset(); self.motion.reset(); self._settled_location=None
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
            if time.monotonic() < self._map_close_hold_until:
                # 닫힘 애니메이션 프레임을 미니맵 추적 기준으로 쓰지 않는다.
                packet["minimap"] = self.minimap_message(
                    visible=False, lost=False, circle=minimap_circle(w, h),
                    reason="지도 닫힘 확인 중", captured_at=packet.get("captured_at"),
                )
                return packet
            if time.monotonic() < self._minimap_resume_at:
                # The big-map close animation still shows map UI in the corner.
                # Do not use those frames as the minimap tracking baseline.
                packet["minimap"] = self.minimap_message(
                    visible=False, lost=False, circle=minimap_circle(w, h),
                    reason="미니맵 준비 중", captured_at=packet.get("captured_at"),
                )
                return packet
            mm = self.minimap.step(frame)
            mm_circle = mm.get("circle") or minimap_circle(w, h)
            packet["minimap"] = self.minimap_message(
                visible=mm["visible"], lost=mm["lost"], dx=mm["dx"], dy=mm["dy"],
                circle=mm_circle, reason=mm.get("reason"),
                captured_at=packet.get("captured_at"),
            )
            if mm["visible"] and mm["lost"] and not mm.get("warmup"):
                # LK 누적이 끊겨도 미니맵 지형은 보인다. 큰 지도를 다시 열지
                # 않고 atlas 절대 매칭으로 복구한다. 두 번 연속 일치한
                # bootstrap만 채택하며, 복구되면 이 프레임부터 lost를 푼다.
                self.minimap_anchor_finder.set_anchored(False)
                absolute = self.minimap_anchor_finder.maybe_find(
                    self.minimap.last_gray,
                    circle=mm_circle,
                    crop_origin=getattr(self.minimap, "last_crop_origin", (0, 0)),
                    capture_width=w,
                    captured_at=packet.get("captured_at"),
                    allow=True,
                )
                if absolute is not None:
                    packet["minimap"]["absolute"] = absolute
                    packet["minimap"]["lost"] = False
                    packet["minimap"]["dx"] = 0.0
                    packet["minimap"]["dy"] = 0.0
                    packet["minimap"]["reason"] = "절대 앵커 복구"
                    self.minimap_checker.clear("absolute_recovery")
                    self.minimap.rebase_after_correction(self.minimap.last_gray)
                    self.minimap.lost = False
                    log(
                        "minimap absolute recovery "
                        f"map={absolute['map_id']} floor={absolute['floor_id']} "
                        f"anchor={absolute['x']},{absolute['y']} scale={absolute['scale']} "
                        f"inliers={absolute['inliers']} score={absolute['score']} ms={absolute.get('ms', '-')}"
                    )
                    return packet
            # fast guard가 표시한 배율 변화 의심은 매 프레임 소비한다.
            scale_suspect = self.minimap.consume_scale_suspect()
            calibration = None
            calibration_ok = False
            if mm["visible"] and not mm["lost"] and not mm.get("warmup") and self.minimap_calibrator.has_reference:
                try:
                    calibration = self.minimap_calibrator.calibrate(
                        frame, mm_circle, dx=mm["dx"], dy=mm["dy"],
                    )
                except Exception as exc:
                    # 자동 보정 실패가 캡처 전체를 무효화하지 않게 한다.
                    self.minimap_calibrator.clear()
                    calibration = {"ok": False, "reason": f"보정 예외: {type(exc).__name__}: {exc}"}
                if calibration is not None:
                    calibration_ok = bool(calibration.get("ok"))
                    log(
                        "minimap calibration "
                        f"ok={calibration.get('ok')} scale={calibration.get('scale')} "
                        f"floor={calibration.get('floor_id', '-')} "
                        f"inliers={calibration.get('inliers')} score={calibration.get('score')} "
                        f"reason={calibration.get('reason', '-')}"
                    )
                    # 실패해도 재시도 횟수를 모두 쓴 경우에만 앱에 알린다.
                    if calibration_ok or not self.minimap_calibrator.has_reference:
                        packet["minimap"]["calibration"] = calibration
                    if calibration_ok:
                        self._minimap_map_id = calibration.get("map_id", self._minimap_map_id)
                        self._minimap_floor_id = calibration.get("floor_id", self._minimap_floor_id)
            if calibration_ok:
                # 큰 지도 기준이 절대 앵커/배율을 확정했다. 그 이전에 누적한
                # 미니맵 drift는 더 이상 유효하지 않으므로 새 기준으로 시작한다.
                self.minimap_checker.clear("calibration_applied")
                self.minimap_anchor_finder.note_anchor_applied()
            elif (mm["visible"] and not mm["lost"] and not mm.get("warmup")):
                if scale_suspect:
                    trigger = "fast_guard"
                elif self.minimap.failures >= 2:
                    trigger = "tracking_failure"
                else:
                    trigger = "periodic"
                # 큰 지도 보정이 재시도 중이면 체커는 기준/누적만 유지하고
                # payload를 보내지 않는다(defer). dx/dy를 리셋하지 않아 큰 지도
                # 보정의 expected 위치 계산도 깨지지 않는다.
                defer = calibration is not None or self.minimap_calibrator.has_reference
                correction = self.minimap_checker.maybe_check(
                    self.minimap.last_gray,
                    dx=self.minimap.dx, dy=self.minimap.dy,
                    session=self.minimap.session,
                    map_id=self._minimap_map_id, floor_id=self._minimap_floor_id,
                    captured_at=packet.get("captured_at"), trigger=trigger,
                    defer=defer,
                )
                if defer:
                    # 체커가 defer를 무시하는 구현이어도 큰 지도 보정 중에는
                    # dx/dy를 리셋하지 않는다.
                    correction = None
                if correction is not None:
                    packet["minimap"]["correction"] = correction
                    # 배율 변화가 없는 위치 보정은 atlas 절대 위치도 함께
                    # 구해 앱이 상대 보정과 교차 검증하게 한다. 앱은 두 결과가
                    # 일치할 때만 절대 앵커를 채택하고, 아니면 기존 상대 보정을
                    # 그대로 적용한다. 2×/3×에서는 절대 후보가 생기지 않는다.
                    if (self._app_anchor_known
                            and correction.get("position_correction") is True
                            and abs(float(correction.get("scale_factor", 1.0)) - 1.0) < 1e-9):
                        absolute = self.minimap_anchor_finder.find_now(
                            self.minimap.last_gray,
                            circle=mm_circle,
                            crop_origin=getattr(self.minimap, "last_crop_origin", (0, 0)),
                            capture_width=w,
                            captured_at=packet.get("captured_at"),
                        )
                        if absolute is not None:
                            packet["minimap"]["absolute"] = absolute
                            log(
                                "minimap absolute drift "
                                f"map={absolute['map_id']} floor={absolute['floor_id']} "
                                f"anchor={absolute['x']},{absolute['y']} scale={absolute['scale']} "
                                f"inliers={absolute['inliers']} score={absolute['score']} "
                                f"rot={absolute['rotation']} ms={absolute.get('ms', '-')} id={correction['id']}"
                            )
                    # 엔진도 보정 직후 dx/dy를 0에서 다시 누적하고 LK 기준을
                    # 현재 프레임으로 교체한다. 앱은 track=0으로 원자 적용한다.
                    self.minimap.rebase_after_correction(self.minimap.last_gray)
                    packet["minimap"]["dx"] = 0.0
                    packet["minimap"]["dy"] = 0.0
                    packet["minimap"]["reason"] = "미니맵 배율·위치 보정"
                    log(
                        "minimap scale correction "
                        f"id={correction['id']} method={correction['method']} "
                        f"z={correction['scale_factor']} shift={correction['center_shift']} "
                        f"inliers={correction['inliers']} rot={correction['rotation']} "
                        f"trigger={trigger} session={self.minimap.session} defer={defer}"
                    )
                result = getattr(self.minimap_checker, "last_result", None)
                check_at = float(getattr(self.minimap_checker, "last_result_at", 0.0) or 0.0)
                if result is not None and check_at and check_at != self._minimap_check_log_at:
                    self._minimap_check_log_at = check_at
                    drift = result.get("drift")
                    scale_total = result.get("pending_scale")
                    log(
                        "minimap scale check "
                        f"ok={result.get('ok')} corrected={result.get('corrected')} "
                        f"deferred={result.get('deferred', False)} "
                        f"method={result.get('method', '-')} z={result.get('scale', '-')} "
                        f"inliers={result.get('inliers', '-')} trigger={trigger}"
                        f" defer={defer}"
                        + (f" drift={drift}" if drift is not None else "")
                        + (f" pendingScale={scale_total}" if scale_total is not None else "")
                        + (f" reason={result.get('reason')}" if result.get("reason") else "")
                    )
                if (not defer and correction is None
                        and self.minimap.failures == 0):
                    absolute = self.minimap_anchor_finder.maybe_find(
                        self.minimap.last_gray,
                        circle=mm_circle,
                        crop_origin=getattr(self.minimap, "last_crop_origin", (0, 0)),
                        capture_width=w,
                        captured_at=packet.get("captured_at"),
                        allow=True,
                    )
                    if absolute is not None:
                        packet["minimap"]["absolute"] = absolute
                        # scope는 앱이 후보를 채택한 뒤 `app.minimap_anchor`로
                        # 동기화한다. 여기서 바꾸면 앱이 거부했을 때 체커의
                        # map/floor가 앵커와 어긋난다.
                        # 새 절대 앵커는 기존 LK 누적/상대 drift를 대체한다.
                        self.minimap_checker.clear("absolute_anchor")
                        self.minimap.rebase_after_correction(self.minimap.last_gray)
                        packet["minimap"]["dx"] = 0.0
                        packet["minimap"]["dy"] = 0.0
                        packet["minimap"]["reason"] = "절대 앵커 확인"
                        log(
                            "minimap absolute anchor "
                            f"kind={absolute['kind']} map={absolute['map_id']} "
                            f"floor={absolute['floor_id']} anchor={absolute['x']},{absolute['y']} "
                            f"scale={absolute['scale']} inliers={absolute['inliers']} "
                            f"score={absolute['score']} rot={absolute['rotation']} "
                            f"stable={absolute['stable']} ms={absolute.get('ms', '-')}"
                        )
            return packet
        # The minimap is the world-view HUD; once the big map opens it is gone.
        self.minimap.reset()
        self.minimap_checker.clear("map_open")
        self.minimap_anchor_finder.clear("map_open")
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
        if not motion.stable:
            # 눈·안개가 지도 위를 지나가면 모션 게이트가 지형 이동으로
            # 오판할 수 있다. 마지막 인식 화면과 그레이스케일 지형이
            # 사실상 같으면 재인식하지 않고 기존 위치·마커를 유지한다.
            # 실제 팬/줌(geometry)은 이 경로로 오지 않는다.
            if (self._settled_location is not None and motion.reason in ('structure','uncertain')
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
                self.minimap_checker.clear("map_close")
                self.minimap.grace(POST_CLOSE_GRACE_SECONDS)
                self._minimap_resume_at = time.monotonic() + .35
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
            circle = mm.get("circle") or {}
            sig = (self.minimap.session, mm["visible"], mm["lost"], round(mm["dx"], 1), round(mm["dy"], 1),
                   round(float(circle.get("x", 0)), 1), round(float(circle.get("y", 0)), 1),
                   round(float(circle.get("radius", 0)), 1), mm.get("reason"), bool(calibration),
                   correction.get("id") if correction else None)
            if sig != self._minimap_sig or resume:
                self._minimap_sig = sig
                await self.broadcast(self.minimap_message(
                    visible=mm["visible"], lost=mm["lost"], circle=mm["circle"],
                    dx=mm["dx"], dy=mm["dy"], reason=mm.get("reason"),
                    captured_at=mm.get("captured_at"), calibration=calibration,
                    correction=correction,
                ))
            self._minimap_live = bool(mm["visible"] and not mm["lost"] and not self.map_open)
        else:
            self._minimap_live = False
        if generation != self.generation or not self.capture_enabled:
            return
        if not self.map_open:
            self.last_location = None
            if mm and mm["visible"]:
                if mm["lost"]:
                    await self.set_status("idle", mm.get("reason") or "미니맵 추적 끊김")
                else:
                    await self.set_status("idle", "미니맵 위치 추적 중")
            else:
                await self.set_status("idle", "지도 닫힘")
            return
        if packet.get("pending") in ("moving","map_uncertain"):
            reason="지도 화면 전환 중 · 마커 숨김" if packet["pending"]=="map_uncertain" else "지도 이동·확대축소 중 · 마커 숨김"
            if self.last_location is not None or self.status_detail!=reason:
                await self.broadcast(self.lost_location(reason))
            self.last_location=None
            await self.set_status("map_open_no_position",reason)
            return
        if packet.get("unchanged") and self.last_location is not None:
            await self.set_status("tracking","지도 정지 · 기존 마커 유지")
            return
        result = packet["location"]
        if result is None or result.get("layer_known") is False:
            self.last_location = None
            await self.broadcast(self.lost_location("위치 또는 층 판별 실패"))
            await self.set_status("map_open_no_position", "위치 또는 층 판별 실패"); return
        mid = result.get("map_id")
        if self.map_hint is not None and mid is not None and mid != self.map_hint:
            result = None
        elif mid is None:
            mid = self.map_hint
        if mid is None or result is None:
            self.last_location = None
            await self.broadcast(self.lost_location("지도 ID 미확정; 지도 수동 선택 필요"))
            await self.set_status("map_open_no_position", "지도 ID 미확정; 지도 수동 선택 필요"); return
        msg = {"type": "engine.location", "affine": result["affine"], "zoom": result["zoom"],
               "inliers": result["inliers"], "score": result["ratio"], "floor_id": result.get("floor_id"),
               "flow_failure":getattr(self.matcher,"last_flow_failure",None), "anchor_failure":getattr(self.matcher,"last_anchor_failure",None), "map_id": mid, "layer_known": True, "captured_at":packet.get("captured_at"), "timings":self.timings, "seeded": result.get("mode") == "flow", "mode": result.get("mode", "sift")}
        if result.get("player"):
            msg["player"] = result["player"]
        self.last_location = msg
        await self.broadcast(msg)
        if generation != self.generation or not self.capture_enabled:
            return
        await self.set_status("tracking", f"map={mid} floor={msg['floor_id']} {msg['mode']} zoom={msg['zoom']:.2f} inliers={msg['inliers']}")

    def _frame_interval(self) -> float:
        """run_loop 폴링 간격. 화면 상태별로 간격을 정한다."""
        if time.monotonic() < self._fast_until:
            # 지도 열림/닫힘 전환 직후: 숨김과 첫 마커가 빨리 나오도록 20fps.
            return .05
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
        if self._minimap_live:
            # 미니맵 이동 추적은 20fps로 올려 following 지연을 줄인다. 특징점
            # 재사용 + 작은 LK 창으로 프레임당 비용을 낮춘다.
            return .05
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
