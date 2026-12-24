"""Window metadata and capture adapters. Importing this module never reads the screen.

macOS uses Quartz desktop points; Windows uses physical screen pixels. The wire
message declares that space so Electron, not a guessed global DPI, maps to DIP.
Pixel capture is lazy, explicit, and limited to a visible foreground selection.
"""
from __future__ import annotations

import inspect
import math
import os
import platform
import time
from collections import OrderedDict
from dataclasses import dataclass, replace
from typing import Callable

# Plain BitBlt SRCCOPY. Never OR CAPTUREBLT (0x40000000): it causes flicker and
# can include the overlay in the capture.
BITBLT_SRCCOPY = 0x00CC0020
CAPTUREBLT = 0x40000000
DIB_POOL_SLOTS = 4


@dataclass
class GameRect:
    x: int
    y: int
    w: int
    h: int
    scale_x: float = 1.0
    scale_y: float = 1.0
    visible: bool = True
    minimized: bool = False
    ok: bool = True
    reason: str | None = None
    title: str = ""

    def wire(self):
        return {"x": self.x, "y": self.y, "width": self.w, "height": self.h}


@dataclass
class WindowState:
    window_id: str
    pid: int
    title: str
    process_name: str
    rect: GameRect
    active: bool
    visible: bool = True
    minimized: bool = False
    coordinate_space: str = "dip"
    rect_kind: str = "client"
    reason: str | None = None

    @property
    def ok(self):
        return self.visible and not self.minimized and self.active and self.rect.w > 0 and self.rect.h > 0 and not self.reason

    def message(self):
        reason = self.reason or ("minimized" if self.minimized else "not_visible" if not self.visible else "inactive" if not self.active else "empty_rect" if self.rect.w <= 0 or self.rect.h <= 0 else None)
        return {"v": 2, "type": "engine.game_window", "seq": 0,
                "window_id": self.window_id, "window_title": self.title, "pid": self.pid,
                "content_rect": self.rect.wire(), "scale_x": self.rect.scale_x, "scale_y": self.rect.scale_y,
                "coordinate_space": self.coordinate_space, "rect_kind": self.rect_kind,
                "visible": self.visible, "minimized": self.minimized, "active": self.active,
                "ok": bool(self.ok), "reason": reason}

    def listing(self):
        return {"window_id": self.window_id, "pid": self.pid, "title": self.title,
                "process_name": self.process_name, "visible": self.visible,
                "minimized": self.minimized, "active": self.active,
                "content_rect": self.rect.wire(), "coordinate_space": self.coordinate_space,
                "rect_kind": self.rect_kind}


class CaptureUnavailable(RuntimeError):
    def __init__(self, state: WindowState):
        self.state = state
        super().__init__(state.message()["reason"] or "capture_unavailable")


def looks_like_game(title, owner):
    process = str(owner).replace("\\", "/").rsplit("/", 1)[-1].casefold()
    game_processes = {"genshinimpact.exe", "yuanshen.exe", "genshin impact", "原神", "원신"}
    return process in game_processes or process == "wine" or process.startswith("wine64") or (
        not process and str(title).strip().casefold() in {"genshin impact", "原神", "원신"}
    )


def normalize_roi(roi, width: int, height: int) -> dict | None:
    """Validate and clip an ROI against a (width, height) frame/client box.

    Accepted ROI forms: ``{"x", "y", "width", "height"}`` (also ``w``/``h``)
    or a 4-tuple/list ``(x, y, width, height)``.  Coordinates are in the same
    pixel space as the frame (client physical pixels on Windows).  Partial
    overlap is clipped to the frame; empty/invalid rectangles raise ValueError.
    """
    if roi is None:
        return None
    if isinstance(roi, dict):
        if "x" not in roi or "y" not in roi:
            raise ValueError("roi requires x and y")
        x = roi["x"]
        y = roi["y"]
        rw = roi.get("width", roi.get("w"))
        rh = roi.get("height", roi.get("h"))
        if rw is None or rh is None:
            raise ValueError("roi requires width and height")
    elif isinstance(roi, (tuple, list)) and len(roi) == 4:
        x, y, rw, rh = roi
    else:
        raise ValueError("invalid roi")
    vals = []
    for value in (x, y, rw, rh):
        if isinstance(value, bool):
            raise ValueError("invalid roi coordinate")
        try:
            fv = float(value)
        except (TypeError, ValueError):
            raise ValueError("invalid roi coordinate") from None
        if not math.isfinite(fv):
            raise ValueError("invalid roi coordinate")
        vals.append(int(round(fv)))
    x, y, rw, rh = vals
    if rw <= 0 or rh <= 0:
        raise ValueError("roi must have positive size")
    if width <= 0 or height <= 0:
        raise ValueError("empty frame bounds")
    x0 = max(0, x)
    y0 = max(0, y)
    x1 = min(int(width), x + rw)
    y1 = min(int(height), y + rh)
    if x1 <= x0 or y1 <= y0:
        raise ValueError("roi outside frame bounds")
    return {"x": x0, "y": y0, "width": x1 - x0, "height": y1 - y0}


class _DibPool:
    """Small LRU pool of reusable DIB/DC surfaces keyed by (width, height)."""

    def __init__(self, create_slot, destroy_slot, max_slots: int = DIB_POOL_SLOTS):
        self._create_slot = create_slot
        self._destroy_slot = destroy_slot
        self.max_slots = max(1, int(max_slots))
        self._slots: OrderedDict[tuple[int, int], object] = OrderedDict()
        self.hits = 0
        self.misses = 0
        self.evictions = 0

    def acquire(self, key, ref=None):
        key = (int(key[0]), int(key[1]))
        slot = self._slots.get(key)
        if slot is not None:
            self._slots.move_to_end(key)
            self.hits += 1
            return slot
        self.misses += 1
        while len(self._slots) >= self.max_slots:
            _, evicted = self._slots.popitem(last=False)
            self.evictions += 1
            self._destroy_safe(evicted)
        slot = self._create_slot(key, ref)
        if slot is None:
            raise RuntimeError("create_dib_failed")
        self._slots[key] = slot
        return slot

    def _destroy_safe(self, slot):
        try:
            self._destroy_slot(slot)
        except Exception:
            pass

    def clear(self):
        while self._slots:
            _, slot = self._slots.popitem(last=False)
            self._destroy_safe(slot)

    close = clear

    @property
    def keys(self) -> list[tuple[int, int]]:
        return list(self._slots.keys())

    @property
    def live_slots(self) -> int:
        return len(self._slots)


def _query_displayconfig_hdr():
    """Best-effort Windows DisplayConfig query: (hdr_active, sdr_white_nits).

    Returns advanced-color enabled for any active target (bit 1 of
    DISPLAYCONFIG_ADVANCED_COLOR_INFO.value) and the target's Windows SDR white
    level converted from raw units.  Never call directly outside Windows without
    catching exceptions; the provider wraps this in a TTL cache and defaults.
    """
    import ctypes
    from ctypes import wintypes as w

    user32 = ctypes.WinDLL("user32", use_last_error=True)

    class LUID(ctypes.Structure):
        _fields_ = [("LowPart", w.DWORD), ("HighPart", w.LONG)]

    class HEADER(ctypes.Structure):
        _fields_ = [("type", w.UINT32), ("size", w.UINT32),
                    ("adapterId", LUID), ("id", w.UINT32)]

    class SDR_WHITE(ctypes.Structure):
        _fields_ = [("header", HEADER), ("SDRWhiteLevel", w.UINT32)]

    class ADV_COLOR(ctypes.Structure):
        _fields_ = [("header", HEADER), ("value", w.UINT32),
                    ("colorEncoding", w.UINT32), ("bitsPerColorChannel", w.UINT32)]

    class SOURCE_INFO(ctypes.Structure):
        _fields_ = [("adapterId", LUID), ("id", w.UINT32),
                    ("modeInfoIdx", w.UINT32), ("statusFlags", w.UINT32)]

    class RATIONAL(ctypes.Structure):
        _fields_ = [("numerator", w.UINT32), ("denominator", w.UINT32)]

    class TARGET_INFO(ctypes.Structure):
        _fields_ = [("adapterId", LUID), ("id", w.UINT32),
                    ("modeInfoIdx", w.UINT32), ("outputTechnology", w.UINT32),
                    ("rotation", w.UINT32), ("scaling", w.UINT32),
                    ("refreshRate", RATIONAL), ("scanLineOrdering", w.UINT32),
                    ("targetAvailable", w.BOOL), ("statusFlags", w.UINT32)]

    class PATH_INFO(ctypes.Structure):
        _fields_ = [("sourceInfo", SOURCE_INFO), ("targetInfo", TARGET_INFO)]

    user32.GetDisplayConfigBufferSizes.argtypes = [
        w.UINT32, ctypes.POINTER(w.UINT32), ctypes.POINTER(w.UINT32)]
    user32.GetDisplayConfigBufferSizes.restype = w.LONG
    user32.QueryDisplayConfig.argtypes = [
        w.UINT32, ctypes.POINTER(w.UINT32), ctypes.POINTER(PATH_INFO),
        ctypes.POINTER(w.UINT32), ctypes.c_void_p, ctypes.c_void_p]
    user32.QueryDisplayConfig.restype = w.LONG
    user32.DisplayConfigGetDeviceInfo.argtypes = [ctypes.c_void_p]
    user32.DisplayConfigGetDeviceInfo.restype = w.LONG

    QDC_ONLY_ACTIVE_PATHS = 2
    INFO_GET_ADVANCED_COLOR_INFO = 9
    INFO_GET_SDR_WHITE_LEVEL = 11

    num_paths, num_modes = w.UINT32(), w.UINT32()
    if user32.GetDisplayConfigBufferSizes(
            QDC_ONLY_ACTIVE_PATHS, ctypes.byref(num_paths), ctypes.byref(num_modes)) != 0:
        return False, 80.0
    if num_paths.value == 0:
        return False, 80.0
    paths = (PATH_INFO * num_paths.value)()
    # Generous opaque mode buffer: mode info is not needed for HDR queries.
    mode_buf = ctypes.create_string_buffer(max(1, int(num_modes.value)) * 128)
    path_count = w.UINT32(num_paths.value)
    mode_count = w.UINT32(num_modes.value)
    if user32.QueryDisplayConfig(
            QDC_ONLY_ACTIVE_PATHS, ctypes.byref(path_count), paths,
            ctypes.byref(mode_count), ctypes.cast(mode_buf, ctypes.c_void_p), None) != 0:
        return False, 80.0

    from hdr import sdr_white_level_from_windows_raw

    hdr_active = False
    sdr_nits = 80.0
    have_sdr = False
    for index in range(int(path_count.value)):
        target = paths[index].targetInfo
        sdr = SDR_WHITE()
        sdr.header.type = INFO_GET_SDR_WHITE_LEVEL
        sdr.header.size = ctypes.sizeof(SDR_WHITE)
        sdr.header.adapterId = target.adapterId
        sdr.header.id = target.id
        nits = 80.0
        rc_sdr = user32.DisplayConfigGetDeviceInfo(ctypes.cast(ctypes.byref(sdr), ctypes.c_void_p))
        if rc_sdr == 0:
            nits = sdr_white_level_from_windows_raw(sdr.SDRWhiteLevel)

        adv = ADV_COLOR()
        adv.header.type = INFO_GET_ADVANCED_COLOR_INFO
        adv.header.size = ctypes.sizeof(ADV_COLOR)
        adv.header.adapterId = target.adapterId
        adv.header.id = target.id
        rc_adv = user32.DisplayConfigGetDeviceInfo(ctypes.cast(ctypes.byref(adv), ctypes.c_void_p))
        enabled = rc_adv == 0 and bool(adv.value & 0x2)
        if enabled:
            hdr_active = True
            if rc_sdr == 0:
                sdr_nits = nits
                have_sdr = True
            break
        if rc_sdr == 0 and not have_sdr:
            sdr_nits = nits
            have_sdr = True
    return hdr_active, sdr_nits


def _is_wine_owner(owner) -> bool:
    name = str(owner).casefold()
    return name == "wine" or name.startswith("wine64")


class MacWindowProvider:
    isolated = True
    def __init__(self):
        try:
            import Quartz
            from AppKit import NSWorkspace
        except ImportError as e:
            raise RuntimeError("macOS 창 조회에는 프로젝트 venv의 pyobjc-framework-Quartz/Cocoa가 필요합니다") from e
        self.q = Quartz
        self.workspace = NSWorkspace.sharedWorkspace()
        self.screenkit = None
        self.capture_interval_ms = None

    def set_capture_interval_ms(self, interval_ms):
        try:
            value = float(interval_ms)
        except (TypeError, ValueError):
            value = None
        self.capture_interval_ms = value if value is not None and math.isfinite(value) and value > 0 else None

    @staticmethod
    def _candidate_layer(layer: int, owner: str) -> bool:
        # 일반 앱 창(layer 0)과 Wine 게임 창을 후보로 본다. Wine은 전체화면/승격
        # 창을 0이 아닌 CGWindowLevel(관측: 21, 26; Wine/CrossOver 버전마다 다름)로
        # 올리므로 owner=wine인 비음수 레이어를 허용한다. 제목/크기/게임 판별은
        # 상위 list_windows/looks_like_game이 계속 거른다.
        if layer == 0:
            return True
        return layer > 0 and _is_wine_owner(owner)

    def windows(self):
        q = self.q
        onscreen = q.CGWindowListCopyWindowInfo(q.kCGWindowListOptionOnScreenOnly | q.kCGWindowListExcludeDesktopElements, q.kCGNullWindowID) or []
        onscreen_ids = {int(w[q.kCGWindowNumber]) for w in onscreen}
        def _front_candidate(w):
            layer = int(w.get(q.kCGWindowLayer, -1))
            owner = str(w.get(q.kCGWindowOwnerName, ""))
            b = w.get(q.kCGWindowBounds, {})
            return (self._candidate_layer(layer, owner)
                    and b.get("Width", 0) >= 100
                    and b.get("Height", 0) >= 100)
        front = next((w for w in onscreen if _front_candidate(w)), None)
        front_id = int(front[q.kCGWindowNumber]) if front else None
        # All-spaces enumeration has a different order from the current desktop.
        # Keep inactive choices from it, but use the onscreen snapshot for focus.
        raw = q.CGWindowListCopyWindowInfo(q.kCGWindowListOptionAll | q.kCGWindowListExcludeDesktopElements, q.kCGNullWindowID) or []
        out = []
        for win in raw:
            layer = int(win.get(q.kCGWindowLayer, -1))
            owner_raw = str(win.get(q.kCGWindowOwnerName, ""))
            owner = owner_raw.casefold()
            # Wine promotes fullscreen game windows above normal level (observed
            # 21 on newer Yaagl/Wine, 26 on older builds). They keep their
            # CGWindowID; excluding them makes the game vanish from the list.
            if not self._candidate_layer(layer, owner):
                continue
            b = win.get(q.kCGWindowBounds, {})
            if b.get("Width", 0) < 100 or b.get("Height", 0) < 100:
                continue
            pid = int(win.get(q.kCGWindowOwnerPID, 0))
            visible = int(win[q.kCGWindowNumber]) in onscreen_ids
            active = visible and int(win[q.kCGWindowNumber]) == front_id
            rect = GameRect(math.floor(b.get("X", 0)), math.floor(b.get("Y", 0)), math.ceil(b["Width"]), math.ceil(b["Height"]))
            # CGWindowBounds is a window frame, not a client rect. Never pretend
            # to know Wine's titlebar height; an explicit crop can remove it.
            out.append(WindowState(str(win[q.kCGWindowNumber]), pid, str(win.get(q.kCGWindowName, "")),
                                   str(win.get(q.kCGWindowOwnerName, "")), rect, active, visible,
                                   coordinate_space="dip", rect_kind="window"))
        return out

    def permission(self):
        check = getattr(self.q, "CGPreflightScreenCaptureAccess", None)
        return not check or bool(check())

    def grab_window(self, state):
        """Capture only the selected CGWindow, excluding our overlay and peers.

        Same CoreGraphics backend family as mss; if the OS disables this API,
        report failure instead of silently capturing a different screen region.
        """
        import numpy as np
        if int(platform.mac_ver()[0].split('.')[0]) >= 14:
            from screenkit import ScreenKitClient
            if self.screenkit is None:
                self.screenkit = ScreenKitClient()
            pixels, frame = self.screenkit.grab(
                state.window_id,
                {'x': state.rect.x, 'y': state.rect.y, 'width': state.rect.w, 'height': state.rect.h},
                min_frame_interval_ms=self.capture_interval_ms,
            )
            # The helper may have observed a move/resize after the metadata
            # sample. Crop in the same global coordinate space or reject it.
            r = state.rect
            sx, sy = pixels.shape[1] / frame['width'], pixels.shape[0] / frame['height']
            left, top = (r.x-frame['x'])*sx, (r.y-frame['y'])*sy
            right, bottom = left+r.w*sx, top+r.h*sy
            if left < -2 or top < -2 or right > pixels.shape[1]+2 or bottom > pixels.shape[0]+2:
                raise RuntimeError('window_geometry_changed; retry')
            return pixels[max(0,round(top)):min(pixels.shape[0],round(bottom)), max(0,round(left)):min(pixels.shape[1],round(right))]
        q = self.q
        r = state.rect
        image = q.CGWindowListCreateImage(q.CGRectMake(r.x, r.y, r.w, r.h),
                                          q.kCGWindowListOptionIncludingWindow,
                                          int(state.window_id), q.kCGWindowImageBoundsIgnoreFraming)
        if image is None:
            raise RuntimeError("macOS window capture unavailable; 화면 기록 권한/OS 캡처 지원을 확인해야 합니다")
        width, height = q.CGImageGetWidth(image), q.CGImageGetHeight(image)
        stride = q.CGImageGetBytesPerRow(image)
        if q.CGImageGetBitsPerPixel(image) != 32:
            raise RuntimeError("unsupported CGWindow pixel format")
        raw = q.CGDataProviderCopyData(q.CGImageGetDataProvider(image))
        return np.frombuffer(raw, dtype=np.uint8).reshape(height, stride)[:, :width * 4].reshape(height, width, 4).copy()

    def close(self):
        if self.screenkit:
            self.screenkit.close()


class WindowsWindowProvider:
    # PrintWindow captures the selected HWND, so the detector can ignore the
    # overlay and unrelated windows that happen to sit on top of the game.
    isolated = True
    # Some GPU/driver stacks (and Wine) refuse PrintWindow. WindowCapture then
    # falls back to composited mss capture, where setContentProtection already
    # hides this app's overlay from desktop capture on Windows.
    allow_composited_fallback = True
    # HDR/capture metadata defaults (also usable on partially-initialized test doubles).
    hdr_active = False
    sdr_white_nits = 80.0
    last_capture_path = "gdi"
    last_capture_reason: str | None = None
    hdr_probe_ttl = 15.0
    _hdr_probe_at: float | None = None
    _hdr_probe_error: str | None = None
    fp16_source = None

    def __init__(self, *, fp16_source=None):
        import ctypes as c
        from ctypes import wintypes as w
        self.c, self.w = c, w
        self.u = c.WinDLL("user32", use_last_error=True)
        self.k = c.WinDLL("kernel32", use_last_error=True)
        self.g = c.WinDLL("gdi32", use_last_error=True)
        def bind(lib, name, args, result):
            fn = getattr(lib, name); fn.argtypes = args; fn.restype = result; return fn
        self.callback_type = c.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)
        bind(self.u, "EnumWindows", [self.callback_type, w.LPARAM], w.BOOL)
        bind(self.u, "GetWindowTextLengthW", [w.HWND], c.c_int)
        bind(self.u, "GetWindowTextW", [w.HWND, w.LPWSTR, c.c_int], c.c_int)
        bind(self.u, "GetWindowThreadProcessId", [w.HWND, c.POINTER(w.DWORD)], w.DWORD)
        bind(self.u, "GetClientRect", [w.HWND, c.POINTER(w.RECT)], w.BOOL)
        bind(self.u, "GetWindowRect", [w.HWND, c.POINTER(w.RECT)], w.BOOL)
        bind(self.u, "ClientToScreen", [w.HWND, c.POINTER(w.POINT)], w.BOOL)
        bind(self.u, "IsWindowVisible", [w.HWND], w.BOOL)
        bind(self.u, "IsIconic", [w.HWND], w.BOOL)
        bind(self.u, "GetForegroundWindow", [], w.HWND)
        bind(self.u, "GetDC", [w.HWND], w.HDC)
        bind(self.u, "ReleaseDC", [w.HWND, w.HDC], c.c_int)
        bind(self.u, "PrintWindow", [w.HWND, w.HDC, w.UINT], w.BOOL)
        bind(self.k, "OpenProcess", [w.DWORD, w.BOOL, w.DWORD], w.HANDLE)
        bind(self.k, "QueryFullProcessImageNameW", [w.HANDLE, w.DWORD, w.LPWSTR, c.POINTER(w.DWORD)], w.BOOL)
        bind(self.k, "CloseHandle", [w.HANDLE], w.BOOL)
        # Windows 10 1607+ has this export; some older Wine builds do not.
        # Keep the provider usable without per-monitor awareness rather than
        # failing before WindowCapture can fall back.
        self.dpi_context = bind(self.u, "SetThreadDpiAwarenessContext", [c.c_void_p], c.c_void_p) \
            if getattr(self.u, "SetThreadDpiAwarenessContext", None) else None
        bind(self.g, "CreateCompatibleDC", [w.HDC], w.HDC)
        bind(self.g, "SelectObject", [w.HDC, w.HGDIOBJ], w.HGDIOBJ)
        bind(self.g, "DeleteObject", [w.HGDIOBJ], w.BOOL)
        bind(self.g, "DeleteDC", [w.HDC], w.BOOL)
        if getattr(self.g, "GdiFlush", None) is not None:
            bind(self.g, "GdiFlush", [], w.BOOL)
        bind(self.g, "BitBlt",
             [w.HDC, c.c_int, c.c_int, c.c_int, c.c_int,
              w.HDC, c.c_int, c.c_int, w.DWORD], w.BOOL)

        class RGBQUAD(c.Structure):
            _fields_ = [("rgbBlue", c.c_ubyte), ("rgbGreen", c.c_ubyte),
                        ("rgbRed", c.c_ubyte), ("rgbReserved", c.c_ubyte)]

        class BITMAPINFOHEADER(c.Structure):
            _fields_ = [("biSize", w.DWORD), ("biWidth", w.LONG), ("biHeight", w.LONG),
                        ("biPlanes", w.WORD), ("biBitCount", w.WORD), ("biCompression", w.DWORD),
                        ("biSizeImage", w.DWORD), ("biXPelsPerMeter", w.LONG), ("biYPelsPerMeter", w.LONG),
                        ("biClrUsed", w.DWORD), ("biClrImportant", w.DWORD)]

        class BITMAPINFO(c.Structure):
            _fields_ = [("bmiHeader", BITMAPINFOHEADER), ("bmiColors", RGBQUAD * 1)]

        bind(self.g, "CreateDIBSection",
             [w.HDC, c.POINTER(BITMAPINFO), w.UINT, c.POINTER(c.c_void_p), w.HANDLE, w.DWORD], w.HBITMAP)
        self.BITMAPINFO, self.BITMAPINFOHEADER = BITMAPINFO, BITMAPINFOHEADER
        # Reusable top-down 32bpp DIB sections + compatible memory DCs, max 4 LRU slots.
        self._dib_pool = _DibPool(self._create_dib_slot, self._destroy_dib_slot, DIB_POOL_SLOTS)
        self.fp16_source = fp16_source
        self.hdr_active = False
        self.sdr_white_nits = 80.0
        self.last_capture_path = "gdi"
        self.last_capture_reason = None
        self._hdr_probe_at = None
        self._hdr_probe_error = None
        self._last_bitblt_error: str | None = None

    def _create_dib_slot(self, key, ref_hdc):
        c, g = self.c, self.g
        width, height = int(key[0]), int(key[1])
        bmi = self.BITMAPINFO()
        bmi.bmiHeader.biSize = c.sizeof(self.BITMAPINFOHEADER)
        bmi.bmiHeader.biWidth = width
        bmi.bmiHeader.biHeight = -height  # top-down rows for numpy
        bmi.bmiHeader.biPlanes = 1
        bmi.bmiHeader.biBitCount = 32
        bmi.bmiHeader.biCompression = 0  # BI_RGB
        bits = c.c_void_p()
        mem = bmp = old = None
        try:
            mem = g.CreateCompatibleDC(ref_hdc)
            if not mem:
                raise RuntimeError("create_dc_failed")
            bmp = g.CreateDIBSection(mem, c.byref(bmi), 0, c.byref(bits), None, 0)
            bits_addr = getattr(bits, "value", bits)
            if not bmp or not bits_addr:
                raise RuntimeError("create_dib_failed")
            old = g.SelectObject(mem, bmp)
            if not old:
                raise RuntimeError("select_bitmap_failed")
        except Exception:
            if bmp:
                g.DeleteObject(bmp)
            if mem:
                g.DeleteDC(mem)
            raise
        return {"mem": mem, "bmp": bmp, "old": old, "bits": bits,
                "width": width, "height": height}

    def _destroy_dib_slot(self, slot):
        if not slot:
            return
        g = self.g
        mem, bmp, old = slot.get("mem"), slot.get("bmp"), slot.get("old")
        # Deselect before deleting the DIB section, then release the memory DC.
        if old and mem:
            try:
                g.SelectObject(mem, old)
            except Exception:
                pass
        if bmp:
            try:
                g.DeleteObject(bmp)
            except Exception:
                pass
        if mem:
            try:
                g.DeleteDC(mem)
            except Exception:
                pass
        slot.update(mem=None, bmp=None, old=None, bits=None)

    def close(self):
        pool = getattr(self, "_dib_pool", None)
        if pool is not None:
            pool.close()
        source = getattr(self, "fp16_source", None)
        close_fn = getattr(source, "close", None) if source is not None else None
        if callable(close_fn):
            try:
                close_fn()
            except Exception:
                pass

    def set_fp16_source(self, source):
        """Install (or clear) an optional scRGB RGBA16F frame source."""
        self.fp16_source = source

    def _probe_hdr_display(self):
        return _query_displayconfig_hdr()

    def refresh_hdr_state(self, *, force: bool = False):
        """Best-effort TTL-cached Windows HDR/SDR white-level probe.

        Any failure (unsupported OS, Wine, DisplayConfig error) falls back to
        SDR defaults (hdr_active=False, 80 nits) without raising.
        """
        now = time.monotonic()
        last = getattr(self, "_hdr_probe_at", None)
        ttl = float(getattr(self, "hdr_probe_ttl", 15.0) or 0.0)
        if not force and last is not None and now - last < ttl:
            return
        self._hdr_probe_at = now
        try:
            result = self._probe_hdr_display()
            if isinstance(result, dict):
                active = bool(result.get("hdr_active", result.get("active", False)))
                nits = result.get("sdr_white_nits", result.get("sdr_white_level_nits", 80.0))
            else:
                active, nits = result
            try:
                import hdr as hdr_module
                nits = hdr_module.sanitize_sdr_white_nits(nits)
            except Exception:
                try:
                    nits = float(nits)
                except (TypeError, ValueError):
                    nits = 80.0
                if not math.isfinite(nits) or nits <= 0:
                    nits = 80.0
                nits = min(1000.0, max(80.0, nits))
            self.hdr_active = bool(active)
            self.sdr_white_nits = float(nits)
            self._hdr_probe_error = None
        except Exception as exc:
            self.hdr_active = False
            self.sdr_white_nits = 80.0
            self._hdr_probe_error = f"{type(exc).__name__}: {exc}"

    def ingest_fp16_frame(self, frame, roi=None, *, width=None, height=None,
                          row_pitch=None):
        """Tonemap a provider-grabbed scRGB RGBA16F frame or byte packet.

        ``frame`` may be a float ``(H, W, 4)`` numpy array, a dict packet with
        data/width/height/row_pitch, or raw little-endian RGBA16F bytes (with
        width/height passed explicitly).  When ``roi`` is supplied and the frame
        is larger than the ROI, only the ROI sub-rectangle is cropped/tonemapped.
        Returns a contiguous BGR uint8 array.
        """
        import numpy as np
        import hdr as hdr_module
        if isinstance(frame, dict):
            width = frame.get("width", frame.get("w", width))
            height = frame.get("height", frame.get("h", height))
            row_pitch = frame.get(
                "row_pitch", frame.get("pitch", frame.get("stride", row_pitch)))
            frame = frame.get("data", frame.get(
                "rgba16f", frame.get("bytes", frame.get("buffer", frame.get("frame")))))
            if frame is None:
                raise ValueError("fp16 packet has no data")
        sdr = getattr(self, "sdr_white_nits", 80.0)
        if isinstance(frame, np.ndarray) and frame.dtype.kind == "f":
            arr = frame
            if arr.ndim != 3 or arr.shape[2] < 3:
                raise ValueError(f"invalid fp16 frame shape {arr.shape}")
            if roi is not None and arr.shape[:2] != (roi["height"], roi["width"]):
                y0, x0 = roi["y"], roi["x"]
                if arr.shape[0] < y0 + roi["height"] or arr.shape[1] < x0 + roi["width"]:
                    raise ValueError("fp16 full frame smaller than requested ROI")
                arr = arr[y0:y0 + roi["height"], x0:x0 + roi["width"]]
            return np.ascontiguousarray(hdr_module.tonemap_rgba16f_to_bgr(
                np.ascontiguousarray(arr[..., :4]), sdr_white_nits=sdr))
        if width is None or height is None:
            raise ValueError("fp16 bytes require width and height")
        width_i, height_i = int(width), int(height)
        data = frame
        if roi is not None and (width_i, height_i) != (roi["width"], roi["height"]):
            y0, x0 = roi["y"], roi["x"]
            if y0 + roi["height"] > height_i or x0 + roi["width"] > width_i:
                raise ValueError("fp16 byte frame smaller than requested ROI")
            pitch_i = int(row_pitch) if row_pitch is not None else width_i * 8
            if pitch_i < width_i * 8:
                raise ValueError("invalid fp16 row pitch")
            raw = bytes(data) if not isinstance(
                data, (bytes, bytearray, memoryview)) else data
            parts = []
            for yy in range(y0, y0 + roi["height"]):
                start = yy * pitch_i + x0 * 8
                parts.append(bytes(raw[start:start + roi["width"] * 8]))
            data = b"".join(parts)
            width_i, height_i = roi["width"], roi["height"]
            row_pitch = width_i * 8
        return np.ascontiguousarray(hdr_module.tonemap_rgba16f_to_bgr(
            data, width=width_i, height=height_i, row_pitch=row_pitch,
            sdr_white_nits=sdr))

    def _capture_via_fp16(self, state, roi):
        """Try the optional FP16 source; return BGR uint8 ROI/full frame or None.

        The source is called as ``source(state, roi_dict_or_none)`` (or with only
        ``state`` if its signature accepts one argument).  It may return an
        ``(H, W, 4)`` float numpy frame or a dict/bytes packet with raw
        little-endian RGBA16F data (``data``/``bytes``, ``width``, ``height``,
        optional ``row_pitch``/``pitch``).  If a full-frame result is returned
        for an ROI request only the ROI is cropped and tonemapped.
        """
        source = getattr(self, "fp16_source", None)
        if source is None:
            self.last_capture_reason = "fp16_source_unavailable"
            return None
        import numpy as np
        try:
            if hasattr(source, "grab_rgba16f"):
                fn = source.grab_rgba16f
            elif hasattr(source, "grab"):
                fn = source.grab
            elif callable(source):
                fn = source
            else:
                raise TypeError("fp16 source is not callable")
            roi_arg = dict(roi) if roi is not None else None
            try:
                sig = inspect.signature(fn)
            except (TypeError, ValueError):
                sig = None
            if sig is None:
                result = fn(state, roi_arg)
            else:
                params = list(sig.parameters.values())
                positional = [p for p in params if p.kind in (
                    inspect.Parameter.POSITIONAL_ONLY, inspect.Parameter.POSITIONAL_OR_KEYWORD)]
                has_varargs = any(p.kind == inspect.Parameter.VAR_POSITIONAL for p in params)
                if len(positional) >= 2 or has_varargs:
                    result = fn(state, roi_arg)
                elif any(p.name == "roi" and p.kind == inspect.Parameter.KEYWORD_ONLY
                         for p in params):
                    result = fn(state, roi=roi_arg)
                else:
                    result = fn(state)
            if result is None:
                raise RuntimeError("fp16_source_empty")

            ingest_width = ingest_height = ingest_pitch = None
            if roi is not None and isinstance(result, (bytes, bytearray, memoryview)):
                ingest_width, ingest_height = roi["width"], roi["height"]
                ingest_pitch = ingest_width * 8
            shot = self.ingest_fp16_frame(
                result, roi, width=ingest_width, height=ingest_height,
                row_pitch=ingest_pitch)

            expected = ((roi["height"], roi["width"]) if roi is not None
                        else (int(state.rect.h), int(state.rect.w)))
            if shot.ndim != 3 or shot.shape[2] < 3 or tuple(shot.shape[:2]) != expected:
                raise ValueError(
                    f"fp16 tonemap shape {shot.shape[:2]} != expected {expected}")
            if not shot[::16, ::16, :3].any():
                raise RuntimeError("fp16_blank")
            self.last_capture_reason = None
            return np.ascontiguousarray(shot)
        except Exception as exc:
            self.last_capture_reason = f"fp16_fallback: {type(exc).__name__}: {exc}"
            return None

    def _read_dib_slot(self, slot, width, height):
        import numpy as np
        c = self.c
        frame = np.frombuffer(c.string_at(slot["bits"], width * height * 4), np.uint8)
        return frame.reshape(height, width, 4)

    def _grab_region_bitblt(self, hwnd, roi):
        """Plain SRCCOPY BitBlt of a client ROI into a pooled DIB; None on failure."""
        import numpy as np
        u, g = self.u, self.g
        cw, ch = int(roi["width"]), int(roi["height"])
        x0, y0 = int(roi["x"]), int(roi["y"])
        hdc = None
        try:
            hdc = u.GetDC(hwnd)
            if not hdc:
                self._last_bitblt_error = "get_dc_failed"
                return None
            slot = self._dib_pool.acquire((cw, ch), hdc)
            ok = g.BitBlt(slot["mem"], 0, 0, cw, ch, hdc, x0, y0, BITBLT_SRCCOPY)
            if not ok:
                self._last_bitblt_error = "bitblt_failed"
                return None
            flush = getattr(g, "GdiFlush", None)
            if callable(flush):
                flush()
            frame = self._read_dib_slot(slot, cw, ch)
            if not frame[::16, ::16, :3].any():
                self._last_bitblt_error = "bitblt_blank"
                return None
            return np.ascontiguousarray(frame)
        except Exception as exc:
            self._last_bitblt_error = f"{type(exc).__name__}: {exc}"
            return None
        finally:
            if hdc:
                u.ReleaseDC(hwnd, hdc)

    def _grab_full_gdi(self, hwnd, cw, ch, origin=None):
        """PrintWindow full-window capture using a pooled DIB section + DC."""
        import numpy as np
        c, w, u, g = self.c, self.w, self.u, self.g
        win = w.RECT()
        if not u.GetWindowRect(hwnd, c.byref(win)):
            raise RuntimeError("window_rect_failed")
        ww, wh = win.right - win.left, win.bottom - win.top
        if origin is None:
            point = w.POINT(0, 0)
            if not u.ClientToScreen(hwnd, c.byref(point)):
                raise RuntimeError("client_rect_failed")
            origin = (point.x, point.y)
        ox, oy = origin[0] - win.left, origin[1] - win.top
        if ww <= 0 or wh <= 0 or ww * wh > 64_000_000 or ox < 0 or oy < 0 or ox + cw > ww or oy + ch > wh:
            ww, wh, ox, oy = cw, ch, 0, 0
        hdc = None
        try:
            hdc = u.GetDC(hwnd)
            if not hdc:
                raise RuntimeError("get_dc_failed")
            slot = self._dib_pool.acquire((ww, wh), hdc)
            # 0x2 = PW_RENDERFULLCONTENT, 0x3 = that + PW_CLIENTONLY.
            client_only = False
            if not u.PrintWindow(hwnd, slot["mem"], 0x2):
                if not u.PrintWindow(hwnd, slot["mem"], 0x3):
                    raise RuntimeError("print_window_failed")
                client_only = True
            flush = getattr(g, "GdiFlush", None)
            if callable(flush):
                flush()
            frame = self._read_dib_slot(slot, ww, wh)
            if not frame[::16, ::16, :3].any():
                raise RuntimeError("print_window_blank")
            cropped = frame[:ch, :cw] if client_only else frame[oy:oy + ch, ox:ox + cw]
            if cropped.shape[0] != ch or cropped.shape[1] != cw:
                raise RuntimeError("print_window_crop_failed")
            return np.ascontiguousarray(cropped)
        finally:
            if hdc:
                u.ReleaseDC(hwnd, hdc)

    def windows(self):
        c, w, u = self.c, self.w, self.u
        old_dpi = self.dpi_context(c.c_void_p(-4)) if self.dpi_context else None  # PER_MONITOR_AWARE_V2
        try:
            foreground = u.GetForegroundWindow()
            result = []
            @self.callback_type
            def visit(hwnd, _):
                n = u.GetWindowTextLengthW(hwnd)
                if n <= 0:
                    return True
                title = c.create_unicode_buffer(n + 1)
                u.GetWindowTextW(hwnd, title, n + 1)
                pid = w.DWORD(); u.GetWindowThreadProcessId(hwnd, c.byref(pid))
                process_name = ""
                handle = self.k.OpenProcess(0x1000, False, pid.value)
                if handle:
                    try:
                        size = w.DWORD(32768); buf = c.create_unicode_buffer(size.value)
                        if self.k.QueryFullProcessImageNameW(handle, 0, buf, c.byref(size)):
                            process_name = buf.value.rsplit("\\", 1)[-1]
                    finally:
                        self.k.CloseHandle(handle)
                client, origin = w.RECT(), w.POINT(0, 0)
                ok = u.GetClientRect(hwnd, c.byref(client)) and u.ClientToScreen(hwnd, c.byref(origin))
                rect = GameRect(origin.x, origin.y, max(0, client.right - client.left), max(0, client.bottom - client.top))
                result.append(WindowState(str(int(hwnd)), int(pid.value), title.value, process_name, rect,
                                          hwnd == foreground, bool(u.IsWindowVisible(hwnd)), bool(u.IsIconic(hwnd)),
                                          coordinate_space="physical", reason=None if ok else "client_rect_failed"))
                return True
            if not u.EnumWindows(visit, 0):
                raise OSError(c.get_last_error(), "EnumWindows failed")
            return result
        finally:
            if old_dpi and self.dpi_context:
                self.dpi_context(old_dpi)

    def grab_window(self, state, roi=None):
        """Capture only the selected HWND, full client or a client-pixel ROI.

        HDR/display state is probed best-effort with a TTL cache.  If an optional
        scRGB RGBA16F ``fp16_source`` is installed it is tried first and only the
        requested ROI is tonemapped to BGR; any failure/absence falls back to GDI
        and records ``last_capture_reason``.

        For GDI ROI capture, plain BitBlt(SRCCOPY) copies the client ROI into a
        pooled top-down 32bpp DIB; a failed/blank/out-of-bounds BitBlt falls back
        to the PrintWindow(PW_RENDERFULLCONTENT) full capture plus crop.  Full
        capture preserves the client-only retry and geometry checks.
        """
        import numpy as np
        self.refresh_hdr_state()
        c, w, u, g = self.c, self.w, self.u, self.g
        hwnd = w.HWND(int(state.window_id))
        old_dpi = self.dpi_context(c.c_void_p(-4)) if self.dpi_context else None
        try:
            client, origin = w.RECT(), w.POINT(0, 0)
            if not (u.GetClientRect(hwnd, c.byref(client)) and u.ClientToScreen(hwnd, c.byref(origin))):
                raise RuntimeError("client_rect_failed")
            cw, ch = client.right - client.left, client.bottom - client.top
            if cw <= 0 or ch <= 0:
                raise RuntimeError("empty_client_rect")
            # refresh() sampled this provider just before capture. A move/resize
            # in between must be retried so scale metadata stays consistent.
            if abs(cw - state.rect.w) > 2 or abs(ch - state.rect.h) > 2:
                raise RuntimeError("window_geometry_changed; retry")
            normalized_roi = normalize_roi(roi, cw, ch) if roi is not None else None

            fp16_shot = self._capture_via_fp16(state, normalized_roi)
            if fp16_shot is not None:
                self.last_capture_path = "fp16_roi" if normalized_roi is not None else "fp16"
                return fp16_shot

            if normalized_roi is not None:
                shot = self._grab_region_bitblt(hwnd, normalized_roi)
                if shot is not None:
                    self.last_capture_path = "bitblt_roi"
                    return shot
                prefix = f"{self.last_capture_reason}; " if self.last_capture_reason else ""
                self.last_capture_reason = (
                    f"{prefix}bitblt_fallback: {self._last_bitblt_error or 'failed'}")
                full = self._grab_full_gdi(hwnd, cw, ch, origin=(origin.x, origin.y))
                y0, x0 = normalized_roi["y"], normalized_roi["x"]
                rh, rw = normalized_roi["height"], normalized_roi["width"]
                cropped = full[y0:y0 + rh, x0:x0 + rw]
                if cropped.shape[0] != rh or cropped.shape[1] != rw:
                    raise RuntimeError("print_window_crop_failed")
                self.last_capture_path = "printwindow_crop"
                return np.ascontiguousarray(cropped)

            shot = self._grab_full_gdi(hwnd, cw, ch, origin=(origin.x, origin.y))
            self.last_capture_path = "printwindow"
            return shot
        finally:
            if old_dpi and self.dpi_context:
                self.dpi_context(old_dpi)

    def grab_region(self, state, roi):
        """Explicit ROI entry point; roi is in client physical pixels."""
        return self.grab_window(state, roi=roi)

    def permission(self):
        return True


class WindowCapture:
    def __init__(self, window_hint="Genshin", *, provider=None, grabber_factory: Callable | None = None,
                 screen_grabber_factory: Callable | None = None):
        self.window_hint = window_hint
        self.pid: int | None = None
        self.window_id: str | None = None
        self.title = ""
        self.rect: GameRect | None = None
        self.state: WindowState | None = None
        self._provider = provider
        self._grabber_factory = grabber_factory
        self._screen_grabber_factory = screen_grabber_factory
        self.mss_instance = None
        self.last_isolated_error: str | None = None
        # PrintWindow refusal is usually persistent for a given window/driver.
        # After a few failures, skip the isolated attempt briefly so the app
        # does not pay two captures per frame while a game is running.
        self._isolated_failures = 0
        self._isolated_retry_at = 0.0
        self.insets = [0, 0, 0, 0]  # left, top, right, bottom in provider units
        self.capture_interval_ms: float | None = None

    def set_capture_interval_ms(self, interval_ms):
        """가장 빠른 인식 경로의 캡처 주기를 provider에 전달한다."""
        try:
            value = float(interval_ms)
        except (TypeError, ValueError):
            value = None
        self.capture_interval_ms = value if value is not None and math.isfinite(value) and value > 0 else None
        if self._provider is not None:
            setter = getattr(self._provider, "set_capture_interval_ms", None)
            if callable(setter):
                setter(self.capture_interval_ms)

    @property
    def provider(self):
        if self._provider is None:
            kind = platform.system()
            if kind == "Darwin": self._provider = MacWindowProvider()
            elif kind == "Windows": self._provider = WindowsWindowProvider()
            else: raise RuntimeError(f"지원하지 않는 캡처 OS: {kind}")
            setter = getattr(self._provider, "set_capture_interval_ms", None)
            if callable(setter) and self.capture_interval_ms is not None:
                setter(self.capture_interval_ms)
        return self._provider

    def list_windows(self):
        return [s.listing() for s in self.provider.windows() if looks_like_game(s.title, s.process_name)
                and (s.title.strip() or (s.rect.w >= 640 and s.rect.h >= 360))]

    def connect(self, pid: int | None, hint: str = "", window_id: str | None = None):
        # Never silently choose a different window when a selected ID disappears.
        candidates = self.provider.windows()
        if window_id is not None:
            candidates = [s for s in candidates if s.window_id == str(window_id) and (pid is None or s.pid == pid)]
        else:
            candidates = [s for s in candidates if (pid is None or s.pid == pid) and
                          (not hint or hint.casefold() in s.title.casefold()) and
                          (pid is not None or looks_like_game(s.title, s.process_name))]
        if len(candidates) != 1:
            self.window_id = self.pid = self.state = None
            return "게임 창을 선택해야 합니다 (같은 프로세스의 창이 여러 개면 window_id가 필요합니다)" if candidates else "선택한 게임 창을 찾을 수 없습니다"
        s = candidates[0]
        self.window_id, self.pid, self.title = s.window_id, s.pid, s.title
        self.state = s; self.rect = s.rect
        return None

    def refresh(self):
        found = next((s for s in self.provider.windows() if s.window_id == self.window_id and s.pid == self.pid), None)
        if found is None:
            s = self.state or WindowState(self.window_id or "", self.pid or 0, self.title, "", GameRect(0, 0, 0, 0), False)
            found = replace(s, active=False, visible=False, reason="window_lost")
        l, t, r, b = self.insets
        raw = found.rect
        rect = replace(raw, x=raw.x + l, y=raw.y + t, w=max(0, raw.w - l - r), h=max(0, raw.h - t - b))
        self.state = replace(found, rect=rect, rect_kind="cropped" if any(self.insets) else found.rect_kind)
        self.rect, self.title = rect, found.title
        return self.state

    def gamewindows_message(self):
        return {"v": 2, "type": "engine.game_windows", "seq": 0, "windows": self.list_windows()}

    @staticmethod
    def _crop_roi_from_full(shot, frame_rect, roi):
        """Crop an ROI from a full-frame shot mapped to frame_rect."""
        import numpy as np
        h, w = shot.shape[:2]
        if h <= 0 or w <= 0:
            raise RuntimeError("empty capture")
        sx = float(w) / max(1, int(frame_rect.w))
        sy = float(h) / max(1, int(frame_rect.h))
        x0 = max(0, min(w, int(round(roi["x"] * sx))))
        y0 = max(0, min(h, int(round(roi["y"] * sy))))
        x1 = max(0, min(w, int(round((roi["x"] + roi["width"]) * sx))))
        y1 = max(0, min(h, int(round((roi["y"] + roi["height"]) * sy))))
        if x1 <= x0 or y1 <= y0:
            raise RuntimeError("roi_crop_empty")
        return np.ascontiguousarray(shot[y0:y1, x0:x1])

    @staticmethod
    def _provider_roi_support(provider):
        region = getattr(provider, "grab_region", None)
        if callable(region):
            return "region", region
        grab = getattr(provider, "grab_window", None)
        if callable(grab):
            try:
                sig = inspect.signature(grab)
            except (TypeError, ValueError):
                sig = None
            if sig is not None:
                params = sig.parameters
                if "roi" in params or any(
                        p.kind == inspect.Parameter.VAR_KEYWORD for p in params.values()):
                    return "window_kw", grab
        return None, None

    def _isolated_roi_grab(self, state, roi):
        """Request an ROI from the isolated provider, cropping a full result if needed."""
        import numpy as np
        provider = self.provider
        kind, fn = self._provider_roi_support(provider)
        if kind == "region":
            return np.asarray(fn(state, dict(roi)))
        if kind == "window_kw":
            return np.asarray(fn(state, roi=dict(roi)))
        grab = getattr(provider, "grab_window", None)
        if not callable(grab):
            raise RuntimeError("grab_region_unavailable")
        return self._crop_roi_from_full(np.asarray(grab(state)), state.rect, roi)

    def capture(self, roi=None):
        if os.environ.get("GENSHIN_OVERLAY_GUARD_NOCAPTURE") == "1":
            raise RuntimeError("fixture 가드: 실제 캡처 금지")
        s = self.refresh()
        if not s.ok:
            self.close()  # stop continuous capture immediately on inactivity/loss
            raise CaptureUnavailable(s)
        if not self.provider.permission():
            self.close()
            self.state = replace(s, reason="screen_recording_permission_required")
            raise CaptureUnavailable(self.state)
        r = s.rect
        # ROI is in provider/window client pixel space and clipped to the client
        # rect.  Returned rect/state describe the captured ROI sub-rectangle;
        # scale_x/scale_y map that ROI back to the returned pixels.
        roi_norm = normalize_roi(roi, r.w, r.h) if roi is not None else None
        provider = self.provider
        has_isolated_grab = callable(getattr(provider, "grab_window", None))
        if roi_norm is not None and callable(getattr(provider, "grab_region", None)):
            has_isolated_grab = True
        isolate = has_isolated_grab and self._grabber_factory is None
        cooldown = isolate and time.monotonic() < self._isolated_retry_at
        if cooldown:
            isolate = False
        import numpy as np
        try:
            shot = None
            isolated_error = None
            if isolate:
                try:
                    if roi_norm is None:
                        shot = np.asarray(provider.grab_window(s))
                    else:
                        shot = self._isolated_roi_grab(s, roi_norm)
                except Exception as e:
                    # PrintWindow can be refused by the GPU/driver stack or Wine.
                    # Fall back to composited screen capture only when the provider
                    # opts in; Windows' setContentProtection keeps our overlay out
                    # of that capture. Otherwise fail instead of grabbing blindly.
                    if not getattr(provider, "allow_composited_fallback", False):
                        raise
                    isolated_error = f"{type(e).__name__}: {e}"
                    self._isolated_failures += 1
                    if self._isolated_failures >= 3:
                        self._isolated_retry_at = time.monotonic() + 30
            elif cooldown:
                isolated_error = "isolated capture cooldown"
            if shot is not None:
                self._isolated_failures = 0
                self._isolated_retry_at = 0.0
            self.last_isolated_error = isolated_error
            if shot is None:
                if self.mss_instance is None:
                    if self._screen_grabber_factory:
                        self.mss_instance = self._screen_grabber_factory()
                    elif self._grabber_factory:
                        self.mss_instance = self._grabber_factory()
                    else:
                        import mss
                        self.mss_instance = mss.MSS()
                if roi_norm is None:
                    screen_rect = {"left": r.x, "top": r.y, "width": r.w, "height": r.h}
                else:
                    screen_rect = {"left": r.x + roi_norm["x"], "top": r.y + roi_norm["y"],
                                   "width": roi_norm["width"], "height": roi_norm["height"]}
                shot = np.asarray(self.mss_instance.grab(screen_rect))
            if shot.ndim != 3 or shot.shape[2] < 3 or shot.shape[0] == 0 or shot.shape[1] == 0:
                raise RuntimeError("empty capture")
        except Exception as e:
            self.close()
            self.state = replace(s, reason=f"capture_failed: {type(e).__name__}: {e}")
            raise CaptureUnavailable(self.state) from e
        # mss returns BGRA. OpenCV pipeline uses BGR everywhere, no RGB reversal.
        if roi_norm is None:
            rect = replace(r, scale_x=shot.shape[1] / r.w, scale_y=shot.shape[0] / r.h)
        else:
            base = replace(r, x=r.x + roi_norm["x"], y=r.y + roi_norm["y"],
                           w=roi_norm["width"], h=roi_norm["height"])
            rect = replace(base, scale_x=shot.shape[1] / roi_norm["width"],
                           scale_y=shot.shape[0] / roi_norm["height"])
        self.state = replace(s, rect=rect); self.rect = rect
        return np.ascontiguousarray(shot[:, :, :3]), rect

    def close(self):
        if self.mss_instance is not None:
            self.mss_instance.close()
            self.mss_instance = None
        if self._provider is not None and hasattr(self._provider, 'close'):
            self._provider.close()
