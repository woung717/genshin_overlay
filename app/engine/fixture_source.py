"""Fixture 소스: 실화면·실게임 캡처 없이 끝까지 검증하는 합성 프레임 공급기.

- 프레임은 teyvat atlas를 시뮬레이션하기 위해 동일한 SIFT 인덱스와 매칭되는
  이미지 조각을 잘라 구성한다.
- close 버튼 템플릿을 노출해 detector가 실제로 열화면을 판별하게 만든다.
- manifest.json의 시나리오(scene: open/close/zoom/shift)를 따라 프레임을 반복한다.
"""
from __future__ import annotations

import json
import os
import numpy as np
import cv2


class FixtureSource:
    def __init__(self, engine_dir: str, atlas_path: str, template_dir: str, manifest_path: str | None):
        self.engine_dir = engine_dir
        self.atlas_path = atlas_path
        self.manifest_path = manifest_path or os.path.join(engine_dir, "fixtures", "manifest.json")
        self.manifest: dict = {"frames": [{"scene": "closed", "count": 6}]}
        if os.path.exists(self.manifest_path):
            with open(self.manifest_path, "r", encoding="utf-8") as f:
                self.manifest = json.load(f)
        self.frame_index = 0
        # atlas는 캡처가 아닌 게임 패치로 관리되므로 재사용 경로 유지
        self.atlas = cv2.imread(atlas_path, cv2.IMREAD_COLOR) if atlas_path and os.path.exists(atlas_path) else None
        if self.atlas is None:
            raise FileNotFoundError(f"fixture atlas 없는 경로: {atlas_path}")
        self.template_close = cv2.imread(f"{template_dir}/map_close.png", cv2.IMREAD_COLOR)
        self.template_gear = cv2.imread(f"{template_dir}/map_gear.png", cv2.IMREAD_COLOR)
        self.template_zoom_top = cv2.imread(f"{template_dir}/map_zoom_top.png", cv2.IMREAD_COLOR)
        self.template_zoom_bottom = cv2.imread(f"{template_dir}/map_zoom_bottom.png", cv2.IMREAD_COLOR)
        # 시뮬레이션 정확도 검정을 위한 사전 스냅샷 좌표
        self.snapshot_center = None

    def frames_iter(self):
        for entry in self.manifest["frames"]:
            for _ in range(int(entry.get("count", 1))):
                yield entry

    def make_frame(self, entry: dict) -> np.ndarray:
        scene = entry.get("scene", "closed")
        out_h, out_w = int(entry.get("h", 1080)), int(entry.get("w", 1920))
        if scene == "closed" or scene == "game_only":
            canvas = np.full((out_h, out_w, 3), 24, dtype=np.uint8)
            if self.template_close is None:
                return canvas
            return canvas
        # 영상에 atlas crop을 둔다.
        zoom = float(entry.get("zoom", 3.0))          # 캡처 px / atlas px
        center = entry.get("center_atlas", [10300.0, 4680.0])
        crop_w = int(out_w / zoom)
        crop_h = int(out_h / zoom)
        cx, cy = center
        x0 = int(round(cx - crop_w / 2.0))
        y0 = int(round(cy - crop_h / 2.0))
        # content: 'noise' | 'blank' → 지도 UI는 그대로 두고 아틀라스 컨텐츠만 인식 불가능하게 만든다.
        content = entry.get("content")
        if content == "noise":
            rng = np.random.default_rng(int(entry.get("seed", 31337)))
            canvas = rng.integers(40, 200, size=(out_h, out_w, 3), dtype=np.uint8)
        elif content == "blank":
            canvas = np.full((out_h, out_w, 3), 231, dtype=np.uint8)
        else:
            crop = self._crop(x0, y0, crop_w, crop_h)
            canvas = cv2.resize(crop, (out_w, out_h), interpolation=cv2.INTER_AREA)
        if entry.get("floor_id") is not None:
            # Static extracted assets only; never a screen capture. Exercises
            # overlapping layers against the real PNG data and atlas indices.
            base = entry.get("floor_data_dir", os.path.join(os.path.dirname(self.atlas_path), "data"))
            with open(os.path.join(base, "floors.json"), encoding="utf-8") as f:
                floor = next(v for v in json.load(f) if v["id"] == entry["floor_id"])
            img = cv2.imread(os.path.join(base, "hoyolab", "floors", f"{floor['id']}.png"), cv2.IMREAD_UNCHANGED)
            if img is None or img.shape[2] != 4:
                raise ValueError("fixture floor RGBA missing")
            fx0, fy0, fx1, fy1 = floor["rect"]
            transform = np.float32([[zoom * (fx1 - fx0) / img.shape[1], 0, (fx0 - cx) * zoom + out_w / 2],
                                    [0, zoom * (fy1 - fy0) / img.shape[0], (fy0 - cy) * zoom + out_h / 2]])
            overlay = cv2.warpAffine(img, transform, (out_w, out_h))
            alpha = overlay[:, :, 3:4] / 255.0
            canvas = (overlay[:, :, :3] * alpha + canvas * float(entry.get("surface_dim", .4)) * (1 - alpha)).astype(np.uint8)
        # 지도 UI 템플릿 배치. 탐지기 지도 증거는 닫기 X와 왼쪽 확대/축소
        # 버튼이므로 둘 다 붙인다(톱니는 실제 지도에도 있지만 증거로는 쓰지
        # 않는다).
        self._paste_template(canvas, self.template_close, (int(out_w * 0.87), int(out_h * 0.06)))
        if self.template_gear is not None:
            self._paste_template(canvas, self.template_gear, (int(out_w * 0.94), int(out_h * 0.6)))
        if self.template_zoom_top is not None:
            self._paste_template(canvas, self.template_zoom_top, (int(out_w * 0.019), int(out_h * 0.414)))
        if self.template_zoom_bottom is not None:
            self._paste_template(canvas, self.template_zoom_bottom, (int(out_w * 0.019), int(out_h * 0.569)))
        return canvas

    def _crop(self, x0: int, y0: int, w: int, h: int) -> np.ndarray:
        ah, aw = self.atlas.shape[:2]
        x0c = max(0, min(aw - 2, x0))
        y0c = max(0, min(ah - 2, y0))
        w = max(2, min(w, aw - x0c))
        h = max(2, min(h, ah - y0c))
        tile = self.atlas[y0c:y0c + h, x0c:x0c + w]
        if tile.shape[0] < h or tile.shape[1] < w:
            tile = cv2.copyMakeBorder(tile, 0, max(0, h - tile.shape[0]), 0, max(0, w - tile.shape[1]), cv2.BORDER_CONSTANT, value=24)
        return tile

    def _paste_template(self, canvas: np.ndarray, tpl: np.ndarray, origin: tuple[int, int]) -> None:
        if tpl is None:
            return
        h, w = tpl.shape[:2]
        x, y = origin
        x = max(0, min(canvas.shape[1] - w, x))
        y = max(0, min(canvas.shape[0] - h, y))
        canvas[y:y+h, x:x+w] = tpl
