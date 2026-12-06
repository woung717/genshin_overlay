// NMH(브라우저 확장) 브리지 heartbeat.
// 앱은 연결 직후부터 주기적으로 bridge.ping을 보내고, 확장은 bridge.pong으로 응답한다.
// 확장은 핑이 일정 시간 도착하지 않으면 Native Host 포트를 스스로 끊고 재연결한다.
// 앱 쪽은 pong이 끊겨도 소켓을 강제로 닫지 않는다(구버전 확장과의 호환). 진단 로그만 남긴다.
import { WebSocket } from 'ws';
import { BRIDGE_PING, HOLDAPP_PROTOCOL, type BridgePing } from './protocol';

export const BRIDGE_PING_INTERVAL_MS = 5000;
export const BRIDGE_PONG_TIMEOUT_MS = 15000;

export interface BridgeHeartbeatOptions {
  intervalMs?: number;
  timeoutMs?: number;
  now?: () => number;
  /** pong이 timeoutMs 이상 없을 때 연결당 한 번 호출된다. */
  onStale?: (elapsedMs: number) => void;
}

export interface BridgeHeartbeat {
  stop(): void;
  notePong(): void;
  sendPing(): void;
  isStale(): boolean;
}

export function startBridgeHeartbeat(socket: WebSocket, options: BridgeHeartbeatOptions = {}): BridgeHeartbeat {
  const intervalMs = options.intervalMs ?? BRIDGE_PING_INTERVAL_MS;
  const timeoutMs = options.timeoutMs ?? BRIDGE_PONG_TIMEOUT_MS;
  const now = options.now ?? Date.now;
  let seq = 0;
  let lastPongAt = now();
  let staleReported = false;

  const sendPing = (): void => {
    if (socket.readyState !== WebSocket.OPEN) return;
    seq += 1;
    const msg: BridgePing = { v: HOLDAPP_PROTOCOL, type: BRIDGE_PING, seq, at: now() };
    try {
      socket.send(JSON.stringify(msg));
    } catch {
      // close 핸들러가 heartbeat를 정리한다.
    }
  };

  const timer = setInterval(() => {
    if (socket.readyState !== WebSocket.OPEN) return;
    const elapsed = now() - lastPongAt;
    if (elapsed > timeoutMs && !staleReported) {
      staleReported = true;
      options.onStale?.(elapsed);
    }
    sendPing();
  }, intervalMs);
  timer.unref?.();

  // 확장이 연결되자마자 heartbeat 기준 시각을 잡을 수 있도록 즉시 한 번 보낸다.
  sendPing();

  return {
    stop: () => clearInterval(timer),
    notePong: () => {
      lastPongAt = now();
      staleReported = false;
    },
    sendPing,
    isStale: () => now() - lastPongAt > timeoutMs,
  };
}
