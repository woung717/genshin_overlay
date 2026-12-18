// GitHub Release 태그/버전 비교 순수 로직.
// - Electron에 의존하지 않아 단위 테스트에서 그대로 쓸 수 있다.
// - 세미버전 코어 숫자와 프리릴리스 식별자를 규칙에 맞게 비교한다.

interface ParsedVersion {
  nums: number[];
  pre: string;
}

/** `v0.1.31`, `0.1.31`, `0.1.31-beta.1` 등을 파싱한다. 형식이 아니면 null. */
export function parseVersion(value: string): ParsedVersion | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().replace(/^v/i, '');
  const dash = trimmed.indexOf('-');
  const core = dash >= 0 ? trimmed.slice(0, dash) : trimmed;
  const pre = dash >= 0 ? trimmed.slice(dash + 1) : '';
  if (dash >= 0 && !pre) return null;
  const parts = core.split('.');
  if (parts.length === 0 || parts.some((p) => !/^\d+$/.test(p))) return null;
  if (pre && pre.split('.').some((part) => !part || !/^[0-9A-Za-z-]+$/.test(part))) return null;
  return { nums: parts.map((p) => Number(p)), pre };
}

function comparePrereleaseIdentifiers(a: string, b: string): number {
  const left = a.split('.');
  const right = b.split('.');
  const len = Math.max(left.length, right.length);
  for (let i = 0; i < len; i += 1) {
    if (i >= left.length) return -1;
    if (i >= right.length) return 1;
    const l = left[i];
    const r = right[i];
    const lNumeric = /^\d+$/.test(l);
    const rNumeric = /^\d+$/.test(r);
    if (lNumeric && rNumeric) {
      const diff = Number(l) - Number(r);
      if (diff !== 0) return diff > 0 ? 1 : -1;
      continue;
    }
    if (lNumeric) return -1;
    if (rNumeric) return 1;
    if (l !== r) return l < r ? -1 : 1;
  }
  return 0;
}

/**
 * 버전 비교: a > b면 1, a < b면 -1, 같으면 0. 파싱 실패 시 0(업데이트 없음)으로 본다.
 * 프리릴리스는 정식 버전보다 낮게 본다(0.1.31-beta < 0.1.31). 세미버전 규칙에 따라
 * 숫자 식별자는 수치로, 나머지는 사전순으로 비교한다(beta.2 < beta.10).
 */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return 0;
  const len = Math.max(pa.nums.length, pb.nums.length);
  for (let i = 0; i < len; i += 1) {
    const diff = (pa.nums[i] ?? 0) - (pb.nums[i] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  if (pa.pre === pb.pre) return 0;
  if (!pa.pre) return 1;
  if (!pb.pre) return -1;
  return comparePrereleaseIdentifiers(pa.pre, pb.pre);
}

export function isUpdateAvailable(current: string, latestTagOrVersion: string): boolean {
  return compareVersions(latestTagOrVersion, current) > 0;
}
