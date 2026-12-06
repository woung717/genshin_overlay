"""Authenticated single-owner loopback engine transport."""
from __future__ import annotations
import asyncio
import json
import os


class EngineServer:
    def __init__(self, engine):
        self.engine = engine
        self.clients = engine.clients

    async def handler(self, websocket):
        peer = websocket.remote_address[0] if websocket.remote_address else ""
        if peer not in ('127.0.0.1', '::1'):
            await websocket.close(code=4003, reason='non-loopback refused'); return
        try:
            first = json.loads(await asyncio.wait_for(websocket.recv(), timeout=5))
        except Exception:
            await websocket.close(code=4001, reason='auth timeout'); return
        token = os.environ.get('GENSHIN_OVERLAY_WS_TOKEN')
        if not token or not isinstance(first, dict) or first.get('auth') != token:
            await websocket.close(code=4002, reason='auth failed'); return
        if self.clients:
            await websocket.close(code=4004, reason='engine already owned'); return
        self.clients.add(websocket)
        try:
            await websocket.send(json.dumps({'auth_ok': True}))
            await self.engine.send(websocket, self.engine.status_message(self.engine.status, self.engine.status_detail))
            async for raw in websocket:
                try:
                    cmd = json.loads(raw)
                    if not isinstance(cmd, dict): raise ValueError('command must be an object')
                    await self.engine.handle_command(cmd, websocket)
                except (json.JSONDecodeError, ValueError, KeyError, TypeError) as e:
                    await self.engine.send_error(websocket, 'protocol', str(e))
                except Exception as e:
                    await self.engine.send_error(websocket, 'config', f'{type(e).__name__}: {e}')
        finally:
            self.clients.discard(websocket)
            # Losing the owning app must not leave background screen capture on.
            self.engine.capture_enabled = False
            await self.engine.invalidate('owner_disconnected', window=True)
            await self.engine.work(self.engine._reset)
            if self.engine.capture: await self.engine.work(self.engine.capture.close)
