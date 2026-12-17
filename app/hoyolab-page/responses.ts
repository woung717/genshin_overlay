// 페이지 어댑터 응답 빌더. 앱(hoyolab-manager.ts) 검증기가 기대하는 형태를 그대로 맞춘다.

export function buildDetailErrorResponse(pointId: number, error: unknown): Record<string, unknown> {
  return {
    ok: false,
    ...(Number.isSafeInteger(pointId) && pointId > 0 ? { point_id: pointId } : {}),
    content: '',
    img: null,
    error: String(error),
  };
}

export function buildLabelsErrorResponse(error: unknown, pageMapId: number | null): Record<string, unknown> {
  return {
    ok: false,
    error: String(error),
    labels: [],
    groups: [],
    page_map_id: pageMapId,
  };
}

export function buildLabelsWriteErrorResponse(error: unknown, pageMapId: number | null): Record<string, unknown> {
  return {
    ok: false,
    error: String(error),
    considered: 0,
    changed: 0,
    page_map_id: pageMapId,
  };
}

export function buildAccountErrorResponse(
  error: unknown,
  pageMapId: number | null,
  diagnostic: string,
): Record<string, unknown> {
  return {
    ok: false,
    error: String(error),
    account: null,
    account_name: null,
    page_map_id: pageMapId,
    diagnostic: diagnostic || String(error),
  };
}

export function buildQueryErrorResponse(
  error: unknown,
  pageMapId: number | null,
  accountDiagnostic: string,
): Record<string, unknown> {
  return {
    ok: false,
    error: String(error),
    markers: [],
    collected: [],
    complete: false,
    account: null,
    page_map_id: pageMapId,
    account_diagnostic: accountDiagnostic,
  };
}

export function buildWriteErrorResponse(
  error: unknown,
  account: string | null,
  accountName: string | null,
): Record<string, unknown> {
  return {
    ok: false,
    verified: false,
    account,
    account_name: accountName,
    error: String(error),
  };
}

export function buildApplyMarkedErrorResponse(reason: string, pageMapId: number | null): Record<string, unknown> {
  return {
    ok: false,
    reason,
    page_map_id: pageMapId,
  };
}
