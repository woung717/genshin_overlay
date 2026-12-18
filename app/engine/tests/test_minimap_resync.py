"""미니맵 자가 보정 resync 페이로드가 step 브로드캐스트까지 보존되는지 검증."""
import asyncio

from engine_main import Engine


def test_step_forwards_minimap_self_check_resync_payload():
    async def run():
        e = Engine()
        e.capture_enabled = True
        e.matcher = object()
        messages = []

        async def broadcast(message):
            messages.append(message)

        e.broadcast = broadcast
        resync = {
            "id": 3,
            "session": int(e.minimap.session),
            "map_id": 2,
            "floor_id": None,
            "x": 123.5,
            "y": 456.5,
            "scale": 0.833,
            "shift": [2.5, -1.0],
            "inliers": 24,
            "score": 0.91,
            "captured_at": 1700000000,
        }
        e._process = lambda *args: {
            "frame_size": [1280, 720],
            "detection": {"map_open": False, "score": 0.3, "masked_regions": []},
            "minimap": {
                "type": "engine.minimap",
                "visible": True,
                "hud": True,
                "lost": False,
                "circle": {"x": 0.0, "y": 0.0, "radius": 100.0},
                "dx": 0.0,
                "dy": 0.0,
                "reason": "지도 이미지 위치 보정",
                "resync": resync,
            },
        }
        try:
            await e.step()
            minimap = [m for m in messages if m.get("type") == "engine.minimap"]
            assert len(minimap) == 1
            assert minimap[0]["resync"] == resync
            assert minimap[0]["dx"] == 0.0 and minimap[0]["dy"] == 0.0
            assert minimap[0]["reason"] == "지도 이미지 위치 보정"
        finally:
            await e.close()

    asyncio.run(run())
