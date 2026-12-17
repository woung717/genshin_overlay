// Direct coverage for the split HoYoLAB page adapter modules.
import { describe, expect, it } from 'vitest';
import { windowObject as env } from './hoyolab-page-test-env';

const EXPECTED_HOYOLAB_ORIGIN = 'https://act.hoyolab.com';

import * as accountModule from '../../../hoyolab-page/account';
import * as actionsModule from '../../../hoyolab-page/actions';
import { APP_SN, BASE, HOYOLAB_ORIGIN, LANG } from '../../../hoyolab-page/core';
import * as dataModule from '../../../hoyolab-page/data';
import * as filterModule from '../../../hoyolab-page/filter-sync';
import * as pinModule from '../../../hoyolab-page/pin-sync';
import {
  buildAccountErrorResponse,
  buildDetailErrorResponse,
  buildLabelsErrorResponse,
  buildLabelsWriteErrorResponse,
  buildQueryErrorResponse,
  buildWriteErrorResponse,
} from '../../../hoyolab-page/responses';
import * as vueModule from '../../../hoyolab-page/vue';
import '../../../hoyolab-page/manager-adapter';

describe('HoYoLAB page adapter modules', () => {
  it('does not install the manager adapter outside the HoYoLAB page origin', () => {
    expect(env.__genshinOverlayHoyolabManager).toBeUndefined();
    expect(vueModule.findVueRoot()).toBeNull();
    expect(filterModule.ensureFilterPanelHook()).toBe(false);
    expect(pinModule.ensurePinWatch()).toBe(false);
  });

  it('builds consistent error responses for the manager validators', () => {
    expect(buildDetailErrorResponse(42, 'nope')).toMatchObject({ ok: false, point_id: 42, content: '', img: null, error: 'nope' });
    expect(buildDetailErrorResponse(-1, 'nope')).not.toHaveProperty('point_id');
    expect(buildLabelsErrorResponse('fail', 2)).toMatchObject({ ok: false, labels: [], groups: [], page_map_id: 2 });
    expect(buildLabelsWriteErrorResponse('fail', null)).toMatchObject({ considered: 0, changed: 0, page_map_id: null });
    expect(buildAccountErrorResponse('boom', 3, null)).toMatchObject({ ok: false, page_map_id: 3, error: 'boom' });
    expect(buildQueryErrorResponse('boom', null)).toMatchObject({ ok: false, markers: [], collected: [], complete: false });
    expect(buildWriteErrorResponse('boom', null, null)).toMatchObject({ ok: false, verified: false, account: null });
  });

  it('exposes core constants and importable adapter modules', () => {
    expect(HOYOLAB_ORIGIN).toBe(EXPECTED_HOYOLAB_ORIGIN);
    expect(APP_SN).toBe('ys_obc');
    expect(LANG).toBe('ko-kr');
    expect(BASE).toContain('/common/map_user/ys_obc');
    for (const mod of [accountModule, actionsModule, dataModule, filterModule, pinModule, vueModule]) {
      expect(Object.keys(mod).length).toBeGreaterThan(0);
    }
  });
});
