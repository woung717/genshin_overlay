// 엔진 전 경로 통합 검증: Python 엔진 스폰 → 인증 WS → configure → fixture dry-run 프레임
// → engine.hello / engine.detection / engine.location 수신. 실게임·실화면 캡처 0회.
import { describe, expect, it } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import { WebSocket } from 'ws';
import net from 'node:net';
import path from 'node:path';
import os from 'node:os';

const APP_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(APP_ROOT, '..');
const PY = path.join(REPO_ROOT, '.venv', 'bin', 'python');
const ENGINE = path.join(APP_ROOT, 'engine', 'engine_main.py');

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address() as { port: number };
      const port = addr.port;
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

interface TestMsg extends Record<string, unknown> { type?: string }

async function runEngineFixture(port: number, token: string, stderrOut: string[]): Promise<TestMsg[]> {
  const proc = spawn(PY, [ENGINE], {
    env: {
      ...process.env,
      GENSHIN_OVERLAY_WS_PORT: String(port),
      GENSHIN_OVERLAY_WS_TOKEN: token,
      GENSHIN_OVERLAY_PROTO_V: '2',
      GENSHIN_OVERLAY_FIXTURE: '1',
      GENSHIN_OVERLAY_LOG_FILE: path.join(os.tmpdir(), 'engine-itest.log'),
      PYTHONUNBUFFERED: '1',
    },
  });
  proc.stderr?.on('data', (d: Buffer) => stderrOut.push(String(d)));
  // connect
  let ws: WebSocket | null = null;
  for (let i = 0; i < 80; i++) {
    ws = await new Promise<WebSocket | null>((resolve) => {
      const s = new WebSocket(`ws://127.0.0.1:${port}`);
      s.on('open', () => resolve(s));
      s.on('error', () => { try { s.close(); } catch { /* noop */ } resolve(null); });
    });
    if (ws) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  if (!ws) {
    try { proc.kill(); } catch { /* noop */ }
    throw new Error(`engine ws connection failed. stderr=${stderrOut.join('')}`);
  }
  const received: TestMsg[] = [];
  ws.on('message', (d: WebSocket.RawData) => {
    try { received.push(JSON.parse(String(d))); } catch { /* noop */ }
  });
  // auth
  await new Promise<void>((resolve, reject) => {
    ws!.once('message', () => resolve());
    ws!.once('close', () => reject(new Error('closed during auth')));
    ws!.send(JSON.stringify({ auth: token }));
  });
  // configure
  ws.send(JSON.stringify({
    v: 2, type: 'app.configure',
    config: {
      template_dir: path.join(APP_ROOT, 'game-data', 'templates'),
      index_paths: {
        map: path.join(APP_ROOT, 'game-data', 'data', 'map_index.npz'),
        floors: path.join(APP_ROOT, 'game-data', 'data', 'floor_index.npz'),
      },
      atlas_path: path.join(APP_ROOT, 'game-data', 'teyvat_full_map.png'),
      capture_source: 'fixture',
      fps: 60,
      fixture_dir: '',
      fixture_manifest: path.join(APP_ROOT, 'fixtures', 'manifest.json'),
      window_hint: 'Genshin Impact',
      tracker: { open_frames: 2, close_frames: 2, open_score: 0.79, close_score: 0.72, max_fps_when_idle: 4 },
    },
  }));
  const waitFor = (pred: (m: TestMsg) => boolean, timeout = 15000): Promise<TestMsg> => new Promise((resolve, reject) => {
    const started = Date.now();
    const t = setInterval(() => {
      const found = received.find(pred);
      if (found) { clearInterval(t); resolve(found); return; }
      if (Date.now() - started > timeout) {
        clearInterval(t);
        reject(new Error(`timeout waiting for msg; got=${JSON.stringify(received.slice(0, 6))} stderr=${stderrOut.join('')}`));
      }
    }, 120);
  });
  await waitFor((m) => m.type === 'engine.hello');
  await waitFor((m) => m.type === 'engine.detection' && m.map_open === true, 30000);
  await waitFor((m) => m.type === 'engine.location' && Number(m.inliers) > 10, 45000);
  await waitFor(m=>m.type==='engine.status' && Number(m.frame_count)>0 && Number(m.last_frame_at)>0,5000);
  const result = received.slice();
  try { ws.close(); } catch { /* noop */ }
  try { proc.kill(); } catch { /* noop */ }
  return result;
}

describe('engine integration (fixture dry-run)', () => {
  it('Python 스폰·인증·configure·fixture 프레임 → hello/detection/location', async () => {
    const port = await freePort();
    const stderr: string[] = [];
    const msgs = await runEngineFixture(port, 'itest-token', stderr);
    expect(msgs.filter((m) => m.type === 'engine.hello').length).toBeGreaterThan(0);
    const det = msgs.find((m) => m.type === 'engine.detection' && m.map_open === true);
    expect(det).toBeDefined();
    const loc = msgs.find((m) => m.type === 'engine.location' && Number(m.inliers) > 10) as
      | { zoom: number; affine: unknown[] } | undefined;
    expect(loc).toBeDefined();
    expect(loc!.affine).toHaveLength(6);
    expect(loc!.zoom).toBeGreaterThan(0.5);
  }, 90000);

  it('잘못된 토큰은 거부(close)된다', async () => {
    const port = await freePort();
    const proc = spawn(PY, [ENGINE], {
      env: {
        ...process.env,
        GENSHIN_OVERLAY_WS_PORT: String(port),
        GENSHIN_OVERLAY_WS_TOKEN: 'correct',
        GENSHIN_OVERLAY_PROTO_V: '2',
        GENSHIN_OVERLAY_FIXTURE: '1',
        PYTHONUNBUFFERED: '1',
      },
    });
    let s: WebSocket | null = null;
    for (let i = 0; i < 60; i++) {
      s = await new Promise<WebSocket | null>((resolve) => {
        const x = new WebSocket(`ws://127.0.0.1:${port}`);
        x.on('open', () => resolve(x));
        x.on('error', () => { try { x.close(); } catch { /* noop */ } resolve(null); });
      });
      if (s) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!s) {
      try { proc.kill(); } catch { /* noop */ }
      throw new Error('server did not start');
    }
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('should have closed')), 5000);
      s!.on('close', () => { clearTimeout(t); resolve(); });
      s!.send(JSON.stringify({ auth: 'wrong' }));
    });
    try { s.close(); } catch { /* noop */ }
    try { proc.kill(); } catch { /* noop */ }
  }, 40000);
});
