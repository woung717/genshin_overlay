// fixture/dry-run 모드의 하드 가드: 원격 브라우저 동기화·게임 창 캡처가 절대 실행되지 않게 한다.
// 위반은 log + onBreach 콜백(메인은 app.exit 코드 4)으로 이어진다.
export class FixtureGuard {
  constructor(
    private fixtureMode: boolean,
    private onBreach: (what: string) => void,
  ) {}

  /** fixture 모드에서 소스 'window'·창 선택 등 캡처 경로가 호출되면 위반 */
  denyCapture(what: string): boolean {
    if (!this.fixtureMode) return false;
    this.onBreach(`capture:${what}`);
    return true;
  }

  /** fixture 모드에서 원격(브라우저/NMH) 쿼리·쓰기가 호출되면 위반 */
  denyRemote(what: string): boolean {
    if (!this.fixtureMode) return false;
    this.onBreach(`remote:${what}`);
    return true;
  }

  /** NMH 브리지 연결 자체 금지 여부 */
  denyBridge(what: string): boolean {
    if (!this.fixtureMode) return false;
    this.onBreach(`bridge:${what}`);
    return true;
  }
}
