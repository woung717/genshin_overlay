"""미니맵 장소 키프레임의 디스크 저장소.

키프레임 메타데이터는 `index.json`, SIFT keypoints/descriptors는 항목별
`.npz`로 나눠 저장한다. 원본 스크린샷은 저장하지 않는다. atlas 인덱스
stamp가 바뀌거나 포맷 버전이 다르면 기존 캐시를 `stale/`로 옮기고 빈
캐시로 시작한다. 모든 쓰기는 임시 파일 + `os.replace()`로 원자적으로
교체하며, 엔진이 중복 실행될 때를 대비해 `index.lock`으로 한 번에 하나만
쓴다.
"""
from __future__ import annotations

import json
import math
import os
from pathlib import Path
import re
import shutil
import time

import numpy as np

from minimap_place_cache import DEFAULT_MAX_BYTES, DEFAULT_MAX_ENTRIES, PlaceKeyframe

# v2: 보정 실패 세션에서 이전 세션 저장 배율로 저장된 키프레임이 잘못된
# zoom_level/scale 라벨을 갖는 문제가 있어 기존 캐시를 한 번 격리한다.
INDEX_VERSION = 2
DEFAULT_TTL_SECONDS = 30 * 24 * 60 * 60
LOCK_STALE_SECONDS = 30.0
MAX_FEATURES = 2000


def _finite(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(float(value))


def _filename(entry_id: str) -> str:
    safe = re.sub(r"[^A-Za-z0-9_.-]+", "_", str(entry_id)).strip("._")
    if not safe:
        safe = "entry"
    return f"{safe}.npz"


def _entry_bytes(entry: PlaceKeyframe) -> int:
    points = int(len(entry.keypoints)) if entry.keypoints is not None else 0
    descriptors = int(len(entry.descriptors)) if entry.descriptors is not None else 0
    return points * 8 + descriptors * 128 * 4 + 2048


class MinimapPlaceStore:
    """`~/.genshin-overlay/minimap-places` 형태의 영구 키프레임 저장소."""

    def __init__(
        self,
        root,
        atlas_stamp: str,
        *,
        max_entries: int = DEFAULT_MAX_ENTRIES,
        max_bytes: int = DEFAULT_MAX_BYTES,
        ttl_seconds: float = DEFAULT_TTL_SECONDS,
        clock=time.time,
    ) -> None:
        self.root = Path(root).expanduser()
        self.atlas_stamp = str(atlas_stamp)
        self.max_entries = max(1, int(max_entries))
        self.max_bytes = max(1, int(max_bytes))
        self.ttl_seconds = max(0.0, float(ttl_seconds))
        self._clock = clock
        self.last_error = ""
        self.entries_dir = self.root / "entries"

    @property
    def index_path(self) -> Path:
        return self.root / "index.json"

    def _now_ms(self) -> int:
        return int(self._clock() * 1000)

    def _quarantine(self, tag: str) -> None:
        """현재 캐시 파일을 `stale/<tag>/`로 옮긴다. 실패해도 예외를 내지 않는다."""
        safe = re.sub(r"[^A-Za-z0-9_.-]+", "_", str(tag)) or "stale"
        target = self.root / "stale" / f"{safe}-{self._now_ms()}"
        try:
            target.mkdir(parents=True, exist_ok=True)
            for child in list(self.root.iterdir()):
                if child.name in ("stale", "index.lock") or child == target:
                    continue
                try:
                    os.replace(child, target / child.name)
                except OSError:
                    continue
        except OSError as exc:
            self.last_error = f"quarantine: {exc}"

    def _load_entry(self, raw: dict) -> PlaceKeyframe | None:
        try:
            entry_id = str(raw["id"])
            map_id = int(raw["map_id"])
            floor = raw.get("floor_id")
            floor_id = int(floor) if isinstance(floor, int) and not isinstance(floor, bool) and floor > 0 else None
            center = raw["atlas_center"]
            x, y = float(center[0]), float(center[1])
            scale = float(raw["scale"])
            scale_1920 = float(raw["scale_1920"])
            crop_size = int(raw["crop_size"])
            zoom_level = int(raw["zoom_level"])
            source = str(raw.get("source", "unknown"))
            quality = raw.get("quality") or {}
            inliers = int(quality.get("inliers", 0))
            score = float(quality.get("score", 0.0))
            rotation = float(quality.get("rotation", 0.0))
            created_at = int(raw.get("created_at", 0))
            last_used_at = int(raw.get("last_used_at", created_at))
            stamp = str(raw.get("atlas_stamp", ""))
        except (KeyError, TypeError, ValueError, IndexError):
            return None
        if entry_id == "" or map_id <= 0 or crop_size < 40 or zoom_level not in (1, 2, 3):
            return None
        if not all(_finite(v) for v in (x, y, scale, scale_1920, score, rotation)) or scale <= 0 or scale_1920 <= 0:
            return None
        if stamp != self.atlas_stamp:
            return None
        path = self.entries_dir / _filename(entry_id)
        try:
            with np.load(path, allow_pickle=False) as data:
                keypoints = np.asarray(data["keypoints"], np.float32)
                descriptors = np.asarray(data["descriptors"], np.float32)
        except (OSError, ValueError, KeyError):
            return None
        if (keypoints.ndim != 2 or keypoints.shape[1] != 2
                or descriptors.ndim != 2 or descriptors.shape[1] != 128
                or len(keypoints) != len(descriptors) or len(keypoints) == 0
                or len(keypoints) > MAX_FEATURES
                or not np.isfinite(keypoints).all() or not np.isfinite(descriptors).all()):
            return None
        return PlaceKeyframe(
            id=entry_id,
            map_id=map_id,
            floor_id=floor_id,
            atlas_x=x,
            atlas_y=y,
            scale=scale,
            scale_1920=scale_1920,
            crop_size=crop_size,
            zoom_level=zoom_level,
            keypoints=keypoints,
            descriptors=descriptors,
            source=source,
            inliers=inliers,
            score=score,
            rotation=rotation,
            created_at=created_at,
            last_used_at=last_used_at,
        )

    def load(self) -> list[PlaceKeyframe]:
        """인덱스와 NPZ를 읽어 유효한 키프레임만 돌려준다.

        캐시가 없거나 손상됐거나 atlas stamp가 다르면 엔진을 죽이지 않고
        빈 목록으로 시작한다. 손상된 항목은 건너뛴다.
        """
        self.last_error = ""
        if not self.index_path.exists():
            return []
        try:
            raw = json.loads(self.index_path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            self.last_error = f"corrupt index: {exc}"
            self._quarantine("corrupt")
            return []
        if not isinstance(raw, dict):
            self.last_error = "corrupt index: not an object"
            self._quarantine("corrupt")
            return []
        if raw.get("version") != INDEX_VERSION:
            self.last_error = f"index version {raw.get('version')!r}"
            self._quarantine(f"version-{raw.get('version')}")
            return []
        if str(raw.get("atlas_stamp", "")) != self.atlas_stamp:
            self.last_error = "atlas stamp mismatch"
            self._quarantine(f"atlas-{self.atlas_stamp[:10]}")
            return []
        raw_entries = raw.get("entries")
        if not isinstance(raw_entries, list):
            self.last_error = "corrupt index: entries"
            self._quarantine("corrupt")
            return []
        now = self._now_ms()
        cutoff = now - int(self.ttl_seconds * 1000)
        entries: list[PlaceKeyframe] = []
        seen: set[str] = set()
        for item in raw_entries:
            if not isinstance(item, dict):
                continue
            entry = self._load_entry(item)
            if entry is None or entry.id in seen:
                continue
            if entry.last_used_at < cutoff:
                continue
            seen.add(entry.id)
            entries.append(entry)
        # 최근 사용 순으로 정렬한 뒤 메모리/디스크 한도를 적용한다.
        entries.sort(key=lambda e: (e.last_used_at, e.created_at), reverse=True)
        entries = entries[:self.max_entries]
        total = 0
        kept: list[PlaceKeyframe] = []
        for entry in entries:
            size = _entry_bytes(entry)
            if kept and total + size > self.max_bytes:
                continue
            kept.append(entry)
            total += size
        return kept

    def clear(self) -> bool:
        """저장된 모든 키프레임과 stale 캐시를 삭제한다.

        엔진이 실행 중이 아니어도 캐시 디렉터리를 비울 수 있게 파일 삭제만
        담당한다. 다른 엔진 인스턴스가 동시에 쓰지 않도록 락을 잡고 진행하며,
        락을 얻지 못하면 이번 삭제는 건너뛴다.
        """
        self.last_error = ""
        lock = self._acquire_lock()
        if lock is None:
            return False
        try:
            for name in ("index.json", "index.json.tmp"):
                try:
                    (self.root / name).unlink()
                except FileNotFoundError:
                    pass
                except OSError as exc:
                    self.last_error = f"clear index: {exc}"
                    return False
            for directory in (self.entries_dir, self.root / "stale"):
                try:
                    shutil.rmtree(directory)
                except FileNotFoundError:
                    pass
                except OSError as exc:
                    self.last_error = f"clear {directory.name}: {exc}"
                    return False
            return True
        finally:
            self._release_lock(lock)

    def _acquire_lock(self):
        try:
            self.root.mkdir(parents=True, exist_ok=True)
            lock = self.root / "index.lock"
            try:
                fd = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
            except FileExistsError:
                try:
                    if time.time() - lock.stat().st_mtime > LOCK_STALE_SECONDS:
                        lock.unlink()
                        fd = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
                    else:
                        return None
                except OSError:
                    return None
            os.write(fd, str(os.getpid()).encode("ascii", "ignore"))
            return (fd, lock)
        except OSError as exc:
            self.last_error = f"lock: {exc}"
            return None

    def _release_lock(self, lock) -> None:
        if lock is None:
            return
        fd, path = lock
        try:
            os.close(fd)
        except OSError:
            pass
        try:
            path.unlink()
        except OSError:
            pass

    def _write_entry(self, entry: PlaceKeyframe) -> bool:
        target = self.entries_dir / _filename(entry.id)
        tmp = target.with_name(target.name + ".tmp")
        try:
            self.entries_dir.mkdir(parents=True, exist_ok=True)
            with open(tmp, "wb") as handle:
                np.savez_compressed(
                    handle,
                    keypoints=np.asarray(entry.keypoints, np.float32),
                    descriptors=np.asarray(entry.descriptors, np.float32),
                )
            os.replace(tmp, target)
            return True
        except (OSError, ValueError) as exc:
            self.last_error = f"write entry {entry.id}: {exc}"
            try:
                tmp.unlink()
            except OSError:
                pass
            return False

    def _metadata(self, entry: PlaceKeyframe) -> dict:
        return {
            "id": entry.id,
            "map_id": int(entry.map_id),
            "floor_id": entry.floor_id,
            "atlas_center": [round(float(entry.atlas_x), 3), round(float(entry.atlas_y), 3)],
            "scale": round(float(entry.scale), 6),
            "scale_1920": round(float(entry.scale_1920), 6),
            "crop_size": int(entry.crop_size),
            "zoom_level": int(entry.zoom_level),
            "atlas_stamp": self.atlas_stamp,
            "source": entry.source,
            "quality": {
                "inliers": int(entry.inliers),
                "score": round(float(entry.score), 4),
                "rotation": round(float(entry.rotation), 6),
            },
            "created_at": int(entry.created_at),
            "last_used_at": int(entry.last_used_at),
        }

    def save(self, entries: list[PlaceKeyframe], *, data_ids=()) -> bool:
        """인덱스를 저장하고 `data_ids` 항목의 NPZ를 다시 쓴다.

        `data_ids`가 비어 있으면 메타데이터만 갱신한다(last_used_at 등).
        락을 얻지 못하면 이번 저장은 건너뛴다.
        """
        self.last_error = ""
        lock = self._acquire_lock()
        if lock is None:
            return False
        try:
            by_id = {entry.id: entry for entry in entries}
            dirty = [by_id[entry_id] for entry_id in data_ids if entry_id in by_id]
            for entry in dirty:
                if not self._write_entry(entry):
                    return False
            metadata = [self._metadata(entry) for entry in entries]
            payload = {
                "version": INDEX_VERSION,
                "atlas_stamp": self.atlas_stamp,
                "saved_at": self._now_ms(),
                "entries": metadata,
            }
            tmp = self.index_path.with_name(self.index_path.name + ".tmp")
            try:
                with open(tmp, "w", encoding="utf-8") as handle:
                    json.dump(payload, handle, ensure_ascii=False, separators=(",", ":"))
                    handle.flush()
                    os.fsync(handle.fileno())
                os.replace(tmp, self.index_path)
            except OSError as exc:
                self.last_error = f"write index: {exc}"
                try:
                    tmp.unlink()
                except OSError:
                    pass
                return False
            self._clean_orphans({_filename(entry.id) for entry in entries})
            return True
        finally:
            self._release_lock(lock)

    def _clean_orphans(self, keep: set[str]) -> None:
        try:
            for path in self.entries_dir.glob("*.npz"):
                if path.name not in keep:
                    try:
                        path.unlink()
                    except OSError:
                        continue
            for path in self.entries_dir.glob("*.tmp"):
                try:
                    path.unlink()
                except OSError:
                    continue
        except OSError:
            pass
