// EngineClient WebSocket handshake/auth/queue/validation tests against a real local server.
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import type { AddressInfo } from 'node:net';
import { EngineClient } from '../../electron/support/engine-client';

const waitFor = async (predicate: () => boolean, timeoutMs = 3000): Promise<void> => {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timeout');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

const servers: WebSocketServer[] = [];
const clients: EngineClient[] = [];
afterEach(() => {
  for (const client of clients.splice(0)) client.close();
  for (const server of servers.splice(0)) server.close();
});

describe('EngineClient', () => {
  it('authenticates, queues commands until auth_ok, and validates incoming messages', async () => {
    const server = new WebSocketServer({ port: 0 });
    servers.push(server);
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const port = (server.address() as AddressInfo).port;

    const received: Array<Record<string, unknown>> = [];
    const messages: unknown[] = [];
    let socket: WebSocket | undefined;
    server.on('connection', (ws) => {
      socket = ws;
      ws.on('message', (data) => {
        const payload = JSON.parse(String(data)) as Record<string, unknown>;
        received.push(payload);
        if (payload.auth) ws.send(JSON.stringify({ auth_ok: true }));
      });
    });

    const client = new EngineClient({
      url: `ws://127.0.0.1:${port}`,
      token: 'test-token',
      onMessage: (message) => messages.push(message),
    });
    clients.push(client);
    client.ping();
    client.startCapture('fixture');

    await waitFor(() => received.some((message) => message.auth === 'test-token'));
    await waitFor(() => client.connected);
    await waitFor(() => received.some((message) => message.type === 'app.ping'));
    expect(received.some((message) => message.type === 'app.start_capture' && message.source === 'fixture')).toBe(true);

    expect(socket).toBeDefined();
    if (!socket) return;
    socket.send(JSON.stringify({ v: 2, type: 'engine.hello', seq: 1, python: 'p', cv2: 'c', numpy: 'n', engine: 'e' }));
    await waitFor(() => messages.length === 1);
    expect(messages[0]).toMatchObject({ type: 'engine.hello', seq: 1 });

    socket.send(JSON.stringify({ v: 2, type: 'engine.hello', seq: 2 }));
    socket.send(JSON.stringify({ v: 2, type: 'engine.hello', seq: 3, python: 'p', cv2: 'c', numpy: 'n', engine: 'e' }));
    await waitFor(() => messages.length === 2);
    expect(messages).toHaveLength(2);
    expect(messages[1]).toMatchObject({ type: 'engine.hello', seq: 3 });
    expect(messages.some((message) => (message as { seq?: number }).seq === 2)).toBe(false);
  });
});
