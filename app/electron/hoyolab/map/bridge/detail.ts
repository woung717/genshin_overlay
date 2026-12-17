// HoYoLAB 지도 브리지: detail 섹션.
export const BRIDGE_DETAIL_SCRIPT = String.raw`  // 숨김 로딩된 지도 창에서도 마커 말풍선 상세를 읽을 수 있게 공개 상세 API를
  // 페이지 컨텍스트에서 호출한다. 쿠키/토큰은 페이지 밖으로 내보내지 않는다.
  const DETAIL_API_BASE = 'https://sg-public-api-static.hoyolab.com/common/map_user/ys_obc';
  const DETAIL_APP_SN = 'ys_obc';
  const DETAIL_LANG = 'ko-kr';
  const DETAIL_CACHE_TTL_MS = 5 * 60 * 1000;
  const DETAIL_CACHE_MAX = 300;
  const detailCache = new Map();
  const validatePointDetailInfo = (data, pointId) => {
    if (!data || data.retcode !== 0) throw new Error('HoYoLAB ' + (data ? data.retcode : 'error'));
    const info = data.data && data.data.info;
    if (!info || typeof info !== 'object' || Number(info.id) !== pointId) {
      throw new Error('HoYoLAB 마커 상세 응답이 비어 있음');
    }
    return info;
  };
  const detailImageUrl = (value) => {
    const raw = typeof value === 'string' ? value.trim() : '';
    return raw.length > 0 && raw.length <= 2048 && raw.toLowerCase().startsWith('https://') ? raw : null;
  };
  const parsePointDetailValue = (data, pointId) => {
    const info = validatePointDetailInfo(data, pointId);
    const labelId = Number(info.label_id);
    const lastUpdate = data.data.last_update_time;
    return {
      point_id: pointId,
      label_id: Number.isSafeInteger(labelId) && labelId > 0 ? labelId : null,
      content: typeof info.content === 'string' ? info.content.slice(0, 20000) : '',
      img: detailImageUrl(info.img),
      last_update_time: typeof lastUpdate === 'string' ? lastUpdate.slice(0, 80) : null,
    };
  };
  const rememberPointDetail = (pointId, value) => {
    detailCache.set(pointId, { at: Date.now(), value });
    if (detailCache.size > DETAIL_CACHE_MAX) {
      const oldest = detailCache.keys().next().value;
      if (oldest !== undefined) detailCache.delete(oldest);
    }
    return value;
  };
  const fetchPointDetail = async (pointId) => {
    const cached = detailCache.get(pointId);
    if (cached && Date.now() - cached.at < DETAIL_CACHE_TTL_MS) return cached.value;
    const url = DETAIL_API_BASE + '/v1/map/point/info?app_sn=' + DETAIL_APP_SN
      + '&lang=' + DETAIL_LANG + '&point_id=' + encodeURIComponent(String(pointId));
    const controller = new AbortController();
    const timer = setTimeout(() => { try { controller.abort(); } catch (e) {} }, 6000);
    try {
      const response = await window.fetch(url, { credentials: 'include', signal: controller.signal });
      if (!response || !response.ok) throw new Error('HoYoLAB HTTP ' + (response ? response.status : 'error'));
      const data = await response.json();
      const value = parsePointDetailValue(data, pointId);
      return rememberPointDetail(pointId, value);
    } finally {
      clearTimeout(timer);
    }
  };
  const detailError = (pointId, error) => Object.assign(
    { ok: false },
    Number.isSafeInteger(pointId) && pointId > 0 ? { point_id: pointId } : {},
    { content: '', img: null, error: String(error) },
  );
  const detail = async (pointIdInput) => {
    const pointId = Number(pointIdInput);
    try {
      if (!Number.isSafeInteger(pointId) || pointId <= 0) throw new Error('마커 ID 오류');
      const value = await fetchPointDetail(pointId);
      return Object.assign({ ok: true }, value);
    } catch (error) {
      return detailError(pointId, error);
    }
  };`;
