// 마커 말풍선 상세 정규화: 페이지 텍스트/이미지 URL을 안전하게 제한한다.
import { describe, expect, it } from 'vitest';
import { DETAIL_CONTENT_MAX, normalizeDetailContent, normalizeDetailImageUrl } from '../../electron/map/marker-detail';
import { placeDetailTooltip } from '../../src/overlay/model/detailTooltip';

const UPLOAD_IMAGE_URL = 'https://upload-static.hoyoverse.com/a/b.png';
const ACT_UPLOAD_IMAGE_URL = 'https://act-upload.hoyoverse.com/a/b.jpg';
const HYL_IMAGE_URL = 'https://hyl-static-res-prod.hoyolab.com/a.png';
const HTTP_UPLOAD_IMAGE_URL = 'http://upload-static.hoyoverse.com/a/b.png';
const EVIL_IMAGE_URL = 'https://evil.example.com/a.png';
const SUBDOMAIN_EVIL_IMAGE_URL = 'https://hoyoverse.com.evil.example/a.png';
const CREDENTIAL_IMAGE_URL = 'https://user:pass@upload-static.hoyoverse.com/a.png';

describe('marker detail normalization', () => {
  it('줄바꿈과 제어문자를 정리하고 길이를 제한한다', () => {
    expect(normalizeDetailContent('  첫 줄\r\n둘째 줄\u0000\u0007  ')).toBe('첫 줄\n둘째 줄');
    expect(normalizeDetailContent('x'.repeat(DETAIL_CONTENT_MAX + 50))).toHaveLength(DETAIL_CONTENT_MAX);
    expect(normalizeDetailContent(undefined)).toBe('');
    expect(normalizeDetailContent(42)).toBe('');
  });

  it('HoYoLAB/HoYoverse 공개 CDN의 HTTPS 이미지만 허용한다', () => {
    expect(normalizeDetailImageUrl(UPLOAD_IMAGE_URL)).toBe(UPLOAD_IMAGE_URL);
    expect(normalizeDetailImageUrl(ACT_UPLOAD_IMAGE_URL)).toBe(ACT_UPLOAD_IMAGE_URL);
    expect(normalizeDetailImageUrl(HYL_IMAGE_URL)).toBe(HYL_IMAGE_URL);
    expect(normalizeDetailImageUrl(HTTP_UPLOAD_IMAGE_URL)).toBeNull();
    expect(normalizeDetailImageUrl(EVIL_IMAGE_URL)).toBeNull();
    expect(normalizeDetailImageUrl(SUBDOMAIN_EVIL_IMAGE_URL)).toBeNull();
    expect(normalizeDetailImageUrl(CREDENTIAL_IMAGE_URL)).toBeNull();
    expect(normalizeDetailImageUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeDetailImageUrl('')).toBeNull();
  });
});

describe('marker detail tooltip placement', () => {
  const viewport = { width: 1400, height: 900 };

  it('마커 위 공간이 넓으면 위쪽에 붙이고 좌우를 창 안으로 clamp한다', () => {
    const middle = placeDetailTooltip({ x: 700, y: 500 }, viewport);
    expect(middle.placement).toBe('above');
    expect(middle.left).toBe(540);
    expect(middle.top).toBe(484);
    expect(middle.transform).toBe('translateY(-100%)');

    expect(placeDetailTooltip({ x: 5, y: 500 }, viewport).left).toBe(8);
    expect(placeDetailTooltip({ x: 1395, y: 500 }, viewport).left).toBe(1400 - 320 - 8);
  });

  it('위 공간이 부족하면 아래에 붙이고 사용 가능한 높이를 제한한다', () => {
    const top = placeDetailTooltip({ x: 700, y: 20 }, viewport);
    expect(top.placement).toBe('below');
    expect(top.top).toBe(36);
    expect(top.maxHeight).toBe(360);
    expect(top.transform).toBeUndefined();

    const bottom = placeDetailTooltip({ x: 700, y: 880 }, viewport);
    expect(bottom.placement).toBe('above');
    expect(bottom.maxHeight).toBeLessThanOrEqual(360);
    expect(bottom.maxHeight).toBeGreaterThan(0);
  });
});
