// 게임 창 검색/선택과 컨텐츠 영역 추적은 OS 어댑터(Python 엔진)가 실측하고,
// Electron은 프로토콜 메시지(engine.game_window / engine.game_windows)로 결과만 라우팅한다.
// falha는 engine.status / engine.error로 전달되어 패널 상태와 로그에 표시된다.
import type { EngineClient } from './engine-client';

export interface GameWindowEntry {
  title: string;
  process_name: string;
  pid: number;
  window_id?: string;
  coordinate_space?: 'dip' | 'physical';
  active?: boolean;
  visible: boolean;
  minimized: boolean;
  content_rect: { x: number; y: number; width: number; height: number } | null; // DIP
}

export class GameWindowService {
  private lastList: GameWindowEntry[] = [];
  private listeners = new Set<(l: GameWindowEntry[]) => void>();

  constructor(private engine: () => EngineClient | null) {}

  setList(entries: GameWindowEntry[]): void {
    this.lastList = entries;
    for (const l of this.listeners) l(entries);
  }

  list(): GameWindowEntry[] {
    return this.lastList;
  }

  requestList(): void {
    this.engine()?.listWindows();
  }

  select(pid: number, title: string): void {
    this.engine()?.selectWindow(pid, title);
  }

  onChange(cb: (l: GameWindowEntry[]) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
}
