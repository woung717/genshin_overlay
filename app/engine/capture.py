"""Window metadata and capture adapters. Importing this module never reads the screen.

macOS uses Quartz desktop points; Windows uses physical screen pixels. The wire
message declares that space so Electron, not a guessed global DPI, maps to DIP.
Pixel capture is lazy, explicit, and limited to a visible foreground selection.
"""
from __future__ import annotations

import math
import os
import platform
import time
from dataclasses import dataclass, replace
from typing import Callable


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

    def windows(self):
        q = self.q
        onscreen = q.CGWindowListCopyWindowInfo(q.kCGWindowListOptionOnScreenOnly | q.kCGWindowListExcludeDesktopElements, q.kCGNullWindowID) or []
        onscreen_ids = {int(w[q.kCGWindowNumber]) for w in onscreen}
        front = next((w for w in onscreen if int(w.get(q.kCGWindowLayer, -1)) in (0, 26)
                      and w.get(q.kCGWindowBounds, {}).get("Width", 0) >= 100
                      and w.get(q.kCGWindowBounds, {}).get("Height", 0) >= 100), None)
        front_id = int(front[q.kCGWindowNumber]) if front else None
        # All-spaces enumeration has a different order from the current desktop.
        # Keep inactive choices from it, but use the onscreen snapshot for focus.
        raw = q.CGWindowListCopyWindowInfo(q.kCGWindowListOptionAll | q.kCGWindowListExcludeDesktopElements, q.kCGNullWindowID) or []
        out = []
        for win in raw:
            layer = int(win.get(q.kCGWindowLayer, -1))
            owner = str(win.get(q.kCGWindowOwnerName, "")).casefold()
            # Wine promotes fullscreen game windows to CG level 26. They keep
            # their CGWindowID; excluding them makes an active game look lost.
            wine_fullscreen = layer == 26 and (owner == "wine" or owner.startswith("wine64"))
            if layer != 0 and not wine_fullscreen:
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
            pixels, frame = self.screenkit.grab(state.window_id, {'x':state.rect.x,'y':state.rect.y,'width':state.rect.w,'height':state.rect.h})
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
            raise RuntimeError("macOS window capture unavailable; 화면 기록 권한/OS 캡처 지원을 확인하세요")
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

    def __init__(self):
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

    def grab_window(self, state):
        """Capture only the selected HWND, not the composited desktop.

        PrintWindow(PW_RENDERFULLCONTENT) is the only GDI path that sees DWM /
        DirectComposition windows when another window covers them. Layered or
        DPI-virtualized windows may not expose a usable non-client frame, so the
        client-only flag is retried. WindowCapture falls back to mss when this
        raises and the provider opts into composited fallback.
        """
        import numpy as np
        c, w, u, g = self.c, self.w, self.u, self.g
        hwnd = w.HWND(int(state.window_id))
        old_dpi = self.dpi_context(c.c_void_p(-4)) if self.dpi_context else None
        hdc = mem = bmp = old = None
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
            win = w.RECT()
            if not u.GetWindowRect(hwnd, c.byref(win)):
                raise RuntimeError("window_rect_failed")
            ww, wh = win.right - win.left, win.bottom - win.top
            ox, oy = origin.x - win.left, origin.y - win.top
            if ww <= 0 or wh <= 0 or ww * wh > 64_000_000 or ox < 0 or oy < 0 or ox + cw > ww or oy + ch > wh:
                # No usable frame offset: ask PrintWindow for the client only.
                ww, wh, ox, oy = cw, ch, 0, 0
            bmi = self.BITMAPINFO()
            bmi.bmiHeader.biSize = c.sizeof(self.BITMAPINFOHEADER)
            bmi.bmiHeader.biWidth = ww
            bmi.bmiHeader.biHeight = -wh  # top-down rows for numpy
            bmi.bmiHeader.biPlanes = 1
            bmi.bmiHeader.biBitCount = 32
            bmi.bmiHeader.biCompression = 0  # BI_RGB
            bits = c.c_void_p()
            hdc = u.GetDC(hwnd)
            if not hdc:
                raise RuntimeError("get_dc_failed")
            mem = g.CreateCompatibleDC(hdc)
            if not mem:
                raise RuntimeError("create_dc_failed")
            bmp = g.CreateDIBSection(mem, c.byref(bmi), 0, c.byref(bits), None, 0)
            if not bmp or not bits:
                raise RuntimeError("create_dib_failed")
            old = g.SelectObject(mem, bmp)
            # 0x2 = PW_RENDERFULLCONTENT, 0x3 = that + PW_CLIENTONLY.
            # Client-only paints the client at the DIB origin, so the crop
            # offset must switch to (0,0) when that retry succeeds.
            client_only = False
            if not u.PrintWindow(hwnd, mem, 0x2):
                if not u.PrintWindow(hwnd, mem, 0x3):
                    raise RuntimeError("print_window_failed")
                client_only = True
            frame = np.frombuffer(c.string_at(bits, ww * wh * 4), np.uint8).reshape(wh, ww, 4)
            # A fully black DIB usually means the driver refused the capture.
            # Sample instead of scanning 4K frames every tick.
            if not frame[::16, ::16, :3].any():
                raise RuntimeError("print_window_blank")
            cropped = frame[:ch, :cw] if client_only else frame[oy:oy + ch, ox:ox + cw]
            if cropped.shape[0] != ch or cropped.shape[1] != cw:
                raise RuntimeError("print_window_crop_failed")
            return np.ascontiguousarray(cropped)
        finally:
            if old:
                g.SelectObject(mem, old)
            if bmp:
                g.DeleteObject(bmp)
            if mem:
                g.DeleteDC(mem)
            if hdc:
                u.ReleaseDC(hwnd, hdc)
            if old_dpi and self.dpi_context:
                self.dpi_context(old_dpi)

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

    @property
    def provider(self):
        if self._provider is None:
            kind = platform.system()
            if kind == "Darwin": self._provider = MacWindowProvider()
            elif kind == "Windows": self._provider = WindowsWindowProvider()
            else: raise RuntimeError(f"지원하지 않는 캡처 OS: {kind}")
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
            return "게임 창을 선택하세요 (같은 프로세스의 창이 여러 개면 window_id가 필요합니다)" if candidates else "선택한 게임 창을 찾을 수 없습니다"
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

    def capture(self):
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
        isolated_grab = getattr(self.provider, "grab_window", None) if self._grabber_factory is None else None
        cooldown = isolated_grab is not None and time.monotonic() < self._isolated_retry_at
        if cooldown:
            isolated_grab = None
        import numpy as np
        r = s.rect
        try:
            shot = None
            isolated_error = None
            if isolated_grab is not None:
                try:
                    shot = np.asarray(isolated_grab(s))
                except Exception as e:
                    # PrintWindow can be refused by the GPU/driver stack or Wine.
                    # Fall back to composited screen capture only when the provider
                    # opts in; Windows' setContentProtection keeps our overlay out
                    # of that capture. Otherwise fail instead of grabbing blindly.
                    if not getattr(self.provider, "allow_composited_fallback", False):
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
                shot = np.asarray(self.mss_instance.grab({"left": r.x, "top": r.y, "width": r.w, "height": r.h}))
            if shot.ndim != 3 or shot.shape[2] < 3 or shot.shape[0] == 0 or shot.shape[1] == 0:
                raise RuntimeError("empty capture")
        except Exception as e:
            self.close()
            self.state = replace(s, reason=f"capture_failed: {type(e).__name__}: {e}")
            raise CaptureUnavailable(self.state) from e
        # mss returns BGRA. OpenCV pipeline uses BGR everywhere, no RGB reversal.
        rect = replace(r, scale_x=shot.shape[1] / r.w, scale_y=shot.shape[0] / r.h)
        self.state = replace(s, rect=rect); self.rect = rect
        return np.ascontiguousarray(shot[:, :, :3]), rect

    def close(self):
        if self.mss_instance is not None:
            self.mss_instance.close()
            self.mss_instance = None
        if self._provider is not None and hasattr(self._provider, 'close'):
            self._provider.close()
