// HoYoLAB 창 상태 변경 시 트레이 메뉴 갱신 요청(의존성 역전용 leaf).
type TrayRefreshHandler = () => void;
let trayRefreshHandler: TrayRefreshHandler | null = null;

export function setTrayMenuRefreshHandler(handler: TrayRefreshHandler | null): void {
  trayRefreshHandler = handler;
}

export function requestTrayMenuRefresh(): void {
  trayRefreshHandler?.();
}
