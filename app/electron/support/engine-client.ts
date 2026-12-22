// Python 엔진과의 루프백 통신. 엔진(서버) → 앱(WS 클라이언트).
// - 인증: 접속 후 첫 메시지로 token을 전송, 인증 실패 시 서버가 연결을 끊는다.
// - 메시지는 protocol.ts의 검증기만 통과한다.
import WebSocket from 'ws';
import type { EngineCommand, EngineMessage, ConfigureCommand } from '../data/protocol/protocol';
import { validateEngineMessage, PROTOCOL_VERSION } from '../data/protocol/protocol';

export type EngineClientLogger = (level: 'info' | 'warn' | 'error', message: string) => void;

export interface EngineClientOptions {
  url: string;
  token: string;
  appRoot?: string;
  logger?: EngineClientLogger;
  onMessage: (msg: EngineMessage) => void;
}

export class EngineClient {
  private ws?: WebSocket;
  private opts: EngineClientOptions;
  private commandQueue: EngineCommand[] = [];
  private authed = false;
  private reconnectTimer?: NodeJS.Timeout;
  private closed = false;

  constructor(opts: EngineClientOptions) {
    this.opts = opts;
    this.connect();
  }

  setUrl(url: string, token: string): void {
    // 포트가 확정되면 다시 연결 시도.
    if (this.opts.url === url && this.ws && this.authed) return;
    this.opts.url = url;
    this.opts.token = token;
    this.closed = false;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.ws) this.ws.close();
  }

  close(): void {
    this.closed = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.ws?.close();
  }

  get connected(): boolean {
    return this.authed && this.ws?.readyState === WebSocket.OPEN;
  }

  private log(level: 'info' | 'warn' | 'error', message: string): void {
    this.opts.logger?.(level, message);
  }

  private connect(): void {
    if (this.closed) return;
    const ws = new WebSocket(this.opts.url, { handshakeTimeout: 5000 });
    this.ws = ws;
    ws.on('open', () => {
      this.log('info', 'engine ws 연결');
      ws.send(JSON.stringify({ auth: this.opts.token }));
    });
    ws.on('message', (data: WebSocket.RawData) => {
      const text = String(data);
      if (!this.authed) {
        // 인증 응답 {auth_ok:true}
        try {
          const j = JSON.parse(text) as { auth_ok?: boolean };
          if (j.auth_ok === true) {
            this.authed = true;
            for (const cmd of this.commandQueue) ws.send(JSON.stringify(cmd));
            this.commandQueue.length = 0;
          }
          return;
        } catch {
          this.log('warn', '인증 응답 파싱 실패');
          return;
        }
      }
      this.handleData(text);
    });
    ws.on('error', (e: Error) => this.log('warn', `engine ws 오류: ${e.message}`));
    ws.on('close', () => {
      this.authed = false;
      if (this.closed) return;
      this.log('info', 'engine ws 종료. 1초 후 재시도');
      this.reconnectTimer = setTimeout(() => this.connect(), 1000);
    });
  }

  private handleData(raw: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.log('warn', 'JSON 파싱 실패');
      return;
    }
    const v = validateEngineMessage(parsed);
    if (!v.ok) {
      this.log('warn', `engine 메시지 검증 실패: ${v.reason}`);
      return;
    }
    this.opts.onMessage(v.value);
  }

  private send(cmd: unknown): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify(cmd));
  }

  command(...cmds: EngineCommand[]): void {
    if (!this.authed) {
      this.commandQueue.push(...cmds);
      return;
    }
    for (const c of cmds) this.send(c);
  }

  configure(config: ConfigureCommand['config']): void {
    const command: ConfigureCommand = { v: PROTOCOL_VERSION, type: 'app.configure', config };
    this.command(command);
  }

  setSource(source: 'window' | 'fixture', window_title_hint?: string, fixture_key?: string): void {
    this.command({ v: PROTOCOL_VERSION, type: 'app.set_source', source, window_title_hint, fixture_key });
  }

  startCapture(source: 'window' | 'fixture'): void {
    this.command({ v: PROTOCOL_VERSION, type: 'app.start_capture', source });
  }
  stopCapture(): void { this.command({ v: PROTOCOL_VERSION, type: 'app.stop_capture' }); }
  invalidateView(): void { this.command({v:PROTOCOL_VERSION,type:'app.invalidate_view'}); }
  setMasks(rects: import('../data/protocol/protocol').RectF[]): void { this.command({ v: PROTOCOL_VERSION, type: 'app.set_masks', rects }); }
  setMapIcons(enabled: boolean): void { this.command({ v: PROTOCOL_VERSION, type: 'app.set_map_icons', enabled }); }
  setMinimapSelfCheck(enabled: boolean, interval_s = 5): void {
    this.command({ v: PROTOCOL_VERSION, type: 'app.minimap_self_check', enabled, interval_s });
  }
  setMinimapFps(fps: number): void {
    this.command({ v: PROTOCOL_VERSION, type: 'app.set_minimap_fps', fps });
  }
  setLayer(mode: 'auto' | 'surface' | 'floor', floor_id: number | null = null, map_id: number | null = null): void {
    this.command({ v: PROTOCOL_VERSION, type: 'app.set_layer', mode, floor_id, map_id });
  }

  setMinimapAnchor(snapshot: Omit<import('../data/protocol/protocol').MinimapAnchorCommand, 'v' | 'type'>): void {
    this.command({ v: PROTOCOL_VERSION, type: 'app.minimap_anchor', ...snapshot });
  }

  clearMinimapPlaces(): void {
    this.command({ v: PROTOCOL_VERSION, type: 'app.minimap_place_clear' });
  }

  listWindows(): void {
    this.command({ v: PROTOCOL_VERSION, type: 'app.list_windows' });
  }

  selectWindow(pid: number, title: string, window_id?: string): void {
    this.command({ v: PROTOCOL_VERSION, type: 'app.select_window', pid, title, window_id });
  }

  ping(): void {
    this.command({ v: PROTOCOL_VERSION, type: 'app.ping', t: Date.now() });
  }

  shutdown(): void {
    this.command({ v: PROTOCOL_VERSION, type: 'app.shutdown' });
  }
}
