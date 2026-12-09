"""Synthetic tests for native map icon detection.

Frames are built in memory by pasting the shipped templates at known capture
positions.  No live game capture is required.
"""
from __future__ import annotations

import json
import math
from pathlib import Path
import time

import cv2
import numpy as np

from map_icons import MapIconDetector

TEMPLATE_DIR = Path(__file__).resolve().parents[2] / "game-data" / "templates" / "map_icons"
CONFIG = json.loads((TEMPLATE_DIR / "map_icons.json").read_text(encoding="utf-8"))
REFERENCE_WIDTH = int(CONFIG["reference_width"])


def _template(kind):
    entry = CONFIG["icons"][kind]
    image = cv2.imread(str(TEMPLATE_DIR / entry["file"]), cv2.IMREAD_UNCHANGED)
    assert image is not None, f"missing template {entry['file']}"
    if image.ndim == 3 and image.shape[2] == 4:
        bgr, alpha = image[..., :3], image[..., 3]
    else:
        bgr = image if image.ndim == 3 else cv2.cvtColor(image, cv2.COLOR_GRAY2BGR)
        alpha = np.full(bgr.shape[:2], 255, np.uint8)
    return bgr, alpha, entry


def _flat_frame(width, height, value=96):
    return np.full((height, width, 3), value, np.uint8)


def _paste(frame, kind, x, y, scale):
    """Paste a scaled template with alpha, returning its expected anchor."""
    bgr, alpha, entry = _template(kind)
    tw = max(6, int(round(bgr.shape[1] * scale)))
    th = max(6, int(round(bgr.shape[0] * scale)))
    scaled_bgr = cv2.resize(bgr, (tw, th), interpolation=cv2.INTER_AREA)
    scaled_alpha = cv2.resize(alpha, (tw, th), interpolation=cv2.INTER_NEAREST)
    frame[y:y + th, x:x + tw][scaled_alpha >= 64] = scaled_bgr[scaled_alpha >= 64]
    ax, ay = entry["anchor"]
    return (x + ax * scale, y + ay * scale)


def _nearest(kind, icons, expected):
    matches = [icon for icon in icons if icon.kind == kind]
    assert matches, f"no {kind} detected: {icons}"
    return min(matches, key=lambda icon: math.hypot(icon.x - expected[0], icon.y - expected[1]))


def _assert_anchor(icon, expected, tolerance=1.0):
    distance = math.hypot(icon.x - expected[0], icon.y - expected[1])
    assert distance <= tolerance, (
        f"{icon.kind} anchor {icon.x:.1f},{icon.y:.1f} expected "
        f"{expected[0]:.1f},{expected[1]:.1f} (d={distance:.1f}px)"
    )


def test_detects_pasted_icon_anchors_and_confidence():
    detector = MapIconDetector(TEMPLATE_DIR)
    assert detector.available
    assert detector.loaded.get("waypoint") == "ok"
    assert detector.loaded.get("statue") == "ok"
    assert detector.loaded.get("domain") == "ok"

    width, height = 1920, 1241
    scale = width / REFERENCE_WIDTH
    frame = _flat_frame(width, height)
    waypoint_anchor = _paste(frame, "waypoint", 420, 260, scale)
    statue_anchor = _paste(frame, "statue", 1240, 720, scale)
    domain_anchor = _paste(frame, "domain", 900, 900, scale)

    icons = detector.detect(frame, capture_width=width)
    waypoint = _nearest("waypoint", icons, waypoint_anchor)
    statue = _nearest("statue", icons, statue_anchor)
    domain = _nearest("domain", icons, domain_anchor)
    _assert_anchor(waypoint, waypoint_anchor)
    _assert_anchor(statue, statue_anchor)
    _assert_anchor(domain, domain_anchor)
    assert len([icon for icon in icons if icon.kind == "waypoint"]) == 1
    assert len([icon for icon in icons if icon.kind == "statue"]) == 1
    assert len([icon for icon in icons if icon.kind == "domain"]) == 1
    assert waypoint.confidence >= max(CONFIG["icons"]["waypoint"]["threshold"], 0.95)
    assert statue.confidence >= max(CONFIG["icons"]["statue"]["threshold"], 0.95)
    assert domain.confidence >= max(CONFIG["icons"]["domain"]["threshold"], 0.95)
    assert 0.0 <= waypoint.confidence <= 1.0
    assert 0.0 <= statue.confidence <= 1.0
    assert 0.0 <= domain.confidence <= 1.0
    # Sorted by confidence.
    assert icons == sorted(icons, key=lambda icon: icon.confidence, reverse=True)


def test_missing_config_and_templates_are_non_fatal(tmp_path):
    frame = _flat_frame(640, 480)
    missing_dir = MapIconDetector(tmp_path)
    assert missing_dir.available is False
    assert missing_dir.loaded == {}
    assert missing_dir.detect(frame, capture_width=640) == []

    missing_file = MapIconDetector(tmp_path, config_path=tmp_path / "does-not-exist.json")
    assert missing_file.available is False
    assert missing_file.detect(frame, capture_width=640) == []

    (tmp_path / "map_icons.json").write_text(json.dumps({
        "reference_width": REFERENCE_WIDTH,
        "icons": {"waypoint": {"file": "not-there.png", "anchor": [1, 1], "threshold": 0.8}},
    }), encoding="utf-8")
    missing_template = MapIconDetector(tmp_path)
    assert missing_template.available is False
    assert missing_template.loaded["waypoint"] == "missing"
    assert missing_template.detect(frame, capture_width=640) == []


def test_nms_collapses_duplicate_peaks_for_one_icon():
    detector = MapIconDetector(TEMPLATE_DIR)
    width, height = 1280, 800
    scale = width / REFERENCE_WIDTH
    frame = _flat_frame(width, height)
    expected = _paste(frame, "waypoint", 520, 330, scale)

    icons = detector.detect(frame, capture_width=width)
    waypoints = [icon for icon in icons if icon.kind == "waypoint"]
    assert len(waypoints) == 1, f"NMS kept duplicate peaks: {waypoints}"
    _assert_anchor(waypoints[0], expected)


def test_scales_anchors_for_non_reference_capture_width():
    detector = MapIconDetector(TEMPLATE_DIR)
    width, height = 1280, 800
    scale = width / REFERENCE_WIDTH
    frame = _flat_frame(width, height)
    waypoint_anchor = _paste(frame, "waypoint", 300, 200, scale)
    statue_anchor = _paste(frame, "statue", 800, 480, scale)
    domain_anchor = _paste(frame, "domain", 470, 560, scale)

    icons = detector.detect(frame, capture_width=width)
    waypoint = _nearest("waypoint", icons, waypoint_anchor)
    statue = _nearest("statue", icons, statue_anchor)
    domain = _nearest("domain", icons, domain_anchor)
    _assert_anchor(waypoint, waypoint_anchor)
    _assert_anchor(statue, statue_anchor)
    _assert_anchor(domain, domain_anchor)
    assert waypoint.confidence >= max(CONFIG["icons"]["waypoint"]["threshold"], 0.95)
    assert statue.confidence >= max(CONFIG["icons"]["statue"]["threshold"], 0.95)
    assert domain.confidence >= max(CONFIG["icons"]["domain"]["threshold"], 0.95)


def test_mask_rects_exclude_icons_under_ui_panels():
    detector = MapIconDetector(TEMPLATE_DIR)
    width, height = 1920, 1241
    scale = width / REFERENCE_WIDTH
    frame = _flat_frame(width, height)
    visible_anchor = _paste(frame, "waypoint", 320, 260, scale)
    hidden_anchor = _paste(frame, "waypoint", 900, 620, scale)
    panel = {"x": 880, "y": 600, "width": 220, "height": 180}
    assert panel["x"] <= hidden_anchor[0] <= panel["x"] + panel["width"]
    assert panel["y"] <= hidden_anchor[1] <= panel["y"] + panel["height"]

    icons = detector.detect(frame, capture_width=width, mask_rects=[panel])
    waypoints = [icon for icon in icons if icon.kind == "waypoint"]
    assert len(waypoints) == 1, f"panel icon was not excluded: {waypoints}"
    _assert_anchor(waypoints[0], visible_anchor)
    assert not any(
        panel["x"] <= icon.x <= panel["x"] + panel["width"]
        and panel["y"] <= icon.y <= panel["y"] + panel["height"]
        for icon in icons
    )


def test_flood_of_icons_is_dropped():
    detector = MapIconDetector(TEMPLATE_DIR)
    width, height = 1920, 1241
    scale = width / REFERENCE_WIDTH
    frame = _flat_frame(width, height)
    pasted = 0
    for row in range(4):
        for col in range(6):
            if pasted >= 21:
                break
            _paste(frame, "waypoint", 80 + col * 300, 80 + row * 280, scale)
            pasted += 1
    assert pasted == 21
    assert detector.detect(frame, capture_width=width) == []


def test_engine_setting_gate_and_runtime_command():
    import asyncio
    from engine_main import Engine

    engine = Engine.__new__(Engine)
    engine.map_icon_detector = MapIconDetector(TEMPLATE_DIR)
    engine.map_icons_enabled = True
    engine._map_icon_last_at = -1e9
    engine._map_icon_last_log_at = 0.0

    width, height = 1280, 800
    scale = width / REFERENCE_WIDTH
    frame = _flat_frame(width, height)
    expected = _paste(frame, "waypoint", 400, 260, scale)
    location = {"inliers": 30, "ratio": .9, "layer_known": True}

    asyncio.run(engine.handle_command({
        "v": 2, "type": "app.set_map_icons", "enabled": False,
    }, None))
    assert engine.map_icons_enabled is False
    assert engine._map_icons_for_frame(
        frame, width, [], time.monotonic(), location,
    ) is None

    asyncio.run(engine.handle_command({
        "v": 2, "type": "app.set_map_icons", "enabled": True,
    }, None))
    assert engine.map_icons_enabled is True
    icons = engine._map_icons_for_frame(
        frame, width, [], time.monotonic(), location,
    )
    assert icons is not None and len(icons) == 1
    # _map_icons_for_frame returns protocol-ready dicts, not MapIcon objects.
    icon = icons[0]
    assert math.hypot(icon["x"] - expected[0], icon["y"] - expected[1]) <= 1.0


def test_detection_time_loose_ceiling():
    detector = MapIconDetector(TEMPLATE_DIR)
    width, height = 1920, 1241
    scale = width / REFERENCE_WIDTH
    frame = _flat_frame(width, height)
    _paste(frame, "waypoint", 420, 260, scale)
    _paste(frame, "statue", 1240, 720, scale)

    detector.detect(frame, capture_width=width)  # warm the scaled-template cache
    started = time.perf_counter()
    icons = detector.detect(frame, capture_width=width)
    elapsed_ms = (time.perf_counter() - started) * 1000.0
    assert icons
    assert elapsed_ms < 250.0, f"icon detection took {elapsed_ms:.1f}ms"
