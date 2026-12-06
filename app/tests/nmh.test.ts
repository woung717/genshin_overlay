// Native Messaging Host 결합 테스트:
// - 확장 ID allowlist(비허용 확장은 즉시 실패)
// - 4바이트 LE 프레이밍 + invalid payload 폐기
// - 브라우저 → 앱 전달(_origin_extension_id 주입) / 앱 → 브라우저 전달
import { describe, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { WebSocketServer, type WebSocket } from 'ws';
import path from 'node:path';
import os from 'node:os';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';

const HOST = path.resolve(__dirname, '..', 'electron', 'native-host', 'host.mjs');

function startStubApp(reply: object | null): Promise<{ port: number; close: () => void; received: unknown[] }> {
  const received: unknown[] = [];
  return new Promise((resolve) => {
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 }, () => {
      const addr = (wss as unknown as { address(): { port: number } }).address();
      resolve({ port: addr.port, close: () => wss.close(), received });
    });
    wss.on('connection', (socket: WebSocket) => {
      socket.on('message', (raw) => {
        received.push(JSON.parse(String(raw)));
        if (reply) socket.send(JSON.stringify(reply));
      });
    });
  });
}

/** 인증 직후 bridge.ping을 보내는 앱 스텁. */
function startPingApp(): Promise<{ port: number; close: () => void; received: unknown[] }> {
  const received: unknown[] = [];
  return new Promise((resolve) => {
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 }, () => {
      const addr = (wss as unknown as { address(): { port: number } }).address();
      resolve({ port: addr.port, close: () => wss.close(), received });
    });
    wss.on('connection', (socket: WebSocket) => {
      socket.on('message', (raw) => {
        const msg = JSON.parse(String(raw)) as Record<string, unknown>;
        received.push(msg);
        if (msg.auth) socket.send(JSON.stringify({ v: 1, type: 'bridge.ping', seq: 3, at: 1 }));
      });
    });
  });
}

function nmFrame(obj: object): Buffer {
  const json = Buffer.from(JSON.stringify(obj), 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32LE(json.length, 0);
  return Buffer.concat([head, json]);
}

interface Frame { payload: unknown; rest: Buffer }

function readOneFrame(buf: Buffer): Frame | null {
  if (buf.length < 4) return null;
  const len = buf.readUInt32LE(0);
  if (buf.length < 4 + len) return null;
  const payload = JSON.parse(buf.subarray(4, 4 + len).toString('utf8'));
  return { payload, rest: buf.subarray(4 + len) };
}

function spawnHost(dir: string, originArg: string, wsUrl: string): ChildProcess {
  const cfgPath = path.join(dir, 'nmh-config.json');
  writeFileSync(cfgPath, JSON.stringify({
    token: 't',
    ws_url: wsUrl,
    allowed_extension_ids: ['abcdefg'],
  }));
  return spawn(process.execPath, [HOST, originArg], {
    env: { ...process.env, GENSHIN_OVERLAY_NM_CONFIG: cfgPath, GENSHIN_OVERLAY_WS_URL: wsUrl, GENSHIN_OVERLAY_APP_ROOT: '/nonexistent-but-fine' },
  });
}

function wait(ms: number): Promise<void> { return new Promise((r) => setTimeout(r, ms)); }

describe('native messaging host', () => {
  it('허용되지 않은 확장 ID는 즉시 실패한다', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'nmh-'));
    const stub = await startStubApp(null);
    const host = spawnHost(dir, 'chrome-extension://blocked/h', `ws://127.0.0.1:${stub.port}`);
    const code = await new Promise<number>((resolve) => host.on('exit', (c) => resolve(c ?? 0)));
    expect(code).toBe(1);
    stub.close();
  }, 20000);

  it('허용된 확장을 위한 프레임은 _origin_extension_id가 주입되어 앱에 전달된다', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'nmh-'));
    const stub = await startStubApp(null);
    const host = spawnHost(dir, 'chrome-extension://abcdefg/window.html', `ws://127.0.0.1:${stub.port}`);
    await wait(700);
    host.stdin?.write(nmFrame({ v: 1, type: 'hoyolab.query', query_id: 'q1', map_id: 2, bbox: { x0: 0, y0: 0, x1: 1, y1: 1 }, nonce: 'n' }));
    host.stdin?.write(Buffer.from([0x00])); // partial frame → 이후 정상 데이터와 합쳐지거나 폐기
    host.stdin?.write(nmFrame({ v: 1, type: 'hoyolab.query', query_id: 'q2' }));
    await wait(900);
    expect(stub.received.length).toBeGreaterThanOrEqual(1);
    const q = stub.received.find((m) => (m as { type?: string }).type === 'hoyolab.query') as Record<string, unknown>;
    expect(q).toBeDefined();
    expect((q as Record<string, unknown>).v).toBe(1);
    expect((q as Record<string, unknown>)._origin_extension_id).toBe('abcdefg');
    try { host.kill(); } catch { /* noop */ }
    stub.close();
  }, 30000);

  it('앱 → 브라우저로 4바이트 LE 프레이밍 응답이 되돌아온다', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'nmh-'));
    const stub = await startStubApp({ v: 1, type: 'hoyolab.query_response', query_id: 'q1', ok: true, complete: true, markers: [], collected: [] });
    const host = spawnHost(dir, 'chrome-extension://abcdefg/w', `ws://127.0.0.1:${stub.port}`);
    await wait(700);
    host.stdin?.write(nmFrame({ v: 1, type: 'hoyolab.query', query_id: 'q1', map_id: 2, bbox: { x0: 0, y0: 0, x1: 1, y1: 1 }, nonce: 'n' }));
    let acc = Buffer.alloc(0);
    let payload: unknown = null;
    await new Promise<void>((resolve) => {
      host.stdout?.on('data', (d: Buffer) => {
        acc = Buffer.concat([acc, d]);
        const f = readOneFrame(acc);
        if (f && !payload) { payload = f.payload; resolve(); }
      });
      setTimeout(resolve, 4000);
    });
    expect(payload).toMatchObject({ type: 'hoyolab.query_response', ok: true });
    try { host.kill(); } catch { /* noop */ }
    stub.close();
  }, 30000);

  it('앱 bridge.ping을 확장으로, 확장 bridge.pong을 앱으로 전달한다', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'nmh-'));
    const stub = await startPingApp();
    const host = spawnHost(dir, 'chrome-extension://abcdefg/w', `ws://127.0.0.1:${stub.port}`);

    let acc = Buffer.alloc(0);
    let ping: Record<string, unknown> | null = null;
    await new Promise<void>((resolve) => {
      host.stdout?.on('data', (d: Buffer) => {
        acc = Buffer.concat([acc, d]);
        for (let f = readOneFrame(acc); f; f = readOneFrame(acc)) {
          acc = f.rest;
          if ((f.payload as { type?: string }).type === 'bridge.ping') {
            ping = f.payload as Record<string, unknown>;
            resolve();
            return;
          }
        }
      });
      setTimeout(resolve, 4000);
    });
    expect(ping).toMatchObject({ v: 1, type: 'bridge.ping', seq: 3 });

    host.stdin?.write(nmFrame({ v: 1, type: 'bridge.pong', seq: 3, at: 2 }));
    await wait(700);
    const pong = stub.received.find((m) => (m as { type?: string }).type === 'bridge.pong') as Record<string, unknown>;
    expect(pong).toMatchObject({ v: 1, type: 'bridge.pong', seq: 3, _origin_extension_id: 'abcdefg' });

    try { host.kill(); } catch { /* noop */ }
    stub.close();
  }, 30000);

  it('1MB를 넘는 마커 응답 프레임도 폐기하지 않고 앱에 전달한다', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'nmh-'));
    const stub = await startStubApp(null);
    const host = spawnHost(dir, 'chrome-extension://abcdefg/w', `ws://127.0.0.1:${stub.port}`);
    await wait(700);
    // 지도 전체 마커(수천 개)가 담긴 query_response는 1MB를 넘을 수 있다.
    // 옛 1MB 제한에서는 조용히 폐기돼 앱이 25초 응답 없이 기다렸다.
    const markers = Array.from({ length: 9000 }, (_, i) => ({
      point_id: i + 1, label_id: 2, x: i * 1.5, y: -i * 0.5, floor_id: null, area_id: 16,
    }));
    host.stdin?.write(nmFrame({ v: 1, type: 'hoyolab.query_response', query_id: 'qbig', ok: true, markers, collected: [], complete: true }));
    await wait(1200);
    const big = stub.received.find((m) => (m as { query_id?: string }).query_id === 'qbig') as { markers?: unknown[] } | undefined;
    expect(big).toBeDefined();
    expect(big?.markers).toHaveLength(9000);
    try { host.kill(); } catch { /* noop */ }
    stub.close();
  }, 30000);
});

describe('native messaging host config', () => {
  it('GENSHIN_OVERLAY_NM_CONFIG가 없으면 ~/.genshin-overlay/native-host-config.json을 읽는다', async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'nmh-home-'));
    const userDir = path.join(home, '.genshin-overlay');
    mkdirSync(userDir, { recursive: true });
    const stub = await startStubApp(null);
    writeFileSync(path.join(userDir, 'native-host-config.json'), JSON.stringify({
      token: 'home-token',
      ws_url: `ws://127.0.0.1:${stub.port}`,
      allowed_extension_ids: ['abcdefg'],
    }));
    const host = spawn(process.execPath, [HOST, 'chrome-extension://abcdefg/window.html'], {
      env: { ...process.env, HOME: home, GENSHIN_OVERLAY_NM_CONFIG: '', GENSHIN_OVERLAY_WS_URL: '' },
    });
    await wait(1200);
    expect(stub.received[0]).toMatchObject({ auth: 'home-token', host: true, extension_id: 'abcdefg' });
    try { host.kill(); } catch { /* noop */ }
    stub.close();
  }, 20000);
});
