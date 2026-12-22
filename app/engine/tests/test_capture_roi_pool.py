"""Capture ROI/pool/HDR wiring tests. No Windows APIs are executed on macOS."""
from __future__ import annotations

import math
import pathlib
import sys
import time
from dataclasses import replace
from types import SimpleNamespace

import numpy as np
import pytest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from capture import (  # noqa: E402
    BITBLT_SRCCOPY,
    CAPTUREBLT,
    CaptureUnavailable,
    GameRect,
    WindowCapture,
    WindowState,
    WindowsWindowProvider,
    _DibPool,
    normalize_roi,
)


class Provider:
    def __init__(self):
        self.state = WindowState("window-1", 101, "Genshin", "wine",
                                 GameRect(-200, 40, 200, 100), True)
        self.items = [self.state]
        self.allowed = True

    def windows(self):
        return self.items

    def permission(self):
        return self.allowed


class Grabber:
    def __init__(self):
        self.requests = []

    def grab(self, rect):
        self.requests.append(dict(rect))
        h, w = rect["height"] * 2, rect["width"] * 2
        arr = np.zeros((h, w, 4), np.uint8)
        arr[:] = [10, 20, 30, 255]
        return arr

    def close(self):
        pass


# --- normalize_roi / WindowCapture.capture(roi) -----------------------------

def test_normalize_roi_accepts_forms_clips_and_rejects_bad():
    assert normalize_roi(None, 100, 50) is None
    assert normalize_roi({"x": 10, "y": 5, "width": 20, "height": 10}, 100, 50) == {
        "x": 10, "y": 5, "width": 20, "height": 10}
    assert normalize_roi({"x": 10, "y": 5, "w": 20, "h": 10}, 100, 50) == {
        "x": 10, "y": 5, "width": 20, "height": 10}
    assert normalize_roi((10, 5, 20, 10), 100, 50) == {
        "x": 10, "y": 5, "width": 20, "height": 10}
    # Partial overlap is clipped to frame bounds.
    assert normalize_roi({"x": -10, "y": -5, "width": 30, "height": 20}, 100, 50) == {
        "x": 0, "y": 0, "width": 20, "height": 15}
    assert normalize_roi({"x": 90, "y": 45, "width": 50, "height": 50}, 100, 50) == {
        "x": 90, "y": 45, "width": 10, "height": 5}
    for bad in (
        {"x": 100, "y": 0, "width": 10, "height": 10},  # completely outside
        {"x": 0, "y": 0, "width": 0, "height": 10},
        {"x": 0, "y": 0, "width": 10, "height": -1},
        {"x": float("nan"), "y": 0, "width": 10, "height": 10},
        {"x": True, "y": 0, "width": 10, "height": 10},
        {"x": 0, "y": 0},
        "nonsense",
    ):
        with pytest.raises(ValueError):
            normalize_roi(bad, 100, 50)


def test_capture_interval_propagates_to_provider():
    class IntervalProvider(Provider):
        def __init__(self):
            super().__init__()
            self.intervals = []

        def set_capture_interval_ms(self, value):
            self.intervals.append(value)

    p = IntervalProvider()
    cap = WindowCapture(provider=p)
    cap.set_capture_interval_ms(25.0)
    assert p.intervals == [25.0]
    cap.set_capture_interval_ms(0)
    assert p.intervals[-1] is None


def test_capture_roi_uses_provider_grab_region_and_maps_rect(monkeypatch):
    monkeypatch.delenv("GENSHIN_OVERLAY_GUARD_NOCAPTURE", raising=False)

    class RoiProvider(Provider):
        def __init__(self):
            super().__init__()
            self.requests = []

        def grab_region(self, state, roi):
            self.requests.append(dict(roi))
            arr = np.zeros((roi["height"], roi["width"], 4), np.uint8)
            arr[:] = [11, 22, 33, 255]
            return arr

    p = RoiProvider()
    cap = WindowCapture(provider=p)
    assert cap.connect(101, "", "window-1") is None
    image, rect = cap.capture(roi={"x": 10, "y": 5, "width": 40, "height": 20})
    assert p.requests == [{"x": 10, "y": 5, "width": 40, "height": 20}]
    assert image.shape == (20, 40, 3) and image[0, 0].tolist() == [11, 22, 33]
    assert (rect.x, rect.y, rect.w, rect.h) == (-190, 45, 40, 20)
    assert (rect.scale_x, rect.scale_y) == (1.0, 1.0)
    # Clipped request metadata maps to the clipped client sub-rect.
    image, rect = cap.capture(roi=(-5, -5, 20, 20))
    assert p.requests[-1] == {"x": 0, "y": 0, "width": 15, "height": 15}
    assert image.shape == (15, 15, 3)
    assert (rect.x, rect.y, rect.w, rect.h) == (-200, 40, 15, 15)


def test_capture_roi_uses_grab_window_roi_kwarg_when_supported(monkeypatch):
    monkeypatch.delenv("GENSHIN_OVERLAY_GUARD_NOCAPTURE", raising=False)

    class KwProvider(Provider):
        def __init__(self):
            super().__init__()
            self.calls = []

        def grab_window(self, state, roi=None):
            self.calls.append(None if roi is None else dict(roi))
            if roi is None:
                return np.full((100, 200, 4), 5, np.uint8)
            arr = np.zeros((roi["height"], roi["width"], 4), np.uint8)
            arr[:] = [7, 8, 9, 255]
            return arr

    p = KwProvider()
    cap = WindowCapture(provider=p)
    assert cap.connect(101, "", "window-1") is None
    image, rect = cap.capture(roi={"x": 10, "y": 5, "width": 40, "height": 20})
    assert p.calls == [{"x": 10, "y": 5, "width": 40, "height": 20}]
    assert image[0, 0].tolist() == [7, 8, 9]
    assert (rect.x, rect.y, rect.w, rect.h) == (-190, 45, 40, 20)


def test_capture_roi_crops_full_frame_for_legacy_one_arg_grab_window(monkeypatch):
    monkeypatch.delenv("GENSHIN_OVERLAY_GUARD_NOCAPTURE", raising=False)

    class FullOnly(Provider):
        def __init__(self):
            super().__init__()
            self.calls = 0

        def grab_window(self, state):
            self.calls += 1
            arr = np.zeros((200, 400, 4), np.uint8)  # 2x scaled full frame
            arr[:, :, 0] = np.arange(400, dtype=np.uint8)[None, :]
            arr[:, :, 1] = np.arange(200, dtype=np.uint8)[:, None]
            arr[:, :, 2] = 7
            arr[:, :, 3] = 255
            return arr

    p = FullOnly()
    cap = WindowCapture(provider=p)
    assert cap.connect(101, "", "window-1") is None
    image, rect = cap.capture(roi={"x": 10, "y": 5, "width": 40, "height": 20})
    assert p.calls == 1
    assert image.shape == (40, 80, 3)
    # 2x scale: ROI maps to [20:100, 10:50] in the full frame.
    assert image[0, 0].tolist() == [20, 10, 7]
    assert image[0, -1].tolist() == [99, 10, 7]
    assert (rect.x, rect.y, rect.w, rect.h) == (-190, 45, 40, 20)
    assert (rect.scale_x, rect.scale_y) == (2.0, 2.0)


def test_capture_roi_screen_fallback_requests_roi_rect(monkeypatch):
    monkeypatch.delenv("GENSHIN_OVERLAY_GUARD_NOCAPTURE", raising=False)
    p, g = Provider(), Grabber()
    cap = WindowCapture(provider=p, screen_grabber_factory=lambda: g)
    assert cap.connect(101, "", "window-1") is None
    image, rect = cap.capture(roi={"x": 10, "y": 5, "width": 40, "height": 20})
    assert g.requests == [{"left": -190, "top": 45, "width": 40, "height": 20}]
    assert image.shape == (40, 80, 3) and image[0, 0].tolist() == [10, 20, 30]
    assert (rect.x, rect.y, rect.w, rect.h) == (-190, 45, 40, 20)
    assert (rect.scale_x, rect.scale_y) == (2.0, 2.0)


def test_capture_roi_isolated_failure_falls_back_to_composited(monkeypatch):
    monkeypatch.delenv("GENSHIN_OVERLAY_GUARD_NOCAPTURE", raising=False)

    class Refusing(Provider):
        allow_composited_fallback = True

        def grab_region(self, state, roi):
            raise RuntimeError("bitblt boom")

    p, g = Refusing(), Grabber()
    cap = WindowCapture(provider=p, screen_grabber_factory=lambda: g)
    assert cap.connect(101, "", "window-1") is None
    image, rect = cap.capture(roi={"x": 10, "y": 5, "width": 40, "height": 20})
    assert g.requests == [{"left": -190, "top": 45, "width": 40, "height": 20}]
    assert "bitblt boom" in cap.last_isolated_error
    assert image[0, 0].tolist() == [10, 20, 30]


def test_capture_roi_isolated_failure_without_fallback_is_fatal(monkeypatch):
    monkeypatch.delenv("GENSHIN_OVERLAY_GUARD_NOCAPTURE", raising=False)

    class Refusing(Provider):
        def grab_region(self, state, roi):
            raise RuntimeError("bitblt boom")

    p, g = Refusing(), Grabber()
    cap = WindowCapture(provider=p, screen_grabber_factory=lambda: g)
    assert cap.connect(101, "", "window-1") is None
    with pytest.raises(CaptureUnavailable, match="bitblt boom"):
        cap.capture(roi={"x": 10, "y": 5, "width": 40, "height": 20})
    assert g.requests == []


# --- DIB pool LRU + provider slot lifecycle --------------------------------

def test_dib_pool_is_lru_bounded_and_destroys_on_eviction_and_close():
    destroyed = []
    created = []

    def create(key, ref):
        created.append((key, ref))
        return {"key": key, "ref": ref}

    pool = _DibPool(create, destroyed.append, max_slots=3)
    a = pool.acquire((10, 20), "ref1")
    b = pool.acquire((30, 40), "ref1")
    c = pool.acquire((50, 60), "ref2")
    assert pool.live_slots == 3
    # Reuse same size -> LRU touch, no create.
    assert pool.acquire((10, 20), "ref3") is a
    assert len(created) == 3 and pool.hits == 1
    # New size evicts least-recently-used (30,40).
    d = pool.acquire((70, 80), "ref2")
    assert destroyed == [b]
    assert pool.keys == [(50, 60), (10, 20), (70, 80)]
    assert pool.evictions == 1
    # Acquiring again for an evicted size recreates it (evicting current LRU).
    e = pool.acquire((30, 40), "ref2")
    assert e is not b and destroyed == [b, c]
    assert pool.live_slots == 3
    pool.clear()
    assert pool.live_slots == 0
    assert len(destroyed) == 5  # every created slot eventually destroyed
    assert a["key"] == (10, 20) and d["key"] == (70, 80)
    assert pool.acquire((1, 1), "r")["key"] == (1, 1)


def test_dib_pool_create_failure_does_not_enter_pool():
    pool = _DibPool(lambda key, ref: None, lambda slot: None, max_slots=2)
    with pytest.raises(RuntimeError, match="create_dib_failed"):
        pool.acquire((5, 5))
    assert pool.live_slots == 0


def test_provider_dib_slot_creates_topdown_dib_and_frees_in_order():
    events = []

    class FakeHeader:
        pass

    class FakeBMI:
        def __init__(self):
            self.bmiHeader = SimpleNamespace(biSize=0, biWidth=0, biHeight=0,
                                             biPlanes=0, biBitCount=0, biCompression=0)

    counter = {"dc": 0, "bmp": 0}

    class FakeGdi:
        def CreateCompatibleDC(self, ref):
            counter["dc"] += 1
            mem = f"mem{counter['dc']}"
            events.append(("create_dc", mem, ref))
            return mem

        def CreateDIBSection(self, mem, bmi, usage, bits_ref, section, offset):
            counter["bmp"] += 1
            bmp = f"bmp{counter['bmp']}"
            bits_ref.value = 0x1000 + counter["bmp"]
            events.append(("create_dib", mem, bmp, bmi.bmiHeader.biWidth,
                           bmi.bmiHeader.biHeight, bmi.bmiHeader.biBitCount,
                           bmi.bmiHeader.biCompression))
            return bmp

        def SelectObject(self, mem, obj):
            events.append(("select", mem, obj))
            return "prev_bitmap"

        def DeleteObject(self, bmp):
            events.append(("delete_bmp", bmp))
            return True

        def DeleteDC(self, mem):
            events.append(("delete_dc", mem))
            return True

    p = object.__new__(WindowsWindowProvider)
    p.c = SimpleNamespace(sizeof=lambda _: 40, byref=lambda x: x,
                          c_void_p=lambda value=None: SimpleNamespace(value=value))
    p.g = FakeGdi()
    p.BITMAPINFO = FakeBMI
    p.BITMAPINFOHEADER = FakeHeader
    p._dib_pool = _DibPool(p._create_dib_slot, p._destroy_dib_slot, max_slots=2)

    slot = p._dib_pool.acquire((64, 32), "hdc")
    assert slot["bits"].value == 0x1001
    assert slot["mem"] == "mem1" and slot["bmp"] == "bmp1"
    create_event = next(e for e in events if e[0] == "create_dib")
    assert create_event[3:] == (64, -32, 32, 0)  # top-down, 32bpp, BI_RGB
    # Same-size capture reuses the pooled slot without new GDI allocations.
    assert p._dib_pool.acquire((64, 32), "hdc2") is slot
    assert sum(1 for e in events if e[0] == "create_dc") == 1

    slot2 = p._dib_pool.acquire((100, 50), "hdc")
    assert slot2["mem"] == "mem2"
    # Third size evicts the LRU slot (64,32) and frees it in order.
    p._dib_pool.acquire((200, 100), "hdc")
    after_evict = events[events.index(("create_dc", "mem3", "hdc")):]
    # Destruction of mem1 happened just before creating mem3.
    idx_select = events.index(("select", "mem1", "prev_bitmap"))
    idx_delete = events.index(("delete_bmp", "bmp1"))
    idx_dc = events.index(("delete_dc", "mem1"))
    assert idx_select < idx_delete < idx_dc
    assert idx_dc < events.index(("create_dc", "mem3", "hdc"))
    assert after_evict is not None

    p.close()
    assert p._dib_pool.live_slots == 0
    assert sum(1 for e in events if e[0] == "delete_bmp") == 3
    assert sum(1 for e in events if e[0] == "delete_dc") == 3
    # Every delete_bmp is immediately preceded by a deselect to the old bitmap.
    for bmp, mem in (("bmp1", "mem1"), ("bmp2", "mem2"), ("bmp3", "mem3")):
        delete_idx = events.index(("delete_bmp", bmp))
        assert events[delete_idx - 1] == ("select", mem, "prev_bitmap")
        assert events[delete_idx + 1] == ("delete_dc", mem)


# --- Windows provider ROI BitBlt / FP16 / HDR wiring (all fakes) -----------

def test_region_bitblt_uses_srccopy_never_captureblt_and_reuses_pool():
    p = object.__new__(WindowsWindowProvider)
    p.c = SimpleNamespace(string_at=lambda ptr, n: bytes(ptr[:n]))
    released = []
    p.u = SimpleNamespace(GetDC=lambda hwnd: "hdc",
                          ReleaseDC=lambda hwnd, hdc: released.append(hdc))
    buffer = bytearray([5, 6, 7, 255] * 20 * 10)
    slot = {"mem": "memdc", "bmp": "bmp", "old": "old", "bits": buffer,
            "width": 20, "height": 10}
    created = []

    def create(key, ref):
        created.append((key, ref))
        return slot

    destroyed = []
    p._dib_pool = _DibPool(create, lambda s: destroyed.append(s["mem"]), 4)
    calls = []

    def bitblt(dest, x, y, w, h, src, sx, sy, rop):
        calls.append((dest, x, y, w, h, src, sx, sy, rop))
        return True

    p.g = SimpleNamespace(BitBlt=bitblt)
    roi = {"x": 3, "y": 4, "width": 20, "height": 10}
    shot = p._grab_region_bitblt(123, roi)
    assert shot.shape == (10, 20, 4) and shot[0, 0].tolist() == [5, 6, 7, 255]
    assert created == [((20, 10), "hdc")]
    assert calls[0] == ("memdc", 0, 0, 20, 10, "hdc", 3, 4, BITBLT_SRCCOPY)
    assert BITBLT_SRCCOPY == 0x00CC0020
    assert (calls[0][-1] & CAPTUREBLT) == 0
    assert released == ["hdc"]
    # Same ROI size reuses pooled DIB/DC.
    shot2 = p._grab_region_bitblt(123, roi)
    assert shot2.shape == (10, 20, 4) and len(created) == 1
    # Blank destination is rejected so callers can fall back to PrintWindow.
    buffer[:] = b"\x00" * len(buffer)
    assert p._grab_region_bitblt(123, roi) is None
    assert p._last_bitblt_error == "bitblt_blank"
    assert destroyed == []


def _fake_win_provider():
    p = object.__new__(WindowsWindowProvider)
    p.c = SimpleNamespace(c_void_p=lambda v=None: v, byref=lambda x: x)

    class Rect:
        def __init__(self):
            self.left = self.top = self.right = self.bottom = 0

    class Point:
        def __init__(self, x=0, y=0):
            self.x = x
            self.y = y

    p.w = SimpleNamespace(HWND=lambda h: h, RECT=Rect, POINT=Point)

    def get_client_rect(hwnd, rect):
        rect.left, rect.top, rect.right, rect.bottom = 0, 0, 80, 60
        return True

    def client_to_screen(hwnd, pt):
        pt.x, pt.y = 100, 200
        return True

    p.u = SimpleNamespace(GetClientRect=get_client_rect,
                          ClientToScreen=client_to_screen)
    p.g = SimpleNamespace()
    p.dpi_context = None
    p.hdr_active = True
    p.sdr_white_nits = 80.0
    p.last_capture_path = "gdi"
    p.last_capture_reason = None
    p.fp16_source = None
    p._last_bitblt_error = None
    p.refresh_hdr_state = lambda **kwargs: None
    return p


def _win_state():
    return WindowState("42", 101, "Genshin", "GenshinImpact.exe",
                       GameRect(100, 200, 80, 60), True, coordinate_space="physical")


def test_hdr_probe_defaults_to_sdr80_on_failure_and_caches_ttl():
    p = object.__new__(WindowsWindowProvider)
    p._hdr_probe_at = None
    p.hdr_probe_ttl = 15.0
    p.hdr_active = False
    p.sdr_white_nits = 80.0
    p._hdr_probe_error = None
    # On non-Windows calling the real probe raises gracefully; defaults apply.
    p.refresh_hdr_state()
    assert p.hdr_active is False
    assert p.sdr_white_nits == 80.0
    assert p._hdr_probe_error is not None

    # Cached failure: a new probe is not attempted within TTL.
    calls = []
    p._probe_hdr_display = lambda: (calls.append(1) or (True, 320.0))
    p.refresh_hdr_state()
    assert calls == [] and p.hdr_active is False
    # Expiring TTL picks up the new display state.
    p._hdr_probe_at = time.monotonic() - 100.0
    p.refresh_hdr_state()
    assert calls == [1] and p.hdr_active is True and p.sdr_white_nits == 320.0
    assert p._hdr_probe_error is None
    # force bypasses TTL.
    p._probe_hdr_display = lambda: (False, 160.0)
    p.refresh_hdr_state(force=True)
    assert p.hdr_active is False and p.sdr_white_nits == 160.0


def test_fp16_source_roi_is_tonemapped_and_marked_as_capture_path():
    p = _fake_win_provider()
    state = _win_state()
    calls = []

    def source(st, roi):
        calls.append((st.window_id, dict(roi)))
        arr = np.zeros((roi["height"], roi["width"], 4), np.float16)
        arr[..., 0] = 0.5  # R
        arr[..., 1] = 1.0  # G
        arr[..., 2] = 0.0  # B
        arr[..., 3] = 1.0
        return arr

    p.fp16_source = source
    shot = p.grab_window(state, roi={"x": 10, "y": 5, "width": 20, "height": 10})
    assert calls == [("42", {"x": 10, "y": 5, "width": 20, "height": 10})]
    assert p.last_capture_path == "fp16_roi"
    assert p.last_capture_reason is None
    assert shot.shape == (10, 20, 3) and shot.dtype == np.uint8
    assert shot[0, 0].tolist() == [0, 246, 188]  # BGR: B=0, G~246, R=188


def test_fp16_source_full_frame_result_is_cropped_to_requested_roi():
    p = _fake_win_provider()
    state = _win_state()
    arr = np.zeros((60, 80, 4), np.float16)
    arr[..., 0] = 0.25
    arr[..., 1] = 0.5
    arr[..., 2] = 0.75
    arr[..., 3] = 1.0
    seen = []

    def source(st, roi):
        seen.append(dict(roi))
        return arr

    p.fp16_source = source
    shot = p.grab_window(state, roi={"x": 10, "y": 5, "width": 20, "height": 10})
    assert shot.shape == (10, 20, 3)
    assert seen == [{"x": 10, "y": 5, "width": 20, "height": 10}]
    assert p.last_capture_path == "fp16_roi"
    # Verify against direct tonemap of the ROI slice (only ROI was tonemapped).
    import hdr
    expected = hdr.tonemap_rgba16f_to_bgr(arr[5:15, 10:30])[0, 0].tolist()
    assert shot[0, 0].tolist() == expected


def test_fp16_source_raw_bytes_packet_with_pitch_for_roi():
    p = _fake_win_provider()
    state = _win_state()
    width, height = 20, 10
    pitch = width * 8 + 16
    arr = np.zeros((height, width, 4), np.float16)
    arr[..., 0] = 0.5
    arr[..., 1] = 0.0
    arr[..., 2] = 0.0
    arr[..., 3] = 1.0
    buf = bytearray(b"\x00" * (height * pitch))
    for y in range(height):
        row = arr[y].astype("<f2").tobytes()
        buf[y * pitch:y * pitch + len(row)] = row
    p.fp16_source = lambda st, roi: {"data": bytes(buf), "width": width,
                                     "height": height, "row_pitch": pitch}
    shot = p.grab_window(state, roi={"x": 10, "y": 5, "width": 20, "height": 10})
    assert p.last_capture_path == "fp16_roi"
    assert shot.shape == (10, 20, 3) and shot[0, 0].tolist() == [0, 0, 188]


def test_fp16_source_falls_back_safely_to_gdi_and_records_reason():
    p = _fake_win_provider()
    state = _win_state()
    gdi_roi = np.full((10, 20, 4), 0, np.uint8)
    gdi_roi[:] = [1, 2, 3, 255]
    p._grab_region_bitblt = lambda hwnd, roi: gdi_roi
    p.fp16_source = lambda st, roi: (_ for _ in ()).throw(RuntimeError("wgc unavailable"))
    shot = p.grab_window(state, roi={"x": 10, "y": 5, "width": 20, "height": 10})
    assert p.last_capture_path == "bitblt_roi"
    assert "fp16_fallback" in p.last_capture_reason and "wgc unavailable" in p.last_capture_reason
    assert shot[0, 0].tolist() == [1, 2, 3, 255]

    # Blank FP16 result also falls back and records why.
    p.fp16_source = lambda st, roi: np.zeros((10, 20, 4), np.float16)
    shot = p.grab_window(state, roi={"x": 10, "y": 5, "width": 20, "height": 10})
    assert p.last_capture_path == "bitblt_roi"
    assert "fp16_blank" in p.last_capture_reason


def test_bitblt_failure_falls_back_to_printwindow_full_crop():
    p = _fake_win_provider()
    state = _win_state()
    full = np.zeros((60, 80, 4), np.uint8)
    full[:, :, 0] = np.arange(80, dtype=np.uint8)[None, :]
    full[:, :, 1] = np.arange(60, dtype=np.uint8)[:, None]
    full[:, :, 2] = 99
    full[:, :, 3] = 255

    def failing_bitblt(hwnd, roi):
        p._last_bitblt_error = "bitblt_blank"
        return None

    p._grab_region_bitblt = failing_bitblt
    p._grab_full_gdi = lambda hwnd, cw, ch, origin=None: full
    p.fp16_source = None
    shot = p.grab_window(state, roi={"x": 10, "y": 5, "width": 20, "height": 10})
    assert p.last_capture_path == "printwindow_crop"
    assert "fp16_source_unavailable" in p.last_capture_reason
    assert "bitblt_fallback" in p.last_capture_reason
    assert "bitblt_blank" in p.last_capture_reason
    assert np.array_equal(shot, full[5:15, 10:30])
    assert shot.shape == (10, 20, 4)


def test_full_capture_without_fp16_source_uses_printwindow_path():
    p = _fake_win_provider()
    state = _win_state()
    full = np.full((60, 80, 4), 7, np.uint8)
    full[:, :, 3] = 255
    p._grab_full_gdi = lambda hwnd, cw, ch, origin=None: full
    shot = p.grab_window(state)
    assert p.last_capture_path == "printwindow"
    assert p.last_capture_reason == "fp16_source_unavailable"
    assert shot.shape == (60, 80, 4)


def test_ingest_fp16_frame_hook_crops_and_tonemaps_roi():
    p = _fake_win_provider()
    p.sdr_white_nits = 160.0
    full = np.zeros((60, 80, 4), np.float16)
    full[..., 0] = 1.0  # scRGB 1.0 at 160 nits -> 0.5 linear -> 188 sRGB
    full[..., 3] = 1.0
    roi = {"x": 10, "y": 5, "width": 20, "height": 10}
    shot = p.ingest_fp16_frame(full, roi)
    assert shot.shape == (10, 20, 3)
    assert shot[0, 0].tolist() == [0, 0, 188]
    # Dict packet with padded raw bytes also supports ROI crop.
    width, height = 20, 10
    pitch = width * 8 + 8
    arr = np.zeros((height, width, 4), np.float16)
    arr[..., 1] = 0.5
    arr[..., 3] = 1.0
    buf = b"".join(arr[y].astype("<f2").tobytes() + b"\x00" * 8 for y in range(height))
    packet = {"data": buf, "width": width, "height": height, "row_pitch": pitch}
    out = p.ingest_fp16_frame(packet, roi)
    # G=0.5 at 160 nits -> 0.25 linear -> ~137 sRGB; BGR order puts it in index 1.
    assert out.shape == (10, 20, 3) and out[0, 0].tolist() == [0, 137, 0]
