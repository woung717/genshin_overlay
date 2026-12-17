// HoYoLAB 페이지 로그인 계정 탐지(사이트 SDK → 지도 API → Vuex 폴백).
import { ACCOUNT_TTL_MS, APP_SN, LANG, USER_BASE, fetchJson, isRecord, summarizePayload } from './core';
import type { Account } from './types';

let accountCache: { at: number; value: Account | null } | null = null;
let accountDiagnostic = '';

export function getAccountDiagnostic(): string {
  return accountDiagnostic;
}

export function invalidateAccount(): void {
  accountCache = null;
}

function collectAccountCandidates(payload: Record<string, unknown>): unknown[] {
  const candidates: unknown[] = [];
  if (isRecord(payload.user_info)) candidates.push(payload.user_info);
  if (isRecord(payload.data)) {
    candidates.push(payload.data);
    if (isRecord(payload.data.user_info)) candidates.push(payload.data.user_info);
    if (isRecord(payload.data.user)) candidates.push(payload.data.user);
  }
  candidates.push(payload);
  return candidates;
}

function accountFromCandidate(item: unknown): Account | null {
  if (!isRecord(item)) return null;
  const raw = item.uid ?? item.id ?? item.account_id;
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const account = String(raw).trim();
  if (!account || account === '0' || account.length > 128) return null;
  const nickname = typeof item.nickname === 'string' ? item.nickname.slice(0, 80) : null;
  return { account, account_name: nickname };
}

function extractAccount(payload: unknown): Account | null {
  if (!isRecord(payload)) return null;
  for (const item of collectAccountCandidates(payload)) {
    const found = accountFromCandidate(item);
    if (found) return found;
  }
  return null;
}

async function readAccountFromSdk(diag: string[]): Promise<Account | null> {
  try {
    const globalWindow = window as unknown as {
      communityInit?: { getUserInfo?: (options: { environment: string }) => Promise<unknown> | unknown };
      communityInitSea?: { getUserInfo?: (options: { environment: string }) => Promise<unknown> | unknown };
    };
    const communityInit = globalWindow.communityInit ?? globalWindow.communityInitSea;
    if (!communityInit || typeof communityInit.getUserInfo !== 'function') {
      diag.push('sdk:missing');
      return null;
    }
    const payload = await communityInit.getUserInfo({ environment: 'production' });
    const found = extractAccount(payload);
    diag.push(`sdk:${found ? 'ok' : 'null'}:${summarizePayload(payload)}`);
    return found;
  } catch (error) {
    diag.push(`sdk:error:${String(error).slice(0, 80)}`);
    return null;
  }
}

async function readAccountFromApi(diag: string[]): Promise<Account | null> {
  try {
    const data = await fetchJson<unknown>(`${USER_BASE}/v1/user/info?app_sn=${APP_SN}&lang=${LANG}`);
    const found = extractAccount(data);
    diag.push(`api:${found ? 'ok' : 'null'}:${summarizePayload(data)}`);
    return found;
  } catch (error) {
    diag.push(`api:error:${String(error).slice(0, 80)}`);
    return null;
  }
}

function readAccountFromVuex(diag: string[]): Account | null {
  try {
    let loginStatus: unknown = null;
    for (const selector of ['#root', '#app']) {
      const root = document.querySelector(selector) as (Element & {
        __vue__?: { $store?: { state?: { userInfo?: Record<string, unknown> } } };
      }) | null;
      const info = root?.__vue__?.$store?.state?.userInfo;
      if (info) loginStatus = info.loginStatus;
      if (info && info.loginStatus !== 0) {
        const found = extractAccount({ user_info: info });
        diag.push(`vuex:${found ? 'ok' : 'null'}:loginStatus=${String(loginStatus)}`);
        return found;
      }
    }
    diag.push(`vuex:null:loginStatus=${String(loginStatus)}`);
  } catch (error) {
    diag.push(`vuex:error:${String(error).slice(0, 80)}`);
  }
  return null;
}

export async function getAccount(force = false): Promise<Account | null> {
  // 로그인 직후(팝업 OAuth 등) 캐시된 null이 오래 남지 않도록 빈 결과는 짧게만 캐시한다.
  const ttl = accountCache?.value ? ACCOUNT_TTL_MS : 2000;
  if (!force && accountCache && Date.now() - accountCache.at < ttl) return accountCache.value;
  const diag: string[] = [];

  // 1) 사이트 계정 SDK. 이미 로그인된 페이지에서 가장 정확한 경로다.
  let found = await readAccountFromSdk(diag);
  // 2) 지도 API의 로그인 사용자 정보. 게스트면 retcode != 0.
  if (!found) found = await readAccountFromApi(diag);
  // 3) Vuex 스토어 폴백. 사이트 개편에 대비한 읽기 전용 경로다.
  if (!found) found = readAccountFromVuex(diag);

  accountDiagnostic = diag.join(' | ');
  accountCache = { at: Date.now(), value: found };
  return found;
}

/** 페이지 새로고침 직후 로그인 SDK/쿠키가 준비되기 전에 null이 나올 수 있어 짧게 재시도한다. */
export async function getAccountReliable(force = false, attempts = 3, delayMs = 500): Promise<Account | null> {
  let account = await getAccount(force);
  for (let attempt = 1; !account && attempt < attempts; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    account = await getAccount(true);
  }
  return account;
}
