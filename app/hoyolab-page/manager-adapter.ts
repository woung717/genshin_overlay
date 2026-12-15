// HoYoLAB 관리 창의 MAIN world에 주입되는 페이지 어댑터.
// 앱이 executeJavaScript로 직접 메서드를 호출하며, 로그인 세션으로 상태 읽기/쓰기를 수행한다.
// 쿠키·토큰은 이 페이지 컨텍스트 안에만 존재하고 앱으로 내보내지 않는다.
//
// 인증 경계(research/LIVE_PIN_AND_MAPPING.md §3, §4):
//   - 공개 문서화 API가 없으므로 사용자의 로그인된 페이지 fetch(credentials: include) 경로를 사용.
//   - 쓰기는 페이지가 확인한 계정이 있을 때만 허용하고, 서버 재조회로 검증한다.
//   - 지도 좌표는 공개 point/list를 메모리 캐시한 뒤 현재 bbox로 필터링한다.
(() => {
  if (window.top !== window) return;
  if (location.origin !== 'https://act.hoyolab.com') return;
  const existing = (window as unknown as Record<string, unknown>).__genshinOverlayHoyolabManager as { version?: unknown } | undefined;
  if (existing && existing.version === 1) return;
  // 같은 창에 지도 브리지(__genshinOverlayHoyolab)가 먼저 설치되어 있으면
  // 핀/필터 패널 이벤트 훅과 페이지 이벤트 전송은 브리지 하나만 담당한다.
  const mapBridgePresent = Boolean((window as unknown as Record<string, unknown>).__genshinOverlayHoyolab);

  const APP_SN = 'ys_obc';
  const LANG = 'ko-kr';
  const BASE = 'https://sg-public-api-static.hoyolab.com/common/map_user/ys_obc';
  const USER_BASE = 'https://sg-public-api.hoyolab.com/common/map_user/ys_obc';
  const CACHE_TTL_MS = 15 * 60_000;
  const MARKED_TTL_MS = 15_000;
  const ACCOUNT_TTL_MS = 60_000;
  const DETAIL_TTL_MS = 5 * 60_000;
  const DETAIL_CACHE_MAX = 300;
  const MAX_MARKERS = 8000;
  // 사이트가 쓰기 직후 서버 목록을 다시 읽어 로컬 변경을 덮어쓰는 경우가 있다.
  // 쓰기가 잠잠해진 뒤 한 번 더 서버 목록으로 아이콘을 맞춘다.
  const PAGE_RESYNC_MS = 900;

  interface PointEntry {
    id: number;
    label_id: number;
    area_id: number;
    x_pos: number;
    y_pos: number;
    point_group?: { group_id: number; floor_id: number } | null;
  }
  interface LabelNode { id: number; name: string; children?: LabelNode[] }
  interface Account { account: string; account_name: string | null }
  interface LeafletMap {
    setView(center: [number, number], zoom?: number, options?: { animate?: boolean }): unknown;
    getZoom(): number;
    closePopup?: () => void;
  }
  interface MarkedRecord { point_id: number; label_id: number | null; id: number | null }
  interface MarkedPointState { point_id: number; label_id?: number; id?: number }
  interface VueMarker {
    marked?: boolean;
    options?: { opacity?: number; state?: string };
    setMarkedState(state: 'marked' | 'default', value?: unknown): void;
    closePopup?: () => void;
    isPopupOpen?: () => boolean;
  }
  interface VueLike {
    map?: LeafletMap;
    currentMapId?: number;
    markerList?: Array<{ id?: number; label_id?: number; marker?: VueMarker }>;
    ciLayer?: { throttleReset?: () => void };
    refreshMarkStatus?: () => void;
    $store?: {
      state?: { markPointList?: MarkedPointState[] };
      commit?: (type: string, payload: unknown) => void;
      subscribe?: (fn: (mutation: { type?: string }, state: { markPointList?: MarkedPointState[] }) => void) => unknown;
    };
    $gemit?: (event: string, payload?: unknown) => void;
    $route?: { params?: Record<string, string> };
    $children?: VueLike[];
    $router?: {
      currentRoute?: { params?: Record<string, string>; query?: Record<string, unknown> };
      replace(location: unknown): unknown;
    };
    /** 마커 종류 패널(filterPanel): 현재 지도의 라벨 트리와 표시 토글. */
    filteredMarkerTypesData?: FilterLayerNode[];
    toggleLayer?: (node: FilterLayerNode, visible?: boolean) => unknown;
    toggleLayerById?: (id: number, visible?: boolean) => unknown;
    toggleLayerWithoutChangingQuery?: (node: FilterLayerNode, visible?: boolean, flag?: unknown) => unknown;
    $el?: Element;
  }
  interface PointCache { points: PointEntry[]; labels: Map<number, string>; complete: boolean; at: number }
  interface MarkedCache { records: MarkedRecord[]; at: number }
  /** 마커 말풍선 상세. 이미지 URL과 설명은 사이트 팝업과 같은 공개 상세 API에서 읽는다. */
  interface PointDetail {
    point_id: number;
    label_id: number | null;
    content: string;
    img: string | null;
    last_update_time: string | null;
  }
  /** 사이트 마커 종류 패널의 라벨 노드. 체크 상태는 leaf의 layerVisible다. */
  interface FilterLayerNode {
    id?: number;
    name?: unknown;
    parent_id?: number;
    point_count?: number;
    layerVisible?: boolean;
    children?: FilterLayerNode[];
  }

  const cache = new Map<number, PointCache>();
  const markedCache = new Map<number, MarkedCache>();
  const detailCache = new Map<number, { at: number; value: PointDetail }>();
  let accountCache: { at: number; value: Account | null } | null = null;
  let accountDiagnostic = '';
  let pageResyncTimer: ReturnType<typeof setTimeout> | undefined;
  // ---- 핀/언핀(수집 marked) 변경 감지 + 페이지 간 실시간 동기화 ----
  let pinWatchStore: VueLike['$store'] | null = null;
  let pinSnapshot: Map<number, MarkedPointState> | null = null;
  let suppressPinWatch = false;
  let lastUserInputAt = 0;
  interface MarkedChange { point_id: number; marked: boolean; id?: number; label_id?: number }

  function summarizePayload(payload: unknown): string {
    if (!isRecord(payload)) return typeof payload;
    const code = payload.retcode ?? payload.code ?? payload.message;
    const keys = Object.keys(payload).slice(0, 8).join(',');
    return `keys=${keys};retcode=${String(code ?? '').slice(0, 40)}`;
  }

  async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const response = await fetch(url, { credentials: 'include', signal: controller.signal, ...(init ?? {}) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return (await response.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  function post(payload: Record<string, unknown>): void {
    try { window.postMessage({ __genshinOverlayHoyolab: true, ...payload }, location.origin); } catch { /* ignore */ }
  }

  function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }

  function extractAccount(payload: unknown): Account | null {
    if (!isRecord(payload)) return null;
    const candidates: unknown[] = [];
    if (isRecord(payload.user_info)) candidates.push(payload.user_info);
    if (isRecord(payload.data)) {
      candidates.push(payload.data);
      if (isRecord(payload.data.user_info)) candidates.push(payload.data.user_info);
      if (isRecord(payload.data.user)) candidates.push(payload.data.user);
    }
    candidates.push(payload);
    for (const item of candidates) {
      if (!isRecord(item)) continue;
      const raw = item.uid ?? item.id ?? item.account_id;
      if (typeof raw !== 'string' && typeof raw !== 'number') continue;
      const account = String(raw).trim();
      if (!account || account === '0' || account.length > 128) continue;
      const nickname = typeof item.nickname === 'string' ? item.nickname.slice(0, 80) : null;
      return { account, account_name: nickname };
    }
    return null;
  }

  async function getAccount(force = false): Promise<Account | null> {
    // 로그인 직후(팝업 OAuth 등) 캐시된 null이 오래 남지 않도록 빈 결과는 짧게만 캐시한다.
    const ttl = accountCache?.value ? ACCOUNT_TTL_MS : 2000;
    if (!force && accountCache && Date.now() - accountCache.at < ttl) return accountCache.value;
    let found: Account | null = null;
    const diag: string[] = [];

    // 1) 사이트 계정 SDK. 이미 로그인된 페이지에서 가장 정확한 경로다.
    try {
      const globalWindow = window as unknown as {
        communityInit?: { getUserInfo?: (options: { environment: string }) => Promise<unknown> | unknown };
        communityInitSea?: { getUserInfo?: (options: { environment: string }) => Promise<unknown> | unknown };
      };
      const communityInit = globalWindow.communityInit ?? globalWindow.communityInitSea;
      if (communityInit && typeof communityInit.getUserInfo === 'function') {
        const payload = await communityInit.getUserInfo({ environment: 'production' });
        found = extractAccount(payload);
        diag.push(`sdk:${found ? 'ok' : 'null'}:${summarizePayload(payload)}`);
      } else {
        diag.push('sdk:missing');
      }
    } catch (error) {
      diag.push(`sdk:error:${String(error).slice(0, 80)}`);
    }

    // 2) 지도 API의 로그인 사용자 정보. 게스트면 retcode != 0.
    if (!found) {
      try {
        const data = await fetchJson<unknown>(`${USER_BASE}/v1/user/info?app_sn=${APP_SN}&lang=${LANG}`);
        found = extractAccount(data);
        diag.push(`api:${found ? 'ok' : 'null'}:${summarizePayload(data)}`);
      } catch (error) {
        diag.push(`api:error:${String(error).slice(0, 80)}`);
      }
    }

    // 3) Vuex 스토어 폴백. 사이트 개편에 대비한 읽기 전용 경로다.
    if (!found) {
      try {
        let loginStatus: unknown = null;
        for (const selector of ['#root', '#app']) {
          const root = document.querySelector(selector) as (Element & {
            __vue__?: { $store?: { state?: { userInfo?: Record<string, unknown> } } };
          }) | null;
          const info = root?.__vue__?.$store?.state?.userInfo;
          if (info) loginStatus = info.loginStatus;
          if (info && info.loginStatus !== 0) { found = extractAccount({ user_info: info }); break; }
        }
        diag.push(`vuex:${found ? 'ok' : 'null'}:loginStatus=${String(loginStatus)}`);
      } catch (error) {
        diag.push(`vuex:error:${String(error).slice(0, 80)}`);
      }
    }

    accountDiagnostic = diag.join(' | ');
    accountCache = { at: Date.now(), value: found };
    return found;
  }

  function invalidateAccount(): void {
    accountCache = null;
  }

  /** 페이지 새로고침 직후 로그인 SDK/쿠키가 준비되기 전에 null이 나올 수 있어 짧게 재시도한다. */
  async function getAccountReliable(force = false, attempts = 3, delayMs = 500): Promise<Account | null> {
    let account = await getAccount(force);
    for (let attempt = 1; !account && attempt < attempts; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      account = await getAccount(true);
    }
    return account;
  }

  async function getPointList(mapId: number, labelIds: number[]): Promise<PointEntry[]> {
    const url = `${BASE}/v3/map/point/list?map_id=${mapId}&label_ids=${labelIds.join(',')}&app_sn=${APP_SN}&lang=${LANG}`;
    const data = await fetchJson<{ retcode: number; data?: { point_list?: PointEntry[] } }>(url);
    if (data.retcode !== 0) throw new Error(`HoYoLAB ${data.retcode}`);
    return data.data?.point_list ?? [];
  }

  async function getLabelTree(mapId: number): Promise<{ labels: Map<number, string>; topIds: number[] }> {
    const url = `${BASE}/v1/map/label/tree?map_id=${mapId}&app_sn=${APP_SN}&lang=${LANG}`;
    const data = await fetchJson<{ retcode: number; data?: { tree?: LabelNode[] } }>(url);
    if (data.retcode !== 0) throw new Error(`HoYoLAB ${data.retcode}`);
    const labels = new Map<number, string>();
    const topIds: number[] = [];
    const walk = (nodes: LabelNode[], isTop: boolean): void => {
      for (const node of nodes) {
        labels.set(node.id, node.name);
        if (isTop) topIds.push(node.id);
        walk(node.children ?? [], false);
      }
    };
    walk(data.data?.tree ?? [], true);
    if (!topIds.length) throw new Error('HoYoLAB 라벨 트리가 비어 있음');
    return { labels, topIds };
  }

  /** 표시 기록은 point_id뿐 아니라 id·label_id도 페이지 아이콘 상태 갱신에 필요하다. */
  async function getMarkedRecords(mapId: number, force = false): Promise<MarkedRecord[]> {
    const cached = markedCache.get(mapId);
    if (!force && cached && Date.now() - cached.at < MARKED_TTL_MS) return cached.records.slice();
    const url = `${USER_BASE}/v1/map/point/mark_map_point_list?map_id=${mapId}&app_sn=${APP_SN}&lang=${LANG}`;
    const response = await fetch(url, { credentials: 'include' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = (await response.json()) as {
      retcode: number;
      data?: { list?: Array<{ point_id?: unknown; label_id?: unknown; id?: unknown }> };
    };
    if (data.retcode !== 0) throw new Error(`HoYoLAB ${data.retcode}`);
    const records: MarkedRecord[] = [];
    for (const row of data.data?.list ?? []) {
      if (!isRecord(row)) continue;
      const pointId = Number(row.point_id);
      if (!Number.isSafeInteger(pointId) || pointId <= 0) continue;
      records.push({
        point_id: pointId,
        label_id: Number.isSafeInteger(row.label_id) ? Number(row.label_id) : null,
        id: Number.isSafeInteger(row.id) ? Number(row.id) : null,
      });
    }
    markedCache.set(mapId, { records, at: Date.now() });
    return records;
  }

  async function getMarkedList(mapId: number, force = false): Promise<number[]> {
    return (await getMarkedRecords(mapId, force)).map((record) => record.point_id);
  }

  /**
   * 사이트 마커 팝업과 같은 공개 상세 API를 읽는다. `info.content`는 팝업의 `<pre>` 설명,
   * `info.img`는 팝업 상단 이미지다. 두 값 모두 페이지 로그인 세션으로 읽되,
   * 쿠키·토큰은 응답에 담지 않는다.
   */
  async function getPointDetail(pointId: number, force = false): Promise<PointDetail> {
    const cached = detailCache.get(pointId);
    if (!force && cached && Date.now() - cached.at < DETAIL_TTL_MS) return cached.value;
    const url = `${BASE}/v1/map/point/info?app_sn=${APP_SN}&lang=${LANG}&point_id=${pointId}`;
    const data = await fetchJson<{ retcode: number; data?: { info?: Record<string, unknown>; last_update_time?: unknown } }>(url);
    if (data.retcode !== 0) throw new Error(`HoYoLAB ${data.retcode}`);
    const info = data.data?.info;
    if (!isRecord(info) || Number(info.id) !== pointId) throw new Error('HoYoLAB 마커 상세 응답이 비어 있음');
    const labelId = Number(info.label_id);
    const content = typeof info.content === 'string' ? info.content.slice(0, 20000) : '';
    const rawImg = typeof info.img === 'string' ? info.img.trim() : '';
    const img = rawImg.length > 0 && rawImg.length <= 2048 && /^https:\/\//i.test(rawImg) ? rawImg : null;
    const value: PointDetail = {
      point_id: pointId,
      label_id: Number.isSafeInteger(labelId) && labelId > 0 ? labelId : null,
      content,
      img,
      last_update_time: typeof data.data?.last_update_time === 'string' ? data.data.last_update_time.slice(0, 80) : null,
    };
    detailCache.set(pointId, { at: Date.now(), value });
    if (detailCache.size > DETAIL_CACHE_MAX) {
      const oldest = detailCache.keys().next().value;
      if (oldest !== undefined) detailCache.delete(oldest);
    }
    return value;
  }

  async function detail(pointIdInput: unknown): Promise<Record<string, unknown>> {
    const pointId = Number(pointIdInput);
    try {
      if (!Number.isSafeInteger(pointId) || pointId <= 0) throw new Error('마커 ID 오류');
      const value = await getPointDetail(pointId);
      return { ok: true, ...value };
    } catch (error) {
      return {
        ok: false,
        ...(Number.isSafeInteger(pointId) && pointId > 0 ? { point_id: pointId } : {}),
        content: '',
        img: null,
        error: String(error),
      };
    }
  }
  async function ensureCache(mapId: number): Promise<PointCache> {
    const cached = cache.get(mapId);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached;
    const { labels, topIds } = await getLabelTree(mapId);
    const points = await getPointList(mapId, topIds);
    const next: PointCache = { points, labels, complete: true, at: Date.now() };
    cache.set(mapId, next);
    return next;
  }

  function findVueRoot(): VueLike | null {
    for (const selector of ['#root', '#app']) {
      const element = document.querySelector(selector) as (Element & { __vue__?: VueLike }) | null;
      if (element?.__vue__) return element.__vue__;
    }
    return null;
  }

  /** HoYoLAB 관리 창이 실제로 보고 있는 지도 ID. 앱이 게임 지도 없이도 원격 상태를 읽을 때 사용한다. */
  function currentPageMapId(): number | null {
    const root = findVueRoot();
    const routeId = Number(root?.$router?.currentRoute?.params?.mapId);
    if (Number.isSafeInteger(routeId) && routeId > 0) return routeId;
    if (!root) return null;
    const queue: VueLike[] = [root];
    const seen = new Set<VueLike>();
    let budget = 4000;
    while (queue.length && budget-- > 0) {
      const node = queue.shift()!;
      if (!node || typeof node !== 'object' || seen.has(node)) continue;
      seen.add(node);
      const id = Number(node.currentMapId);
      if (Number.isSafeInteger(id) && id > 0) return id;
      for (const child of node.$children ?? []) queue.push(child);
    }
    return null;
  }

  /** 표면(0)은 층 없음으로 정규화한다. 앱 응답 스키마가 0을 거부하기 때문이다. */
  function normalizeFloorId(value: unknown): number | null {
    return Number.isSafeInteger(value) && Number(value) > 0 ? Number(value) : null;
  }

  /**
   * 현재 지도(mapId)를 실제로 들고 있는 컴포넌트를 찾는다.
   * HoYoLAB에는 Leaflet map을 공유하는 컴포넌트가 여러 개 있고, BFS에서 먼저 만나는
   * MhyGameGis에는 currentMapId가 없다. 따라서 currentMapId가 일치하는 컴포넌트를
   * 우선하고, 없을 때만 현재 라우트의 지도와 일치하는 map 컴포넌트를 fallback으로 쓴다.
   */
  function findMapComponent(root: VueLike | null, mapId: number): VueLike | null {
    if (!root) return null;
    const queue: VueLike[] = [root];
    const seen = new Set<VueLike>();
    const routeMatches = Number(root.$router?.currentRoute?.params?.mapId) === mapId;
    let fallback: VueLike | null = null;
    let budget = 4000;
    while (queue.length && budget-- > 0) {
      const node = queue.shift()!;
      if (!node || typeof node !== 'object' || seen.has(node)) continue;
      seen.add(node);
      if (node.map && typeof node.map.setView === 'function') {
        if (Number(node.currentMapId) === mapId) return node;
        if (!fallback && routeMatches) fallback = node;
      }
      for (const child of node.$children ?? []) queue.push(child);
    }
    return fallback;
  }

  /**
   * 사이트가 marked 목록을 실제 Leaflet 마커에 적용하는 컴포넌트를 찾는다.
   * 지도 컴포넌트가 여러 개 남아 있을 수 있어 현재 지도/대상 마커를 가장 잘
   * 설명하는 컴포넌트를 고른다. BFS 첫 번째를 그대로 쓰면 비활성 지도의
   * markerList를 갱신해 화면 아이콘이 그대로일 수 있다.
   */
  function findMarkStatusComponent(root: VueLike | null, mapId: number, pointIds: number[]): VueLike | null {
    if (!root) return null;
    const wanted = new Set(pointIds);
    const queue: VueLike[] = [root];
    const seen = new Set<VueLike>();
    let best: VueLike | null = null;
    let bestScore = -Infinity;
    let budget = 4000;
    while (queue.length && budget-- > 0) {
      const node = queue.shift()!;
      if (!node || typeof node !== 'object' || seen.has(node)) continue;
      seen.add(node);
      if (typeof node.refreshMarkStatus === 'function' && Array.isArray(node.markerList)) {
        const list = node.markerList;
        const current = Number(node.currentMapId);
        const route = Number(node.$route?.params?.mapId ?? root.$router?.currentRoute?.params?.mapId);
        let score = 0;
        if (Number.isSafeInteger(current) && current === mapId) score += 100;
        else if (Number.isSafeInteger(current) && current > 0) score -= 50;
        if (Number.isSafeInteger(route) && route === mapId) score += 20;
        if (wanted.size) {
          let hits = 0;
          for (const item of list) if (wanted.has(Number(item.id))) hits += 1;
          score += hits * 10;
        }
        score += Math.min(list.length, 5000) / 10000;
        if (score > bestScore) {
          best = node;
          bestScore = score;
        }
      }
      for (const child of node.$children ?? []) queue.push(child);
    }
    return best;
  }

  /**
   * 마커 종류 패널(사이트 코드의 filterPanel)을 찾는다. 이 컴포넌트가 현재 지도의
   * 라벨 트리(filteredMarkerTypesData)와 표시 토글(toggleLayer)을 들고 있다.
   * 체크 상태는 각 leaf 노드의 layerVisible이며, 그룹(부모) 상태는 자식들의 AND로
   * 사이트가 계산한다. 여러 후보가 있으면 데이터가 실제 있는 컴포넌트를 우선한다.
   */
  function findFilterPanelComponent(root: VueLike | null): VueLike | null {
    if (!root) return null;
    const queue: VueLike[] = [root];
    const seen = new Set<VueLike>();
    let best: VueLike | null = null;
    let bestScore = -Infinity;
    let budget = 4000;
    while (queue.length && budget-- > 0) {
      const node = queue.shift()!;
      if (!node || typeof node !== 'object' || seen.has(node)) continue;
      seen.add(node);
      if (Array.isArray(node.filteredMarkerTypesData) && typeof node.toggleLayer === 'function') {
        let score = node.filteredMarkerTypesData.length > 0 ? 1 : 0;
        // 지도 전환 중 남은 옛 패널 컴포넌트는 DOM에서 분리돼 있다.
        if (node.$el && node.$el.isConnected === false) score -= 10;
        if (score > bestScore) { best = node; bestScore = score; }
      }
      for (const child of node.$children ?? []) queue.push(child);
    }
    return best;
  }

  type FilterLabelSnapshot = {
    labels: Array<{ label_id: number; visible: boolean; name: string | null }>;
    groups: Array<{ label_id: number; visible: boolean; name: string | null }>;
  };

  /** 패널 컴포넌트에서 현재 leaf/그룹 표시 상태를 읽는다. 항목이 없으면 null. */
  function readFilterPanelLabels(component: VueLike): FilterLabelSnapshot | null {
    if (!Array.isArray(component.filteredMarkerTypesData)) return null;
    const labels: FilterLabelSnapshot['labels'] = [];
    const groups: FilterLabelSnapshot['groups'] = [];
    for (const group of component.filteredMarkerTypesData) {
      if (!isRecord(group)) continue;
      let groupVisible: boolean | null = null;
      let leafCount = 0;
      for (const child of Array.isArray(group.children) ? group.children : []) {
        if (!isRecord(child)) continue;
        const id = Number(child.id);
        if (!Number.isSafeInteger(id) || id <= 0) continue;
        if (typeof child.layerVisible !== 'boolean') continue;
        if (labels.length >= 4000) break;
        labels.push({ label_id: id, visible: child.layerVisible, name: typeof child.name === 'string' ? child.name.slice(0, 80) : null });
        groupVisible = groupVisible === null ? child.layerVisible : groupVisible && child.layerVisible;
        leafCount += 1;
      }
      const groupId = Number(group.id);
      if (leafCount > 0 && groupVisible !== null && Number.isSafeInteger(groupId) && groupId > 0) {
        groups.push({ label_id: groupId, visible: groupVisible, name: typeof group.name === 'string' ? group.name.slice(0, 80) : null });
      }
    }
    return labels.length ? { labels, groups } : null;
  }

  // ---- 표시 선택 변경 이벤트 훅 ----
  // 패널의 토글 메서드(toggleLayer/toggleLayerById/toggleLayerWithoutChangingQuery)를
  // 감싸 변경이 있을 때만 앱에 알린다. $watch deep은 쓰지 않는다: leaf 노드에는
  // Leaflet 마커 배열(group2)과 레이어 그룹이 붙어 있어 deep traverse가 그 그래프를
  // 타고 들어가 Vue 스케줄러를 멈출 수 있고(팝업 렌더링 중단), 실제로 팝업이
  // 비는 증상이 관찰됐다. 훅 설치 직후에는 베이스라인 스냅샷(baseline=true)을
  // 한 번 보내고, 이후에는 실제 변경이 있을 때만(서명 변화) 보낸다. 앱이 적용한
  // 값의 되돌림 이벤트는 앱 쪽 기준 병합에서 변경 없음으로 걸러진다.
  let hookedFilterPanel: VueLike | null = null;
  let lastEmittedFilterSignature: string | null = null;
  let lastFilterEnsureAt = 0;
  let filterEmitTimer: ReturnType<typeof setTimeout> | undefined;
  let filterPanelObserver: MutationObserver | null = null;

  function stopFilterPanelObserver(): void {
    if (!filterPanelObserver) return;
    try { filterPanelObserver.disconnect(); } catch { /* ignore */ }
    filterPanelObserver = null;
  }

  /**
   * 패널이 아직 없을 때 DOM 등장을 지켜본다(MutationObserver). 설치에 성공하면
   * 관찰을 멈추므로 이후에는 토글 이벤트만으로 동작한다. 주기적 탐색은 없다.
   */
  function startFilterPanelObserver(): void {
    if (filterPanelObserver || typeof MutationObserver !== 'function') return;
    try {
      filterPanelObserver = new MutationObserver(() => {
        try {
          if (!document.querySelector('.filter-panel')) return;
        } catch { return; }
        if (ensureFilterPanelHook()) stopFilterPanelObserver();
      });
      filterPanelObserver.observe(document.documentElement, { childList: true, subtree: true });
    } catch {
      filterPanelObserver = null;
    }
  }

  function emitFilterLabelsChanged(): boolean {
    // 훅은 보조 기능이다. 예외가 어댑터 본체(준비 완료/요청 처리)로 번지지 않게 격리한다.
    let component: VueLike | null = null;
    let snapshot: FilterLabelSnapshot | null = null;
    try {
      component = findFilterPanelComponent(findVueRoot());
      snapshot = component ? readFilterPanelLabels(component) : null;
    } catch { return false; }
    if (!component || !snapshot) return false;
    const signature = snapshot.labels.map((row) => `${row.label_id}:${row.visible ? 1 : 0}`).join(',');
    if (signature === lastEmittedFilterSignature) return true;
    const baseline = lastEmittedFilterSignature === null;
    lastEmittedFilterSignature = signature;
    post({
      type: 'labels_changed',
      labels: snapshot.labels,
      groups: snapshot.groups,
      page_map_id: currentPageMapId(),
      ...(baseline ? { baseline: true } : {}),
    });
    return true;
  }

  function scheduleEmitFilterLabelsChanged(): void {
    if (filterEmitTimer !== undefined) clearTimeout(filterEmitTimer);
    filterEmitTimer = setTimeout(() => {
      filterEmitTimer = undefined;
      emitFilterLabelsChanged();
    }, 80);
  }

  function wrapFilterToggleMethods(panel: VueLike): void {
    const wrap = (name: 'toggleLayer' | 'toggleLayerById' | 'toggleLayerWithoutChangingQuery'): void => {
      const original = panel[name] as ((...args: unknown[]) => unknown) | undefined;
      if (typeof original !== 'function') return;
      const wrapped = async (...args: unknown[]): Promise<unknown> => {
        const result = await original.apply(panel, args);
        scheduleEmitFilterLabelsChanged();
        return result;
      };
      (panel as Record<string, unknown>)[name] = wrapped;
    };
    wrap('toggleLayer');
    wrap('toggleLayerById');
    wrap('toggleLayerWithoutChangingQuery');
  }

  function ensureFilterPanelHook(): boolean {
    if (mapBridgePresent) return true;
    // 설치/이벤트 경로에서 호출되므로 어떤 예외도 밖으로 내보내지 않는다.
    try {
      if (hookedFilterPanel) {
        try {
          const el = document.querySelector('.filter-panel') as (Element & { __vue__?: VueLike }) | null;
          if (el?.__vue__ === hookedFilterPanel) {
            stopFilterPanelObserver();
            return true;
          }
        } catch { /* 조회 불가 시 아래 탐색으로 확인한다 */ }
      }
      const component = findFilterPanelComponent(findVueRoot());
      if (!component) return false;
      if (hookedFilterPanel === component) {
        stopFilterPanelObserver();
        return true;
      }
      hookedFilterPanel = component;
      lastEmittedFilterSignature = null;
      lastFilterEnsureAt = Date.now();
      wrapFilterToggleMethods(component);
      emitFilterLabelsChanged();
      stopFilterPanelObserver();
      return true;
    } catch { return false; }
  }

  /** HoYoLAB 관리 창이 현재 보고 있는 지도의 마커 종류 표시 상태(체크)를 그대로 돌려준다. */
  async function labels(): Promise<Record<string, unknown>> {
    try {
      const component = findFilterPanelComponent(findVueRoot());
      if (!component || !Array.isArray(component.filteredMarkerTypesData)) {
        throw new Error('마커 종류 패널을 찾지 못했습니다. 지도가 완전히 로드된 뒤 다시 시도해 주세요.');
      }
      ensureFilterPanelHook();
      const snapshot = readFilterPanelLabels(component);
      if (!snapshot) throw new Error('지도 페이지에서 표시 항목을 찾지 못했습니다. 지도가 완전히 로드된 뒤 다시 시도해 주세요.');
      return { ok: true, labels: snapshot.labels, groups: snapshot.groups, page_map_id: currentPageMapId() };
    } catch (error) {
      return { ok: false, error: String(error), labels: [], groups: [], page_map_id: currentPageMapId() };
    }
  }

  /** 앱이 보낸 종류별 표시 여부를 현재 지도 페이지의 체크 상태에 적용한다.
   * 앱이 알지 못하는 종류는 건드리지 않는다(사용자가 페이지에서 따로 설정한 값 보존). */
  async function labelsWrite(filtersInput: unknown): Promise<Record<string, unknown>> {
    try {
      const rows = Array.isArray(filtersInput) ? filtersInput : [];
      const wanted = new Map<number, boolean>();
      for (const row of rows) {
        if (!isRecord(row)) throw new Error('표시 항목 형식 오류');
        const id = Number(row.label_id);
        if (!Number.isSafeInteger(id) || id <= 0 || typeof row.visible !== 'boolean') throw new Error('표시 항목 형식 오류');
        wanted.set(id, row.visible);
      }
      if (!wanted.size) throw new Error('표시할 항목이 비어 있음');
      const component = findFilterPanelComponent(findVueRoot());
      if (!component || !Array.isArray(component.filteredMarkerTypesData) || typeof component.toggleLayer !== 'function') {
        throw new Error('마커 종류 패널을 찾지 못했습니다. 지도가 완전히 로드된 뒤 다시 시도해 주세요.');
      }
      // 적용 전에 훅을 걸어 베이스라인을 먼저 보내고, 적용분은 변경 이벤트로 이어지게 한다.
      ensureFilterPanelHook();
      let considered = 0;
      let changed = 0;
      for (const group of component.filteredMarkerTypesData) {
        if (!isRecord(group)) continue;
        for (const child of Array.isArray(group.children) ? group.children : []) {
          if (!isRecord(child)) continue;
          const id = Number(child.id);
          if (!Number.isSafeInteger(id) || id <= 0) continue;
          if (!wanted.has(id)) continue;
          const desired = wanted.get(id) === true;
          // layerVisible가 아직 없으면 사이트에서 한 번도 켠 적 없는(숨김) 항목이다.
          const current = child.layerVisible === true;
          considered += 1;
          if (current === desired) continue;
          try { await component.toggleLayer(child, desired); changed += 1; } catch { /* 개별 항목 실패는 나머지를 막지 않는다 */ }
        }
      }
      return { ok: true, considered, changed, page_map_id: currentPageMapId() };
    } catch (error) {
      return { ok: false, error: String(error), considered: 0, changed: 0, page_map_id: currentPageMapId() };
    }
  }
  /**
   * 앱이 서버에 직접 Pin/Unpin한 뒤 페이지의 로컬 상태를 같이 갱신한다.
   * 사이트의 individualMark는 쓰기 응답 후 Vuex markPointList를 고치고
   * 해당 마커의 불투명도를 바꾼다. 그 경로를 그대로 재현해 새로고침 없이
   * 인터랙티브 지도 아이콘이 바뀌게 한다. 현재 페이지가 다른 지도를 보고 있으면 건너뛴다.
   */
  interface PageSyncResult { ok: boolean; reason?: string; markers?: number }

  function snapshotMarkedState(list: unknown): Map<number, MarkedPointState> {
    const map = new Map<number, MarkedPointState>();
    if (!Array.isArray(list)) return map;
    for (const row of list) {
      if (!isRecord(row)) continue;
      const pointId = Number(row.point_id);
      if (!Number.isSafeInteger(pointId) || pointId <= 0) continue;
      const labelId = Number(row.label_id);
      const recordId = Number(row.id);
      map.set(pointId, {
        point_id: pointId,
        ...(Number.isSafeInteger(labelId) && labelId > 0 ? { label_id: labelId } : {}),
        ...(Number.isSafeInteger(recordId) && recordId > 0 ? { id: recordId } : {}),
      });
    }
    return map;
  }

  function closeMarkerPopup(root: VueLike | null): void {
    // 핀/언핀 버튼은 마커 말풍선 안에 있다. 사이트가 상태를 갱신하면 말풍선이
    // 지도를 가리지 않도록 Leaflet 팝업을 닫는다(모바일 팝업도 popupclose에서 정리됨).
    try {
      const mapId = currentPageMapId() ?? 0;
      const component = findMarkStatusComponent(root, mapId, []) ?? findMapComponent(root, mapId);
      const map = component?.map;
      if (map && typeof map.closePopup === 'function') {
        map.closePopup();
        return;
      }
      for (const item of component?.markerList ?? []) {
        const marker = item?.marker;
        if (!marker || typeof marker.closePopup !== 'function') continue;
        try {
          if (typeof marker.isPopupOpen === 'function' && !marker.isPopupOpen()) continue;
          marker.closePopup();
        } catch { /* 개별 마커 실패는 무시 */ }
      }
    } catch { /* 팝업 정리 실패는 무시 */ }
  }

  function emitPinDiff(next: Map<number, MarkedPointState>): void {
    if (!pinSnapshot) { pinSnapshot = next; return; }
    const mapId = currentPageMapId();
    if (mapId === null || !Number.isSafeInteger(mapId) || mapId <= 0) { pinSnapshot = next; return; }
    // 페이지 초기 로딩/재조회로 전체 목록이 들어오는 커밋은 사용자 핀 변경이 아니다.
    // 사용자 클릭 직후의 변경만 다른 페이지에 전파한다(쓰기 어댑터의 갱신은 suppress로 제외).
    const recentInput = lastUserInputAt > 0 && Date.now() - lastUserInputAt < 15000;
    if (!recentInput) { pinSnapshot = next; return; }
    let changed = false;
    for (const [pointId, row] of next) {
      if (pinSnapshot.has(pointId)) continue;
      changed = true;
      post({
        type: 'pin_changed',
        map_id: mapId,
        point_id: pointId,
        marked: true,
        ...(row.label_id ? { label_id: row.label_id } : {}),
        ...(row.id ? { record_id: row.id } : {}),
      });
    }
    for (const pointId of pinSnapshot.keys()) {
      if (!next.has(pointId)) {
        changed = true;
        post({ type: 'pin_changed', map_id: mapId, point_id: pointId, marked: false });
      }
    }
    pinSnapshot = next;
    if (changed) closeMarkerPopup(findVueRoot());
  }

  function ensurePinWatch(): boolean {
    if (mapBridgePresent) return true;
    try {
      const root = findVueRoot();
      const store = root?.$store;
      if (!store || typeof store.subscribe !== 'function') return false;
      if (pinWatchStore === store) return true;
      pinWatchStore = store;
      const initial = store.state?.markPointList;
      pinSnapshot = Array.isArray(initial) ? snapshotMarkedState(initial) : null;
      store.subscribe((mutation, state) => {
        try {
          if (!mutation || mutation.type !== 'updateMarkPointList') return;
          const list = Array.isArray(state?.markPointList) ? state.markPointList : pinWatchStore?.state?.markPointList;
          const next = snapshotMarkedState(list);
          if (suppressPinWatch) { pinSnapshot = next; return; }
          emitPinDiff(next);
        } catch { /* 페이지 이벤트 실패는 무시 */ }
      });
      return true;
    } catch {
      return false;
    }
  }

  function applyMarkedListToComponent(component: VueLike | null, next: MarkedPointState[]): number {
    const marked = new Map<number, number>();
    for (const row of next) {
      const pointId = Number(row.point_id);
      if (Number.isSafeInteger(pointId) && pointId > 0) marked.set(pointId, Number(row.id) || 1);
    }
    const markerList = component?.markerList ?? [];
    for (const item of markerList) {
      const marker = item.marker;
      if (!marker || typeof marker.setMarkedState !== 'function') continue;
      const pointId = Number(item.id);
      if (marked.has(pointId)) {
        if (!marker.marked) marker.setMarkedState('marked', marked.get(pointId));
      } else if (marker.marked) {
        marker.setMarkedState('default');
      }
    }
    component?.ciLayer?.throttleReset?.();
    component?.$gemit?.('updateMarkerCount');
    return markerList.length;
  }

  function commitMarkedState(store: NonNullable<VueLike['$store']>, next: MarkedPointState[]): void {
    suppressPinWatch = true;
    const previousSuppress = (window as unknown as Record<string, unknown>).__genshinOverlaySuppressPinWatch;
    (window as unknown as Record<string, unknown>).__genshinOverlaySuppressPinWatch = true;
    try {
      store.commit?.('updateMarkPointList', next);
    } finally {
      suppressPinWatch = false;
      (window as unknown as Record<string, unknown>).__genshinOverlaySuppressPinWatch = previousSuppress;
      pinSnapshot = snapshotMarkedState(next);
    }
  }

  function syncPageMarkedState(
    mapId: number,
    ops: Array<{ point_id: number; action: 'mark' | 'unmark' }>,
    records: MarkedRecord[],
  ): PageSyncResult {
    try {
      const root = findVueRoot();
      if (!root) return { ok: false, reason: 'Vue 루트(#root/#app)를 찾지 못함' };
      const component = findMarkStatusComponent(root, mapId, ops.map((op) => op.point_id));
      if (!component) return { ok: false, reason: 'markerList/refreshMarkStatus 지도 컴포넌트를 찾지 못함' };
      const store = component.$store ?? root.$store;
      if (!store || typeof store.commit !== 'function') return { ok: false, reason: 'Vuex store를 찾지 못함' };
      const current = Number(component.currentMapId);
      const routeMapId = Number(component.$route?.params?.mapId ?? root.$router?.currentRoute?.params?.mapId);
      const pageMapId = Number.isSafeInteger(current) && current > 0
        ? current
        : (Number.isSafeInteger(routeMapId) && routeMapId > 0 ? routeMapId : currentPageMapId());
      if (pageMapId !== null && pageMapId !== mapId) {
        return { ok: false, reason: `HoYoLAB 관리 창이 다른 지도를 보고 있음(${pageMapId} != ${mapId})` };
      }
      if (!Array.isArray(store.state?.markPointList)) return { ok: false, reason: 'markPointList 상태를 찾지 못함' };

      // ops를 로컬 목록에 덧대지 않고, 서버에서 다시 읽은 전체 목록으로
      // 교체한다. 지연 재동기화(ops 없음)도 같은 경로로 최신화된다.
      const next: MarkedPointState[] = records.map((record) => ({
        point_id: record.point_id,
        ...(record.label_id !== null ? { label_id: record.label_id } : {}),
        ...(record.id !== null ? { id: record.id } : {}),
      }));
      ensurePinWatch();
      commitMarkedState(store, next);
      const markers = applyMarkedListToComponent(component, next);
      return { ok: true, markers };
    } catch (error) {
      return { ok: false, reason: `페이지 상태 갱신 예외: ${String(error).slice(0, 160)}` };
    }
  }

  /** 표시 선택/핀 변경을 현재 페이지의 로컬 Vuex·Leaflet 아이콘에 즉시 반영한다(서버 쓰기 없음). */
  async function applyMarkedChanges(input: unknown): Promise<Record<string, unknown>> {
    const msg = isRecord(input) ? input : {};
    try {
      const mapId = Number(msg.mapId ?? 0);
      if (!Number.isSafeInteger(mapId) || mapId <= 0) throw new Error('map_id 오류');
      if (!Array.isArray(msg.changes) || msg.changes.length > 5000) throw new Error('핀 변경 형식 오류');
      const changes: MarkedChange[] = [];
      for (const raw of msg.changes) {
        if (!isRecord(raw)) throw new Error('핀 변경 형식 오류');
        const pointId = Number(raw.point_id);
        if (!Number.isSafeInteger(pointId) || pointId <= 0 || typeof raw.marked !== 'boolean') throw new Error('핀 변경 형식 오류');
        const recordId = Number(raw.id);
        const labelId = Number(raw.label_id);
        changes.push({
          point_id: pointId,
          marked: raw.marked,
          ...(Number.isSafeInteger(recordId) && recordId > 0 ? { id: recordId } : {}),
          ...(Number.isSafeInteger(labelId) && labelId > 0 ? { label_id: labelId } : {}),
        });
      }
      const root = findVueRoot();
      if (!root) return { ok: false, reason: 'no-root', page_map_id: currentPageMapId() };
      const pageMapId = currentPageMapId();
      if (pageMapId !== null && pageMapId !== mapId) {
        return { ok: false, reason: `map-mismatch:${pageMapId}`, page_map_id: pageMapId };
      }
      const component = findMarkStatusComponent(root, mapId, changes.map((c) => c.point_id)) ?? findMapComponent(root, mapId);
      const store = component?.$store ?? root.$store;
      if (!store || typeof store.commit !== 'function' || !Array.isArray(store.state?.markPointList)) {
        return { ok: false, reason: 'no-store', page_map_id: pageMapId };
      }
      const byPoint = snapshotMarkedState(store.state.markPointList);
      for (const change of changes) {
        if (!change.marked) { byPoint.delete(change.point_id); continue; }
        const existing = byPoint.get(change.point_id);
        const markerItem = component?.markerList?.find((item) => Number(item.id) === change.point_id);
        const markerLabel = Number(markerItem?.label_id);
        const labelId = change.label_id ?? existing?.label_id ?? (Number.isSafeInteger(markerLabel) && markerLabel > 0 ? markerLabel : undefined);
        const recordId = change.id ?? existing?.id ?? 1;
        byPoint.set(change.point_id, {
          point_id: change.point_id,
          ...(labelId !== undefined ? { label_id: labelId } : {}),
          id: recordId,
        });
      }
      const next = [...byPoint.values()];
      ensurePinWatch();
      commitMarkedState(store, next);
      const markers = applyMarkedListToComponent(component, next);
      return { ok: true, applied: changes.length, markers, page_map_id: pageMapId };
    } catch (error) {
      return { ok: false, reason: String(error).slice(0, 160), page_map_id: currentPageMapId() };
    }
  }

  /** 쓰기 직후 사이트가 서버 목록을 다시 읽어 덮어쓰는 경합을 조용히 바로잡는다. */
  function schedulePageResync(mapId: number): void {
    if (pageResyncTimer !== undefined) clearTimeout(pageResyncTimer);
    pageResyncTimer = setTimeout(() => {
      pageResyncTimer = undefined;
      void getMarkedRecords(mapId, true)
        .then((fresh) => { syncPageMarkedState(mapId, [], fresh); })
        .catch(() => undefined);
    }, PAGE_RESYNC_MS);
  }

  async function focus(input: unknown): Promise<Record<string, unknown>> {
    const msg = isRecord(input) ? input : {};
    const mapId = Number(msg.mapId ?? 0);
    const x = Number(msg.x);
    const y = Number(msg.y);
    try {
      if (!Number.isSafeInteger(mapId) || mapId <= 0 || !Number.isFinite(x) || !Number.isFinite(y)) {
        throw new Error('지도 중심 요청 형식 오류');
      }
      const root = findVueRoot();
      let component = findMapComponent(root, mapId);
      if (!component && Number(root?.$router?.currentRoute?.params?.mapId) === mapId) {
        const deadline = Date.now() + 2500;
        while (Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 80));
          component = findMapComponent(findVueRoot(), mapId);
          if (component) break;
        }
      }
      if (component?.map) {
        const zoom = component.map.getZoom();
        component.map.setView([y, x], Number.isFinite(zoom) ? zoom : undefined, { animate: true });
        return { ok: true, via: 'map' };
      }
      const router = root?.$router;
      if (!router || typeof router.replace !== 'function') {
        throw new Error('HoYoLAB 지도 객체를 찾지 못했습니다. 지도가 완전히 로드됐는지 확인해 주세요.');
      }
      const current = router.currentRoute ?? {};
      const query = { ...(current.query ?? {}), center: `${y},${x}` };
      const sameMap = Number(current.params?.mapId) === mapId;
      if (sameMap) {
        void router.replace({ query });
      } else {
        void router.replace({ path: `/map/${mapId}`, query });
        // 지도 컴포넌트가 새 map_id로 교체된 뒤 한 번 더 중심을 맞춘다.
        setTimeout(() => {
          const nextComponent = findMapComponent(findVueRoot(), mapId);
          if (nextComponent?.map) {
            const zoom = nextComponent.map.getZoom();
            nextComponent.map.setView([y, x], Number.isFinite(zoom) ? zoom : undefined, { animate: false });
          }
        }, 800);
      }
      return { ok: true, via: 'router' };
    } catch (error) {
      return { ok: false, error: String(error) };
    }
  }

  async function account(): Promise<Record<string, unknown>> {
    try {
      const info = await getAccountReliable(true);
      return {
        ok: true,
        account: info?.account ?? null,
        account_name: info?.account_name ?? null,
        page_map_id: currentPageMapId(),
        ...(info ? {} : { diagnostic: accountDiagnostic }),
      };
    } catch (error) {
      return {
        ok: false,
        error: String(error),
        account: null,
        account_name: null,
        page_map_id: currentPageMapId(),
        diagnostic: accountDiagnostic || String(error),
      };
    }
  }

  async function query(input: unknown): Promise<Record<string, unknown>> {
    const msg = isRecord(input) ? input : {};
    const mapId = Number(msg.mapId ?? 0);
    let bbox: { x0: number; y0: number; x1: number; y1: number } | null = null;
    const labelIds = Array.isArray(msg.labelIds)
      ? msg.labelIds.filter((id): id is number => Number.isSafeInteger(id) && Number(id) > 0)
      : null;
    const floorId = Number.isSafeInteger(msg.floorId) && Number(msg.floorId) > 0 ? Number(msg.floorId) : null;
    const includeMarkers = msg.includeMarkers !== false;

    try {
      if (!Number.isSafeInteger(mapId) || mapId <= 0) throw new Error('map_id 오류');
      if (msg.bbox !== undefined && msg.bbox !== null) {
        if (!isRecord(msg.bbox)) throw new Error('bbox 오류');
        const raw = msg.bbox;
        const x0 = Number(raw.x0), y0 = Number(raw.y0), x1 = Number(raw.x1), y1 = Number(raw.y1);
        if (![x0, y0, x1, y1].every(Number.isFinite) || x1 < x0 || y1 < y0) throw new Error('bbox 오류');
        bbox = { x0, y0, x1, y1 };
      }
      // 좌표(markers)를 쓰는 조회만 공개 포인트 목록(지도 전체 수천 건)을 내려받는다.
      // 계정·수집 확인과 병렬로 미리 받아 두고, includeMarkers=false면 아예 요청하지
      // 않는다. 수집 목록·계정 확인만으로 끝나야 느린 회선에서 첫 읽기가 25초 대기로 보이지 않는다.
      const cachedPromise: Promise<PointCache> | null = includeMarkers ? ensureCache(mapId) : null;
      const accountInfo = await getAccountReliable();
      let activeAccount = accountInfo;
      let markedIds: number[] | null = null;
      let collectionComplete = false;
      if (activeAccount) {
        try {
          markedIds = await getMarkedList(mapId);
          collectionComplete = true;
        } catch {
          // 세션 만료·일시 오류를 '수집 0개' 또는 계정 확인 성공으로 해석하지 않는다.
          invalidateAccount();
          activeAccount = null;
        }
      }

      const cached = cachedPromise ? await cachedPromise : null;
      let markers: Array<{ point_id: number; label_id: number; x: number; y: number; floor_id: number | null; area_id: number }> = [];
      let truncated = false;
      if (cached) {
        let filtered = cached.points.filter((point) => {
          if (bbox && !(bbox.x0 <= point.x_pos && point.x_pos <= bbox.x1 && bbox.y0 <= point.y_pos && point.y_pos <= bbox.y1)) return false;
          if (labelIds && !labelIds.includes(point.label_id)) return false;
          if (floorId !== null && (point.point_group?.floor_id ?? null) !== floorId) return false;
          return true;
        });
        truncated = filtered.length > MAX_MARKERS;
        if (truncated) filtered = []; // 앱은 불완전한 좌표 목록을 캐시에 반영하지 않는다.
        markers = filtered.map((point) => ({
          point_id: point.id,
          label_id: point.label_id,
          x: point.x_pos,
          y: point.y_pos,
          floor_id: normalizeFloorId(point.point_group?.floor_id),
          area_id: Number.isSafeInteger(point.area_id) ? point.area_id : 0,
        }));
      }

      return {
        ok: true,
        markers,
        markers_truncated: truncated,
        collected: markedIds ?? [],
        complete: collectionComplete,
        account: activeAccount?.account ?? null,
        account_name: activeAccount?.account_name ?? null,
        page_map_id: currentPageMapId(),
        ...(activeAccount ? {} : { account_diagnostic: accountDiagnostic }),
      };
    } catch (error) {
      return {
        ok: false,
        error: String(error),
        markers: [],
        collected: [],
        complete: false,
        account: null,
        page_map_id: currentPageMapId(),
        account_diagnostic: accountDiagnostic,
      };
    }
  }

  async function write(input: unknown): Promise<Record<string, unknown>> {
    const msg = isRecord(input) ? input : {};
    const mapId = Number(msg.mapId ?? 0);
    const ops = Array.isArray(msg.ops) ? msg.ops : [];

    let activeAccount: Account | null = null;
    try {
      activeAccount = await getAccount(true);
    } catch {
      activeAccount = null;
    }
    if (!activeAccount) {
      return {
        ok: false,
        verified: false,
        account: null,
        unverified_reason: 'HoYoLAB 계정을 확인하지 못했습니다. 관리 창에서 로그인한 뒤 다시 시도해 주세요.',
      };
    }

    try {
      if (!Number.isSafeInteger(mapId) || mapId <= 0) throw new Error('map_id 오류');
      if (!ops.length || ops.length > 100) throw new Error('쓰기 작업 형식 오류');
      // 앱 큐에 같은 포인트의 mark/unmark가 함께 들어와도 서버에는 마지막
      // 의도만 보낸다. 두 작업을 모두 보내면 최종 상태와 각 작업을 따로
      // 검증할 수 없어 재조회가 항상 실패한다.
      const byPoint = new Map<number, 'mark' | 'unmark'>();
      for (const raw of ops) {
        if (!isRecord(raw)) throw new Error('쓰기 작업 형식 오류');
        const pointId = Number(raw.point_id);
        const action = raw.action;
        if (!Number.isSafeInteger(pointId) || pointId <= 0 || (action !== 'mark' && action !== 'unmark')) {
          throw new Error('쓰기 작업 형식 오류');
        }
        byPoint.set(pointId, action);
      }
      const validOps: Array<{ point_id: number; action: 'mark' | 'unmark' }> = [];
      for (const [pointId, action] of byPoint) {
        validOps.push({ point_id: pointId, action });
        const endpoint = action === 'mark' ? 'add_mark_map_point' : 'new_del_mark_map_point';
        const response = await fetch(`${USER_BASE}/v1/map/point/${endpoint}?app_sn=${APP_SN}&lang=${LANG}`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ map_id: mapId, point_id: pointId, app_sn: APP_SN, lang: LANG }),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const result = (await response.json()) as { retcode: number };
        if (result.retcode !== 0) throw new Error(`HoYoLAB ${result.retcode}`);
      }

      let afterRecords = await getMarkedRecords(mapId, true);
      const checkAfter = (records: MarkedRecord[]) => {
        const after = new Set(records.map((record) => record.point_id));
        const byPoint = new Map(records.map((record) => [record.point_id, record]));
        return validOps.map((op) => {
          const ok = op.action === 'mark' ? after.has(op.point_id) : !after.has(op.point_id);
          const record = op.action === 'mark' && ok ? byPoint.get(op.point_id) : undefined;
          return {
            point_id: op.point_id,
            action: op.action,
            ok,
            ...(record && record.id !== null ? { record_id: record.id } : {}),
            ...(record && record.label_id !== null ? { label_id: record.label_id } : {}),
          };
        });
      };
      let results = checkAfter(afterRecords);
      // 서버 반영이 한 박자 늦는 경우가 있어 불일치 항목만 짧게 재조회한다.
      for (let attempt = 0; attempt < 2 && results.some((row) => !row.ok); attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        afterRecords = await getMarkedRecords(mapId, true);
        results = checkAfter(afterRecords);
      }
      const verified = results.every((row) => row.ok);
      const verifiedOps = results
        .filter((row) => row.ok)
        .map((row) => ({ point_id: row.point_id, action: row.action }));
      // 서버 재조회로 확인된 항목이 하나라도 있으면 현재 페이지의 아이콘을 실제
      // 목록에 맞춘다. 일부만 실패해도 성공한 항목은 즉시 반영된다.
      const pageSync = verifiedOps.length
        ? syncPageMarkedState(mapId, verifiedOps, afterRecords)
        : { ok: false, reason: '서버 재조회 검증 실패' };
      if (verifiedOps.length) schedulePageResync(mapId);
      return {
        ok: true,
        verified,
        results,
        page_synced: pageSync.ok,
        ...(pageSync.ok ? {} : { page_sync_reason: pageSync.reason ?? '페이지 상태 갱신 실패' }),
        account: activeAccount.account,
        account_name: activeAccount.account_name,
        ...(verified ? {} : { unverified_reason: '쓰기 후 재조회 결과가 요청과 일치하지 않습니다.' }),
      };
    } catch (error) {
      invalidateAccount();
      return {
        ok: false,
        verified: false,
        account: activeAccount.account,
        account_name: activeAccount.account_name,
        error: String(error),
      };
    }
  }

  const api = { version: 1, account, query, write, focus, labels, labelsWrite, detail, applyMarkedChanges };
  (window as unknown as Record<string, unknown>).__genshinOverlayHoyolabManager = api;
  if (!mapBridgePresent) {
    ensurePinWatch();

    // 표시 선택 변경 훅 설치: 설치 시점에 바로 찾고, 이후에는 지도 전환
    // (hashchange)과 사용자 조작(pointerdown/click) 때만 다시 확인한다.
    // 아직 패널이 없으면 MutationObserver로 등장을 지켜보다 설치한다(주기 탐색 없음).
    if (!ensureFilterPanelHook()) startFilterPanelObserver();
    try {
      window.addEventListener('hashchange', () => {
        hookedFilterPanel = null;
        lastEmittedFilterSignature = null;
        lastFilterEnsureAt = 0;
        if (!ensureFilterPanelHook()) startFilterPanelObserver();
      });
    } catch { /* 해시 리스너가 없어도 클릭으로 발견한다 */ }
    if (typeof document.addEventListener === 'function') {
      const ensureOnInteraction = (): void => {
        lastUserInputAt = Date.now();
        if (Date.now() - lastFilterEnsureAt < 300) return;
        lastFilterEnsureAt = Date.now();
        if (!ensureFilterPanelHook()) startFilterPanelObserver();
      };
      document.addEventListener('pointerdown', ensureOnInteraction, true);
      document.addEventListener('click', ensureOnInteraction, true);
    }
  }
})();
