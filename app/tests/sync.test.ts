// HoYoLAB 동기화 제어 로직(mock bridge 검증: 실계정·브라우저는 건드리지 않는다).\frac
import { describe, expect, it, beforeEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, type Db } from '../electron/db';
import { Persist } from '../electron/persist';
import { HoYoSync, parseReusableSnapshot, randomNonce } from '../electron/hoyolab';

const TMP = mkdtempSync(path.join(os.tmpdir(), 'genshin-overlay-sync-'));

function setup(): { sync: HoYoSync; persist: Persist; db: Db; sent: unknown[] } {
  const dbFile = path.join(TMP, `${randomNonce()}.sqlite3`);
  rmSync(dbFile, { force: true });
  const db = openDb(TMP, 'test-root', { dbFile });
  const persist = new Persist(db);
  const sync = new HoYoSync(persist, db);
  const sent: unknown[] = [];
  sync.setBridge((msg) => sent.push(JSON.parse(JSON.stringify(msg))));
  return { sync, persist, db, sent };
}

describe('sync: query semantics', () => {
  let h: ReturnType<typeof setup>;
  beforeEach(() => { h = setup(); });

  it('읽기 성공 + complete 스냅샷은 remote_snapshot으로 유지된다', async () => {
    void h.persist.upsertMarkers([{ map_id: 2, point_id: 107135, label_id: 46, area_id: 16, x: 100, y: 100, floor_id: null, group_id: null, source: 'bundled' }]);
    const promise = h.sync.refreshRemote(2, null);
    await new Promise((r) => setTimeout(r, 10));
    expect(h.sent.length).toBe(1);
    const q = h.sent[0] as { type: string; query_id: string; map_id: number; bbox: unknown };
    expect(q.type).toBe('hoyolab.query');
    expect(q.map_id).toBe(2);
    // 앱 → 브리지 응답 (사용자 연구 기록과 동일한 필드)
    h.sync.onBridgeMessage({
      v: 1, type: 'hoyolab.query_response', query_id: q.query_id, ok: true,
      markers: [{ point_id: 107135, label_id: 46, x: 100, y: 100, floor_id: null, area_id: 16 }],
      collected: [107135], complete: true, account: '계정표시', page_map_id: 2,
    });
    const r = await promise;
    expect(r?.ok).toBe(true);
    const st = h.sync.status;
    expect(st.state).toBe('ready');
    expect(st.account_known).toBe(true);
    expect(st.page_map_id).toBe(2);
  });

  it('불완전한 목록(complete=false)은 interval 경고로 표시된다', async () => {
    const promise = h.sync.refreshRemote(2, null);
    await new Promise((r) => setTimeout(r, 10));
    const q = h.sent[0] as { query_id: string };
    h.sync.onBridgeMessage({ v: 1, type: 'hoyolab.query_response', query_id: q.query_id, ok: true, markers: [], collected: [107135], complete: false, account: 'u' });
    await promise;
    expect(h.sync.status.interval_missing).not.toBeNull();
  });

  it('계정 식별 불가 시 원격 쓰기 차단(큐 유지, 상태 표시)', async () => {
    const promise = h.sync.refreshRemote(2, null);
    await new Promise((r) => setTimeout(r, 10));
    const q = h.sent[0] as { query_id: string };
    h.sync.onBridgeMessage({ v: 1, type: 'hoyolab.query_response', query_id: q.query_id, ok: true, markers: [], collected: [], complete: true, account: null });
    await promise;
    expect(h.sync.status.account_known).toBe(false);
    // 수집 변경 발생 → 큐 적재 시도 (계정 null이라 앱이 큐에 넣지 않음)
    void h.persist.upsertMarkers([{ map_id: 2, point_id: 1, label_id: 46, area_id: 16, x: 1, y: 1, floor_id: null, group_id: null, source: 'bundled' }]);
    h.persist.applyCollected(2, [{ point_id: 1, collected: true }]);
    h.persist.enqueue(null, 2, [{ point_id: 1, action: 'mark' }]);
    const n = await h.sync.flushPending();
    expect(n).toBe(0);
    expect(h.sync.status.state).toBe('account_unknown');
    expect(h.sync.status.last_error).toContain('계정 식별 불가');
    // 쓰기 시도 전송이 없어야 한다
    expect(h.sent.filter((m) => (m as { type?: string }).type === 'hoyolab.write')).toHaveLength(0);
  });

  it('쓰기 성공 + verified 성공 복수 요소 반영 + 미검증 시 pending으로 재시도', async () => {
    void h.persist.upsertMarkers([{ map_id: 2, point_id: 42, label_id: 46, area_id: 16, x: 1, y: 1, floor_id: null, group_id: null, source: 'bundled' }]);
    // 원격 상태 읽고 계정 식별까지 성공
    const p1 = h.sync.refreshRemote(2, null);
    await new Promise((r) => setTimeout(r, 10));
    h.sync.onBridgeMessage({ v: 1, type: 'hoyolab.query_response', query_id: (h.sent[0] as { query_id: string }).query_id, ok: true, markers: [], collected: [], complete: true, account: 'acct' });
    await p1;
    // Explicitly linked mock profile; a local-only profile must never write remotely.
    (h.persist as unknown as {db: import('../electron/db').Db}).db.prepare("UPDATE profiles SET kind='sync',account_id='acct' WHERE id=?").run(h.persist.profileId);
    // 쓰기 발생
    h.persist.applyCollected(2, [{ point_id: 42, collected: true }]);
    h.persist.enqueue('acct', 2, [{ point_id: 42, action: 'mark' }]);
    const flushed = h.sync.flushPending();
    await new Promise((r) => setTimeout(r, 10));
    const write = h.sent.filter((m) => (m as { type?: string }).type === 'hoyolab.write')[0] as { request_id: string; ops: unknown[] };
    expect(write).toBeDefined();
    expect(write.ops).toEqual([{ point_id: 42, action: 'mark' }]);
    // 실패 → 검증 실패 재시도 준비(pending)
    h.sync.onBridgeMessage({ v: 1, type: 'hoyolab.write_response', request_id: write.request_id, ok: true, verified: false, unverified_reason: '재조회 불일치' });
    await flushed;
    expect(h.persist.pendingOps('acct')).toHaveLength(1);
  });

  it('큐의 오래된 action보다 현재 로컬 수집 상태를 우선해 한 포인트만 보낸다', async () => {
    // 원격 상태 읽고 계정 식별까지 성공
    const p1 = h.sync.refreshRemote(2, null);
    await new Promise((r) => setTimeout(r, 10));
    h.sync.onBridgeMessage({ v: 1, type: 'hoyolab.query_response', query_id: (h.sent[0] as { query_id: string }).query_id, ok: true, markers: [], collected: [], complete: true, account: 'acct' });
    await p1;
    (h.persist as unknown as {db: import('../electron/db').Db}).db.prepare("UPDATE profiles SET kind='sync',account_id='acct' WHERE id=?").run(h.persist.profileId);
    // 로컬은 '수집'인데 예전 큐에는 unmark가 남아 있는 상황.
    h.persist.applyCollected(2, [{ point_id: 42, collected: true }]);
    h.persist.enqueue('acct', 2, [{ point_id: 42, action: 'unmark' }]);

    const flushed = h.sync.flushPending();
    await new Promise((r) => setTimeout(r, 10));
    const write = h.sent.filter((m) => (m as { type?: string }).type === 'hoyolab.write')[0] as { request_id: string; ops: unknown[] };
    expect(write.ops).toEqual([{ point_id: 42, action: 'mark' }]);
    h.sync.onBridgeMessage({
      v: 1, type: 'hoyolab.write_response', request_id: write.request_id, ok: true, verified: true,
      results: [{ point_id: 42, action: 'mark', ok: true }],
    });
    await flushed;
    expect(h.persist.pendingOps('acct')).toHaveLength(0);
    const row = (h.persist as unknown as {db: import('../electron/db').Db}).db
      .prepare('SELECT action,state FROM sync_queue ORDER BY id DESC LIMIT 1').get() as { action: string; state: string };
    expect(row).toEqual({ action: 'mark', state: 'done' });
  });

  it('한 포인트 검증 실패가 같은 배치의 성공 항목을 pending으로 되돌리지 않는다', async () => {
    const p1 = h.sync.refreshRemote(2, null);
    await new Promise((r) => setTimeout(r, 10));
    h.sync.onBridgeMessage({ v: 1, type: 'hoyolab.query_response', query_id: (h.sent[0] as { query_id: string }).query_id, ok: true, markers: [], collected: [], complete: true, account: 'acct' });
    await p1;
    (h.persist as unknown as {db: import('../electron/db').Db}).db.prepare("UPDATE profiles SET kind='sync',account_id='acct' WHERE id=?").run(h.persist.profileId);
    h.persist.applyCollected(2, [{ point_id: 1, collected: true }, { point_id: 2, collected: true }]);
    h.persist.enqueue('acct', 2, [{ point_id: 1, action: 'mark' }, { point_id: 2, action: 'mark' }]);

    const flushed = h.sync.flushPending();
    await new Promise((r) => setTimeout(r, 10));
    const write = h.sent.filter((m) => (m as { type?: string }).type === 'hoyolab.write')[0] as { request_id: string; ops: unknown[] };
    expect(write.ops).toHaveLength(2);
    h.sync.onBridgeMessage({
      v: 1, type: 'hoyolab.write_response', request_id: write.request_id, ok: true, verified: false,
      unverified_reason: '한 포인트만 불일치',
      results: [
        { point_id: 1, action: 'mark', ok: true },
        { point_id: 2, action: 'mark', ok: false },
      ],
    });
    await flushed;
    // 성공한 1번은 완료, 실패한 2번만 다음 배치에 남는다.
    expect(h.persist.pendingOps('acct').map((op) => op.point_id)).toEqual([2]);
  });

  it('쓰기 응답을 기다리는 동안 들어온 flush는 새 요청을 겹쳐 보내지 않는다', async () => {
    const p1 = h.sync.refreshRemote(2, null);
    await new Promise((r) => setTimeout(r, 10));
    h.sync.onBridgeMessage({ v: 1, type: 'hoyolab.query_response', query_id: (h.sent[0] as { query_id: string }).query_id, ok: true, markers: [], collected: [], complete: true, account: 'acct' });
    await p1;
    (h.persist as unknown as {db: import('../electron/db').Db}).db.prepare("UPDATE profiles SET kind='sync',account_id='acct' WHERE id=?").run(h.persist.profileId);
    h.persist.applyCollected(2, [{ point_id: 1, collected: true }]);
    h.persist.enqueue('acct', 2, [{ point_id: 1, action: 'mark' }]);

    const first = h.sync.flushPending();
    await new Promise((r) => setTimeout(r, 10));
    expect(await h.sync.flushPending()).toBe(0);
    const writes = h.sent.filter((m) => (m as { type?: string }).type === 'hoyolab.write');
    expect(writes).toHaveLength(1);
    h.sync.onBridgeMessage({ v: 1, type: 'hoyolab.write_response', request_id: (writes[0] as { request_id: string }).request_id, ok: true, verified: true });
    await first;
    expect(h.persist.pendingOps('acct')).toHaveLength(0);
  });

  it('offline(connection 없음)에서도 로컬 상태는 유지된다', () => {
    h.sync.clearBridge();
    void h.persist.upsertMarkers([{ map_id: 2, point_id: 3, label_id: 46, area_id: 1, x: 1, y: 1, floor_id: null, group_id: null, source: 'bundled' }]);
    h.persist.applyCollected(2, [{ point_id: 3, collected: true }]);
    expect(h.persist.getCollected(2).has(3)).toBe(true);
    expect(h.sync.status.state).toBe('disconnected');
  });
});

describe('sync: account connection and remote apply', () => {
  let h: ReturnType<typeof setup>;
  beforeEach(() => { h = setup(); });

  it('지도 데이터 없이 계정만 확인하고, 연결된 계정으로 프로필을 표시한다', async () => {
    const pending = h.sync.fetchAccount();
    await new Promise((r) => setTimeout(r, 10));
    const request = h.sent[0] as { type: string; query_id: string; nonce: string; map_id?: number };
    expect(request).toMatchObject({ type: 'hoyolab.account' });
    expect(request.map_id).toBeUndefined();
    h.sync.onBridgeMessage({
      v: 1, type: 'hoyolab.account_response', query_id: request.query_id,
      ok: true, account: '12345', account_name: '여행자', page_map_id: 7,
    });
    const result = await pending;
    expect(result?.account).toBe('12345');
    expect(h.sync.status).toMatchObject({
      account: '12345', account_name: '여행자', account_known: true, page_map_id: 7,
    });
    expect(h.sync.pageMapId).toBe(7);
    // 계정 연결은 별도 버튼 동작이며 기록을 자동으로 바꾸지 않는다.
    expect(h.persist.profile().kind).toBe('local');
    h.persist.linkProfile('12345');
    expect(h.persist.profile()).toMatchObject({ kind: 'sync', account_id: '12345' });
  });

  it('원격 덮어쓰기는 완전 스냅샷의 차이만 적용하고 즐겨찾기를 보존한다', () => {
    h.persist.upsertMarkers([
      { map_id: 2, point_id: 1, label_id: 46, area_id: 16, x: 1, y: 1, floor_id: null, group_id: null, source: 'bundled' },
      { map_id: 2, point_id: 2, label_id: 46, area_id: 16, x: 2, y: 2, floor_id: null, group_id: null, source: 'bundled' },
    ]);
    h.persist.applyCollected(2, [{ point_id: 1, collected: true }, { point_id: 2, collected: false }]);
    h.persist.applyFavorites(2, [{ point_id: 2, favorite: true }]);
    h.persist.linkProfile('acct');
    const result = h.persist.replaceCollectedFromRemote(2, 'acct', [2]);
    expect(result.changed).toBe(2);
    expect(h.persist.getCollected(2)).toEqual(new Set([2]));
    expect(h.persist.getFavorites(2)).toEqual(new Set([2]));
  });
});

describe('sync: browser map focus', () => {
  it('게임에서 계산한 HoYoLAB 좌표를 focus 요청으로 보내고 페이지 응답을 기다린다', async () => {
    const h = setup();
    const focus = h.sync.focusRemote(2, -3607, -7051);
    expect(focus).not.toBeNull();
    expect(h.sent.at(-1)).toMatchObject({
      v: 1, type: 'hoyolab.focus', map_id: 2, x: -3607, y: -7051,
    });
    const request = h.sent.at(-1) as { request_id: string };
    h.sync.onBridgeMessage({ v: 1, type: 'hoyolab.focus_response', request_id: request.request_id, ok: true, via: 'map' });
    await expect(focus).resolves.toMatchObject({ ok: true, via: 'map' });
    expect(h.sync.status.last_error).toBeNull();
  });

  it('브리지가 없으면 focus 요청을 만들지 않는다', () => {
    const h = setup();
    h.sync.clearBridge();
    expect(h.sync.focusRemote(2, 0, 0)).toBeNull();
  });
});

describe('parseReusableSnapshot: diff 스냅샷 재사용 검증', () => {
  const NOW = 1_700_000_000_000;
  const good = { mapId: 2, account: 'acct', collected: [101, 102], at: NOW - 1000 };

  it('같은 계정의 신선한 스냅샷은 재사용한다', () => {
    expect(parseReusableSnapshot(good, 'acct', NOW)).toEqual({
      mapId: 2, account: 'acct', collected: [101, 102], at: NOW - 1000,
    });
  });

  it('계정이 다르거나 형식이 어긋나면 거절한다(fail closed)', () => {
    expect(parseReusableSnapshot(good, 'other', NOW)).toBeNull();
    expect(parseReusableSnapshot(null, 'acct', NOW)).toBeNull();
    expect(parseReusableSnapshot({ ...good, mapId: 0 }, 'acct', NOW)).toBeNull();
    expect(parseReusableSnapshot({ ...good, mapId: '2' }, 'acct', NOW)).toBeNull();
    expect(parseReusableSnapshot({ ...good, collected: [101, 0] }, 'acct', NOW)).toBeNull();
    expect(parseReusableSnapshot({ ...good, collected: '101' }, 'acct', NOW)).toBeNull();
    expect(parseReusableSnapshot({ ...good, at: 'x' }, 'acct', NOW)).toBeNull();
    expect(parseReusableSnapshot({ ...good, at: undefined }, 'acct', NOW)).toBeNull();
  });

  it('120초를 넘은(또는 미래로 크게 치우친) 스냅샷은 거절한다', () => {
    expect(parseReusableSnapshot({ ...good, at: NOW - 120_001 }, 'acct', NOW)).toBeNull();
    expect(parseReusableSnapshot({ ...good, at: NOW - 119_999 }, 'acct', NOW)).not.toBeNull();
    expect(parseReusableSnapshot({ ...good, at: NOW + 6000 }, 'acct', NOW)).toBeNull();
    // 클록 오차 허용 범위(5초) 안의 미래 값은 받는다.
    expect(parseReusableSnapshot({ ...good, at: NOW + 4000 }, 'acct', NOW)).not.toBeNull();
  });

  it('빈 collected 목록은 유효하다(변경 없음 확인 직후의 정상 상태)', () => {
    expect(parseReusableSnapshot({ ...good, collected: [] }, 'acct', NOW)).toEqual({
      mapId: 2, account: 'acct', collected: [], at: NOW - 1000,
    });
  });
});

describe('sync: 타임아웃 settle 보장 (log 실패에도 대기가 붙잡히지 않는다)', () => {
  // Windows 실기에서 '브라우저 확장 응답 대기 중…'이 100초를 넘긴 사례에 대비한다.
  // log()는 동기 SQLite 쓰기라 잠금·디스크 오류로 던질 수 있는데, 타임아웃 콜백이
  // resolve보다 먼저 기록하다 throw하면 promise가 영원히 settle하지 않았다.
  let h: ReturnType<typeof setup>;
  beforeEach(() => { h = setup(); });

  it('app_log 기록이 실패해도 원격 조회 타임아웃은 null을 돌려준다', async () => {
    vi.useFakeTimers();
    try {
      const promise = h.sync.refreshRemote(2, null);
      expect(h.sent.length).toBe(1); // 요청은 이미 나갔다
      h.db.exec('DROP TABLE app_log'); // 이후 log()가 throw한다
      await vi.advanceTimersByTimeAsync(25000);
      await expect(promise).resolves.toBeNull();
      expect(h.sync.status.state).toBe('error');
    } finally { vi.useRealTimers(); }
  });

  it('app_log 기록이 실패해도 계정 확인 타임아웃은 null을 돌려준다', async () => {
    vi.useFakeTimers();
    try {
      const promise = h.sync.fetchAccount();
      expect(h.sent.length).toBe(1);
      h.db.exec('DROP TABLE app_log');
      await vi.advanceTimersByTimeAsync(15000);
      await expect(promise).resolves.toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it('정상 상태에서의 타임아웃도 여전히 null을 돌려준다', async () => {
    vi.useFakeTimers();
    try {
      const promise = h.sync.refreshRemote(2, null);
      await vi.advanceTimersByTimeAsync(25000);
      await expect(promise).resolves.toBeNull();
    } finally { vi.useRealTimers(); }
  });
});

describe('sync: 지도 표시 항목(마커 종류 필터) 읽기·적용', () => {
  let h: ReturnType<typeof setup>;
  beforeEach(() => { h = setup(); });

  it('지도 표시 항목 읽기: labels 요청을 보내고 leaf/그룹 상태를 그대로 돌려준다', async () => {
    const promise = h.sync.readLabelFilters();
    await new Promise((r) => setTimeout(r, 10));
    expect(h.sent).toHaveLength(1);
    const msg = h.sent[0] as { type: string; query_id: string; nonce: string };
    expect(msg.type).toBe('hoyolab.labels');
    expect(typeof msg.query_id).toBe('string');
    expect(typeof msg.nonce).toBe('string');
    h.sync.onBridgeMessage({
      v: 1, type: 'hoyolab.labels_response', query_id: msg.query_id, ok: true,
      labels: [{ label_id: 46, visible: true }, { label_id: 47, visible: false }],
      groups: [{ label_id: 4, visible: false }],
      page_map_id: 2,
    });
    const r = await promise;
    expect(r?.ok).toBe(true);
    expect(r?.labels).toHaveLength(2);
    expect(r?.groups?.[0]).toMatchObject({ label_id: 4, visible: false });
    // 응답에 지도 탭의 현재 지도가 함께 오면 상태를 갱신한다.
    expect(h.sync.pageMapId).toBe(2);
  });

  it('앱 필터 → 지도: 종류별 상태를 filters로 보내고 변경 수를 돌려준다', async () => {
    const promise = h.sync.writeLabelFilters([{ label_id: 46, visible: false }, { label_id: 47, visible: true }]);
    await new Promise((r) => setTimeout(r, 10));
    const msg = h.sent[0] as { type: string; request_id: string; filters: Array<{ label_id: number; visible: boolean }> };
    expect(msg.type).toBe('hoyolab.labels_write');
    expect(msg.filters).toEqual([{ label_id: 46, visible: false }, { label_id: 47, visible: true }]);
    h.sync.onBridgeMessage({
      v: 1, type: 'hoyolab.labels_write_response', request_id: msg.request_id,
      ok: true, considered: 12, changed: 3, page_map_id: 7,
    });
    const r = await promise;
    expect(r?.ok).toBe(true);
    expect(r?.considered).toBe(12);
    expect(r?.changed).toBe(3);
    expect(h.sync.pageMapId).toBe(7);
  });

  it('브리지가 없으면 읽기·적용 모두 null을 돌려준다', async () => {
    h.sync.clearBridge();
    await expect(h.sync.readLabelFilters()).resolves.toBeNull();
    await expect(h.sync.writeLabelFilters([{ label_id: 1, visible: true }])).resolves.toBeNull();
  });

  it('타임아웃은 settle-first로 null을 돌려준다(log 실패와 무관)', async () => {
    vi.useFakeTimers();
    try {
      const promise = h.sync.readLabelFilters();
      expect(h.sent).toHaveLength(1);
      h.db.exec('DROP TABLE app_log');
      await vi.advanceTimersByTimeAsync(20000);
      await expect(promise).resolves.toBeNull();
      const writePromise = h.sync.writeLabelFilters([{ label_id: 1, visible: true }]);
      await vi.advanceTimersByTimeAsync(60000);
      await expect(writePromise).resolves.toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it('표시 선택 변경 이벤트(labels_changed)는 콜백으로 전달하고 page_map_id를 갱신한다', async () => {
    const seen: unknown[] = [];
    h.sync.onLabelsChanged = (msg) => { seen.push(msg); };
    h.sync.onBridgeMessage({
      v: 1, type: 'hoyolab.labels_changed', baseline: true,
      labels: [{ label_id: 46, visible: false }], page_map_id: 7,
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ type: 'hoyolab.labels_changed', baseline: true, page_map_id: 7 });
    expect(h.sync.pageMapId).toBe(7);
  });

  it('알 수 없는 응답 ID는 조용히 무시한다', async () => {
    expect(() => {
      h.sync.onBridgeMessage({ v: 1, type: 'hoyolab.labels_response', query_id: 'l-unknown', ok: true, labels: [] });
      h.sync.onBridgeMessage({ v: 1, type: 'hoyolab.labels_write_response', request_id: 'lw-unknown', ok: false, error: 'x' });
    }).not.toThrow();
  });
});

describe('sync: 마커 말풍선 상세', () => {
  let h: ReturnType<typeof setup>;
  beforeEach(() => { h = setup(); });

  it('point_id로 상세를 요청하고 이미지·설명 응답을 상관시킨다', async () => {
    const promise = h.sync.fetchDetail(4482);
    await new Promise((r) => setTimeout(r, 10));
    const msg = h.sent[0] as { type: string; query_id: string; point_id: number };
    expect(msg).toMatchObject({ type: 'hoyolab.detail', point_id: 4482 });
    h.sync.onBridgeMessage({
      v: 1, type: 'hoyolab.detail_response', query_id: msg.query_id, ok: true,
      point_id: 4482, label_id: 79, content: '바위 슬라임 처치시 평범한 보물상자 획득',
      img: 'https://upload-static.hoyoverse.com/wiki-ys-map/example.png',
    });
    const r = await promise;
    expect(r).toMatchObject({ ok: true, point_id: 4482, label_id: 79 });
    expect(r?.content).toContain('보물상자');
    expect(r?.img).toContain('hoyoverse.com');
  });

  it('브리지가 없거나 ID가 잘못되면 요청을 보내지 않고 null을 돌려준다', async () => {
    await expect(h.sync.fetchDetail(0)).resolves.toBeNull();
    await expect(h.sync.fetchDetail(-1)).resolves.toBeNull();
    h.sync.clearBridge();
    await expect(h.sync.fetchDetail(4482)).resolves.toBeNull();
    expect(h.sent).toHaveLength(0);
  });
});
