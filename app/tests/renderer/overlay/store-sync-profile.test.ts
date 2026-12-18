// storeSyncProfile 직접 테스트: 프로필/표시 필드 스펙과 패치 적용, 마커 목록 가드.
import { describe, expect, it } from 'vitest';
import {
  PROFILE_FIELD_SPECS, PROFILE_SYNC_KEYS, applyProfileStandardFields, buildProfilePatch, isMarkerList,
} from '../../../src/overlay/sync/storeSyncProfile';

const profile = { id: 'p1', name: '여행자', kind: 'local', account_id: null };
const sync = {
  state: 'ready', account: 'acct', account_name: 'player', account_known: true,
  last_error: null, pending_writes: 2, interval_missing: null, page_map_id: 2,
};
const panel = { opacity: 0.8, markerSize: 1.2, hideCollected: false };
const marker = {
  map_id: 2, point_id: 1, label_id: 4, x: 1, y: 2,
  collected: false, favorite: false, atlas_x: 3, atlas_y: 4,
};

function fieldSpec(key: string) {
  const spec = PROFILE_FIELD_SPECS.find((entry) => entry.key === key);
  if (!spec) throw new Error(`missing field spec: ${key}`);
  return spec;
}

describe('storeSyncProfile', () => {
  it('validates marker item lists and rejects malformed rows', () => {
    expect(isMarkerList([])).toBe(true);
    expect(isMarkerList([marker])).toBe(true);
    expect(isMarkerList('x')).toBe(false);
    expect(isMarkerList([{ ...marker, map_id: '2' }])).toBe(false);
    expect(isMarkerList([{ ...marker, favorite: undefined }])).toBe(false);
    expect(isMarkerList([{ ...marker, collected: 'no' }])).toBe(false);
    expect(isMarkerList([{ ...marker, atlas_x: Number.NaN }])).toBe(false);
    expect(isMarkerList([{ ...marker, atlas_y: '4' }])).toBe(false);
    expect(isMarkerList([{ ...marker, x: null }])).toBe(false);
  });

  it('parses each profile/display field spec for valid values and rejects malformed ones', () => {
    expect(PROFILE_FIELD_SPECS.map((spec) => spec.key)).toEqual([
      'profile', 'profiles', 'profileEpoch', 'filters', 'panel', 'collapsed', 'counts', 'sync',
    ]);
    expect(PROFILE_SYNC_KEYS).toEqual([
      'profile', 'profiles', 'profileEpoch', 'filters', 'panel', 'collapsed', 'counts', 'sync', 'markers',
    ]);
    expect(fieldSpec('profile').parse(profile)).toEqual(profile);
    expect(fieldSpec('profile').parse(null)).toBeNull();
    expect(fieldSpec('profiles').parse([profile])).toEqual([profile]);
    expect(fieldSpec('profileEpoch').parse(3)).toBe(3);
    expect(fieldSpec('filters').parse({ 1: true })).toEqual({ 1: true });
    expect(fieldSpec('panel').parse(panel)).toEqual(panel);
    expect(fieldSpec('collapsed').parse(true)).toBe(true);
    expect(fieldSpec('counts').parse({ total: 5, collected: 2 })).toEqual({ total: 5, collected: 2 });
    expect(fieldSpec('counts').parse(null)).toBeNull();
    expect(fieldSpec('sync').parse(sync)).toEqual(sync);

    const malformed: Record<string, unknown> = {
      profile: { id: 'p1' },
      profiles: [{}],
      profileEpoch: -1,
      filters: { 1: 'yes' },
      panel: { opacity: 'bad', markerSize: 1, hideCollected: false },
      collapsed: 'yes',
      counts: { total: 'bad', collected: 1 },
      sync: { state: 'bad' },
    };
    for (const [key, value] of Object.entries(malformed)) {
      expect(typeof fieldSpec(key).parse(value)).toBe('symbol');
    }
  });

  it('applies only validated standard fields and preserves explicit null values', () => {
    const patch: Parameters<typeof applyProfileStandardFields>[1] = {};
    applyProfileStandardFields({
      profile: null,
      profiles: [profile],
      profileEpoch: 4,
      filters: { 1: false },
      panel: { opacity: 0.7, markerSize: 1.1, hideCollected: true },
      collapsed: false,
      counts: null,
      sync,
    }, patch);
    expect(patch).toEqual({
      profile: null,
      profiles: [profile],
      profileEpoch: 4,
      filters: { 1: false },
      panel: { opacity: 0.7, markerSize: 1.1, hideCollected: true },
      collapsed: false,
      counts: null,
      sync,
    });

    const ignored: Parameters<typeof applyProfileStandardFields>[1] = {};
    applyProfileStandardFields({
      profile: { id: 'bad' },
      profiles: 'bad',
      profileEpoch: -1,
      filters: { 1: 'no' },
      panel: { opacity: 'bad' },
      collapsed: 'yes',
      counts: { total: 'x', collected: 1 },
      sync: { state: 'bad' },
      extra: 'ignored',
    }, ignored);
    expect(ignored).toEqual({});
  });

  it('builds profile patches with marker fallback and ignores malformed fields', () => {
    expect(buildProfilePatch({
      profile: null,
      filters: { 1: false },
      panel: { opacity: 0.7, markerSize: 1.1, hideCollected: true },
      collapsed: true,
      markers: [marker],
    })).toEqual({
      markers: [marker],
      profile: null,
      filters: { 1: false },
      panel: { opacity: 0.7, markerSize: 1.1, hideCollected: true },
      collapsed: true,
    });

    expect(buildProfilePatch({
      markers: [marker, { ...marker, x: 'bad' }],
      profile: { id: 'bad' },
      counts: { total: 1, collected: 0 },
    })).toEqual({
      markers: [],
      counts: { total: 1, collected: 0 },
    });
    expect(buildProfilePatch({ markers: [marker] })).toEqual({ markers: [marker] });
  });
});
