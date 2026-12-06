"""Map UI evidence, separately from map localization. All images are BGR.

UI anchors must occur in their expected screen regions. A close glyph alone is
not sufficient: it also appears in menus. Overlay exclusions apply to candidate
rectangles, not just a returned description of a mask.
"""
from __future__ import annotations

import cv2
import numpy as np


def make_mask(shape, exclusions=()):
    h, w = shape[:2]
    mask = np.full((h, w), 255, dtype=np.uint8)
    for r in exclusions:
        if isinstance(r, dict):
            x, y, rw, rh = (r[k] for k in ("x", "y", "width", "height"))
        else:
            x, y, rw, rh = r
        x0, y0 = max(0, int(x)), max(0, int(y))
        x1, y1 = min(w, int(np.ceil(x + rw))), min(h, int(np.ceil(y + rh)))
        if x1 > x0 and y1 > y0:
            mask[y0:y1, x0:x1] = 0
    return mask


class MapUiDetector:
    def __init__(self, template_dir):
        self.bases = {}
        self.loaded = {}
        for name in ("map_close", "map_gear", "map_gear_pad", "map_star"):
            img = cv2.imread(f"{template_dir}/{name}.png", cv2.IMREAD_GRAYSCALE)
            self.loaded[name] = "ok" if img is not None else "missing"
            if img is not None:
                self.bases[name] = img
        self.scales = (0.5, 0.67, 0.75, 1.0, 1.25, 1.5, 2.0)
        self.open_frames_required, self.close_frames_required = 4, 5
        self.open_score_required, self.close_score_required = 0.78, 0.68
        self.open_streak = self.close_streak = 0
        self.is_open = False
        self.templates = self.bases  # compatibility: immutable base grayscale templates
        self._scaled = {}
        self._hits = {}
        self._last_scores = {}

    def reset(self):
        self.open_streak = self.close_streak = 0
        self.is_open = False
        self._hits.clear()
        self._last_scores.clear()

    def configure(self, tracker):
        self.open_frames_required = max(1, int(tracker.get("open_frames", self.open_frames_required)))
        self.close_frames_required = max(1, int(tracker.get("close_frames", self.close_frames_required)))
        self.open_score_required = float(tracker.get("open_score", self.open_score_required))
        self.close_score_required = min(self.open_score_required, float(tracker.get("close_score", self.close_score_required)))

    def expand_templates(self):
        self._scaled.clear()  # expansion is idempotent; actual sizes follow input resolution

    def _match_inverted_close(self, gray, usable, down):
        """Match the detail panel's light close glyph on its dark title bar.

        A waypoint/domain panel replaces the map close button with the same
        glyph inverted. It sits at the top-right of the panel, which is still
        inside the map-close search band.
        """
        base = self.bases.get("map_close")
        if base is None:
            return 0.0, None
        h, w = gray.shape
        x0, y0, x1, y1 = int(w * .78), 0, w, int(h * .22)
        roi = 255 - gray[y0:y1, x0:x1]
        region_mask = usable[y0:y1, x0:x1]
        best, best_rect = 0.0, None
        scales = sorted(set(round(s * h / 1080, 3) for s in self.scales) | {1.0})
        for s in scales:
            tw, th = max(8, round(base.shape[1] * s)), max(8, round(base.shape[0] * s))
            if tw > roi.shape[1] or th > roi.shape[0]:
                continue
            key = ("map_close", tw, th)
            if key not in self._scaled:
                self._scaled[key] = cv2.resize(base, (tw, th), interpolation=cv2.INTER_AREA)
            result = cv2.matchTemplate(roi, self._scaled[key], cv2.TM_CCOEFF_NORMED)
            coverage = cv2.boxFilter(region_mask.astype(np.float32) / 255, -1, (tw, th), anchor=(0, 0), normalize=True)
            result[coverage[:result.shape[0], :result.shape[1]] < .999] = -1
            _, score, _, loc = cv2.minMaxLoc(result)
            if np.isfinite(score) and score > best:
                best = float(score)
                best_rect = {"x": round((x0 + loc[0]) / down), "y": round((y0 + loc[1]) / down),
                             "width": round(tw / down), "height": round(th / down)}
        return best, best_rect

    @staticmethod
    def _panel_body_rect(gray):
        """Return the right-edge detail panel body, if it covers the map side.

        The panel is a tall, bright block touching the right edge. A bright
        snowfield can look similar, so the caller requires the inverted close
        glyph before treating it as map-open evidence.
        """
        h, w = gray.shape
        y0, y1 = int(h * .14), int(h * .90)
        xlo = int(w * .50)
        band = gray[y0:y1, xlo:w]
        mean = band.mean(axis=0)
        bright = (band > 170).mean(axis=0)
        flags = (mean >= 185) & (bright >= .8)
        start, misses = w, 0
        for i in range(len(flags) - 1, -1, -1):
            if flags[i]:
                start, misses = xlo + i, 0
            elif start < w:
                misses += 1
                if misses > max(2, int(w * .005)):
                    break
        width = w - start
        if width < w * .08 or width > w * .50:
            return None
        body = gray[y0:y1, start:w]
        if (body > 170).mean() < .78:
            return None
        return {"start": start, "width": width}

    def detect(self, frame_bgr, exclusions=()):
        gray = cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2GRAY)
        native_h, native_w = gray.shape
        down = min(1., 1600 / native_w)
        if down < 1:
            gray = cv2.resize(gray, (round(native_w * down), round(native_h * down)), interpolation=cv2.INTER_AREA)
        h, w = gray.shape
        usable = cv2.resize(make_mask(frame_bgr.shape, exclusions), (w, h), interpolation=cv2.INTER_NEAREST)
        # Large-map close at top right; auxiliary map controls at either bottom
        # corner/right edge (pad layouts differ). Never search the minimap corner.
        rois = {"map_close": (int(w * .78), 0, w, int(h * .22)),
                "map_gear": (0, int(h * .40), w, h),
                "map_gear_pad": (0, int(h * .40), w, h),
                "map_star": (0, int(h * .60), w, h)}
        evidence = {}
        panel_score, panel_rect, panel_checked = 0.0, None, False
        names = sorted(self.bases, key=lambda n: -2 if n == "map_close" else -self._last_scores.get(n, 0.))
        for name in names:
            base = self.bases[name]
            close_so_far = evidence.get("map_close", {}).get("score", 0.)
            gear_so_far = max(evidence.get(n, {}).get("score", 0.) for n in ("map_gear", "map_gear_pad"))
            if close_so_far >= self.open_score_required and gear_so_far >= self.open_score_required:
                break
            x0, y0, x1, y1 = rois[name]
            roi = gray[y0:y1, x0:x1]
            best, rect = 0.0, None
            cached = self._hits.get(name)
            if cached is not None and cached[:2] == (w, h):
                _, _, cx, cy, tw, th = cached
                bx0, by0 = max(0, cx - 4), max(0, cy - 4)
                bx1, by1 = min(w, cx + tw + 4), min(h, cy + th + 4)
                if usable[by0:by1, bx0:bx1].min() > 0:
                    response = cv2.matchTemplate(gray[by0:by1, bx0:bx1], self._scaled[(name, tw, th)], cv2.TM_CCOEFF_NORMED)
                    _, value, _, loc = cv2.minMaxLoc(response)
                    if value >= self.open_score_required:
                        evidence[name] = {"score": float(value), "rect": {"x": round((bx0 + loc[0]) / down), "y": round((by0 + loc[1]) / down), "width": round(tw / down), "height": round(th / down)}}
                        continue
            # Template assets use a 1080p reference. Include 1x as well so
            # user-selected game UI scale and nominal-resolution mac captures work.
            scales = sorted(set(round(s * h / 1080, 3) for s in self.scales) | {1.0})
            for s in scales:
                tw, th = max(8, round(base.shape[1] * s)), max(8, round(base.shape[0] * s))
                if tw > roi.shape[1] or th > roi.shape[0]:
                    continue
                key = (name, tw, th)
                if key not in self._scaled:
                    self._scaled[key] = cv2.resize(base, (tw, th), interpolation=cv2.INTER_AREA)
                result = cv2.matchTemplate(roi, self._scaled[key], cv2.TM_CCOEFF_NORMED)
                # A match whose rectangle intersects the excluded overlay is invalid.
                region_mask = usable[y0:y1, x0:x1]
                coverage = cv2.boxFilter(region_mask.astype(np.float32) / 255, -1, (tw, th), anchor=(0, 0), normalize=True)
                result[coverage[:result.shape[0], :result.shape[1]] < .999] = -1
                _, score, _, loc = cv2.minMaxLoc(result)
                if np.isfinite(score) and score > best:
                    best = float(score)
                    rect = {"x": round((x0 + loc[0]) / down), "y": round((y0 + loc[1]) / down), "width": round(tw / down), "height": round(th / down)}
                    self._hits[name] = (w, h, x0 + loc[0], y0 + loc[1], tw, th)
            evidence[name] = {"score": best, "rect": rect}
            if name == "map_close" and best < self.open_score_required:
                # The panel's inverted close is much cheaper to verify than a
                # full gear/star sweep, and those anchors are covered by it.
                panel_checked = True
                inv_close, inv_rect = self._match_inverted_close(gray, usable, down)
                body = self._panel_body_rect(gray)
                if body is not None:
                    px = round(body["start"] / down)
                    panel_rect = {"x": px, "y": 0, "width": max(0, native_w - px), "height": native_h}
                    panel_score = inv_close
                    evidence["panel_close"] = {"score": inv_close, "rect": inv_rect}
                    evidence["panel_body"] = {"score": 1.0, "rect": panel_rect}
                    if inv_close >= self.close_score_required:
                        break
        self._last_scores.update({name: ev["score"] for name, ev in evidence.items()})
        close = evidence.get("map_close", {}).get("score", 0.0)
        gear = max(evidence.get(n, {}).get("score", 0.0) for n in ("map_gear", "map_gear_pad"))
        star = evidence.get("map_star", {}).get("score", 0.0)
        # Require two distinct controls; pad/non-pad versions of the same gear
        # never count as two independent anchors.
        score = max(min(close, max(gear, star)), min(gear, star))
        score = max(score, panel_score)
        # A waypoint/domain detail panel covers the map's gear/star anchors but
        # is still the same map screen. Its own inverted close glyph sits over
        # the dark panel header, and the bright panel body masks the right side.
        if not panel_checked and (score < self.open_score_required or close < self.open_score_required):
            inv_close, inv_rect = self._match_inverted_close(gray, usable, down)
            body = self._panel_body_rect(gray)
            if body is not None:
                px = round(body["start"] / down)
                panel_rect = {"x": px, "y": 0, "width": max(0, native_w - px), "height": native_h}
                panel_score = inv_close
                evidence["panel_close"] = {"score": inv_close, "rect": inv_rect}
                evidence["panel_body"] = {"score": 1.0, "rect": panel_rect}
                score = max(score, panel_score)
        self._update_streaks(score)
        if panel_rect is not None and panel_score >= self.close_score_required:
            # The panel itself is the only masked region needed; anchors hidden
            # under it (or false hits on its footer) are already inside it.
            rects = [panel_rect]
        else:
            rects = [v["rect"] for v in evidence.values() if v["rect"] and v["score"] >= self.close_score_required]
        method = "template_panel" if panel_score >= self.open_score_required else ("template_close" if close >= self.open_score_required else "template_anchors")
        return {"map_open": self.is_open, "method": method,
                "score": float(score), "open_frames": self.open_streak, "close_frames": self.close_streak,
                "masked_regions": rects, "evidence": evidence}

    def _update_streaks(self, score):
        if score >= self.open_score_required:
            self.open_streak += 1; self.close_streak = 0
        elif score < self.close_score_required:
            self.close_streak += 1; self.open_streak = 0
        else:
            self.open_streak = self.close_streak = 0  # consecutive means consecutive
        if not self.is_open and self.open_streak >= self.open_frames_required:
            self.is_open = True
        elif self.is_open and self.close_streak >= self.close_frames_required:
            self.is_open = False
