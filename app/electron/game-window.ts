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

/**
 * 캡처 공백이 곧 복귀할 수 있는 일시정지인지 판정한다.
 *
 * macOS는 최소화된 게임 창을 잠시 뒤 창 목록에서 제거하면서 `window_lost`를
 * 보낸다. 게임 프로세스가 살아 있으면 이 소실도 일시정지 후보로 보고 지도
 * 열림 상태와 보존 포즈를 유지한다. 진짜 창 소실이면 엔진이 곧
 * detection(map_open=false)을 보내므로 상태는 그때 정리된다. 게임
 * 프로세스가 실제로 종료됐으면 일시정지가 아니므로 즉시 초기화한다.
 */
export function isTransientWindowLoss(
  state: { minimized: boolean; reason?: string | null },
  opts: { suspended: boolean; processAlive: boolean },
): boolean {
  if (!opts.processAlive) return false;
  if (state.minimized) return true;
  const reason = state.reason ?? '';
  if (reason === 'window_lost') return true;
  if (['minimized', 'not_visible', 'inactive', 'empty_rect'].includes(reason)) return true;
  return opts.suspended;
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
