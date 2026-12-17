// 입력 셀프테스트 공통 체크/상태 조회 도우미.
import { readProbe, sleep } from '../overlay/probe';
import { S } from '../../main-state';
import { matchesClickChord } from '../../input/click-chord';

export function pushInputCheck(name: string, pass: boolean, detail: string): void {
  S.inputChecks.push({ name, pass, detail });
}

export function okRouteCount(): number {
  return S.inputRouteLog.filter((e) => e.ok).length;
}

export async function expectOkDelta(delta: number, name: string): Promise<boolean> {
  const before = okRouteCount();
  await sleep(120);
  const grew = okRouteCount() - before;
  pushInputCheck(name, grew === delta, `mutation +${grew} (기대 +${delta})`);
  return grew === delta;
}

export async function expectCollected(expected: boolean | null, expectedFavorite: boolean | null, name: string): Promise<boolean> {
  const p = await readProbe();
  // 조작 대상(화면내 첫 마커)의 정체로 상태를 읽는다 — store 첫 요소와 DOM 첫 요소가 다른 fixture를 다룬다
  const m = p?.markerAtFirstDom ?? null;
  const ok =
    (expected === null || Boolean(m && m.collected === expected)) &&
    (expectedFavorite === null || Boolean(m && m.favorite === expectedFavorite));
  pushInputCheck(name, ok, `markerAtFirstDom(${m ? `${m.point_id}` : 'n/a'}) collected=${m?.collected} favorite=${m?.favorite} expected(c=${expected}, f=${expectedFavorite})`);
  return ok;
}

export function snapReceiving(note: string): void {
  S.receivingTimeline.push({ at: Date.now(), note, receiving: S.receiving, armed: S.overlayVisible && Date.now() - S.lastModifierAt < 350 && matchesClickChord(S.modifierState, S.overlayChordMask) });
}

export async function readOverlayScript(script: string): Promise<unknown> {
  try {
    return await S.overlay?.webContents.executeJavaScript(script, true);
  } catch {
    return null;
  }
}

export async function readStateGet<T>(): Promise<T | null> {
  const result = await S.overlay?.webContents.executeJavaScript(`window.genshinOverlay.invoke('state:get')`, true);
  return (result ?? null) as T | null;
}

