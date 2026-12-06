// 앱 → 확장 핑: 연결 직후 전송, 누락 pong 진단, pong 수신 시 재무장을 고정한다.
import { describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { startBridgeHeartbeat } from '../electron/bridge-heartbeat';

interface SentPing { v: number; type: string; seq: number; at: number }

function fakeSocket(readyState = WebSocket.OPEN): { socket: WebSocket; sent: SentPing[] } {
  const sent: SentPing[] = [];
  const socket = {
    readyState,
    send: (data: string) => { sent.push(JSON.parse(data) as SentPing); },
  } as unknown as WebSocket;
  return { socket, sent };
}

describe('NMH bridge heartbeat', () => {
  it('연결 직후 한 번, 이후 주기적으로 bridge.ping을 보낸다', () => {
    vi.useFakeTimers();
    try {
      const { socket, sent } = fakeSocket();
      const hb = startBridgeHeartbeat(socket, { intervalMs: 1000, timeoutMs: 3000 });
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ v: 1, type: 'bridge.ping', seq: 1 });

      vi.advanceTimersByTime(2000);
      expect(sent.map((ping) => ping.seq)).toEqual([1, 2, 3]);
      hb.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('pong이 없으면 연결당 한 번 알리고, pong이 오면 다시 감시한다', () => {
    vi.useFakeTimers();
    try {
      const { socket } = fakeSocket();
      const onStale = vi.fn();
      const hb = startBridgeHeartbeat(socket, { intervalMs: 1000, timeoutMs: 3000, onStale });

      vi.advanceTimersByTime(3000);
      expect(onStale).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1000);
      expect(onStale).toHaveBeenCalledTimes(1);

      // 계속 pong이 없어도 같은 연결에서 반복 경고하지 않는다.
      vi.advanceTimersByTime(3000);
      expect(onStale).toHaveBeenCalledTimes(1);

      hb.notePong();
      vi.advanceTimersByTime(4000);
      expect(onStale).toHaveBeenCalledTimes(2);
      hb.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('닫힌 소켓에는 ping을 보내지 않는다', () => {
    const { socket, sent } = fakeSocket(WebSocket.CLOSED);
    const hb = startBridgeHeartbeat(socket, { intervalMs: 1000, timeoutMs: 3000 });
    hb.sendPing();
    expect(sent).toHaveLength(0);
    hb.stop();
  });
});
